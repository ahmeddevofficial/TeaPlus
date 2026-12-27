import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { fetchMediaInput, isPlaylistResponse } from '@/services/safeMediaFetch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_ACTIVE_TRANSCODES = 2;
let activeTranscodes = 0;

export async function GET(request: Request) {
  const incoming = new URL(request.url);
  const input = incoming.searchParams.get('url');
  if (!input || input.length > 8192) {
    return Response.json({ error: 'A valid HTTP media URL is required.' }, { status: 400 });
  }
  const requestedStart = Number(incoming.searchParams.get('start') || 0);
  const start = Number.isFinite(requestedStart) ? Math.min(86_400, Math.max(0, requestedStart)) : 0;

  if (activeTranscodes >= MAX_ACTIVE_TRANSCODES) {
    return Response.json({ error: 'The transcoder is busy. Try again shortly.' }, { status: 429 });
  }
  activeTranscodes += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeTranscodes = Math.max(0, activeTranscodes - 1);
  };

  const upstreamController = new AbortController();
  const abortUpstream = () => upstreamController.abort();
  request.signal.addEventListener('abort', abortUpstream, { once: true });
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let ffmpeg: ReturnType<typeof spawn> | undefined;
  let streamOwned = false;
  try {
    const fetchTimer = setTimeout(() => upstreamController.abort(), 15_000);
    let upstream: Response;
    try {
      upstream = await fetchMediaInput(input, request.url, upstreamController.signal, request.headers.get('cookie'));
    } finally {
      clearTimeout(fetchTimer);
    }
    if (!upstream.ok && upstream.status !== 206) {
      await upstream.body?.cancel().catch(() => {});
      return Response.json({ error: `Source returned HTTP ${upstream.status}.` }, { status: 502 });
    }
    if (!upstream.body || isPlaylistResponse(upstream, input)) {
      await upstream.body?.cancel().catch(() => {});
      return Response.json(
        { error: 'HLS playlists must be played directly and cannot be transcoded.' },
        { status: 415 },
      );
    }

    ffmpeg = spawn(
      /* turbopackIgnore: true */
      process.env.FFMPEG_PATH || 'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'pipe,data,crypto',
        '-i',
        'pipe:0',
        ...(start ? ['-ss', String(start)] : []),
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-sn',
        '-vf',
        'scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '23',
        '-c:a',
        'aac',
        '-ac',
        '2',
        '-b:a',
        '192k',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof',
        '-f',
        'mp4',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );

    const ffmpegStdin = ffmpeg.stdin;
    const ffmpegStdout = ffmpeg.stdout;
    if (!ffmpegStdin || !ffmpegStdout) throw new Error('FFmpeg pipes could not be opened.');
    ffmpeg.stderr?.resume();
    const stop = () => {
      upstreamController.abort();
      ffmpeg?.kill();
    };
    ffmpeg.once('close', release);
    ffmpeg.once('error', release);
    request.signal.addEventListener('abort', stop, { once: true });
    ffmpegStdin.on('error', stop);
    Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream).pipe(ffmpegStdin);

    const failure = new Promise<never>((_, reject) => ffmpeg?.once('error', reject));
    const chunks = ffmpegStdout[Symbol.asyncIterator]();
    const first = await Promise.race([
      chunks.next(),
      failure,
      new Promise<never>((_, reject) => {
        startupTimer = setTimeout(() => reject(new Error('Encoder startup timed out')), 10_000);
      }),
    ]);
    if (startupTimer) clearTimeout(startupTimer);
    if (first.done) throw new Error('Encoder produced no output');

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(first.value);
      },
      async pull(controller) {
        try {
          const chunk = await chunks.next();
          if (chunk.done) {
            controller.close();
            release();
          } else {
            controller.enqueue(chunk.value);
          }
        } catch (error) {
          stop();
          release();
          controller.error(error);
        }
      },
      cancel() {
        stop();
        release();
      },
    });
    streamOwned = true;
    return new Response(body, {
      headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    upstreamController.abort();
    ffmpeg?.kill();
    release();
    const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT';
    return Response.json(
      {
        error: missing
          ? 'FFmpeg is not installed or FFMPEG_PATH is incorrect.'
          : 'Could not start transcoding this source.',
      },
      { status: missing ? 503 : 502 },
    );
  } finally {
    if (startupTimer) clearTimeout(startupTimer);
    request.signal.removeEventListener('abort', abortUpstream);
    if (!streamOwned) release();
  }
}
