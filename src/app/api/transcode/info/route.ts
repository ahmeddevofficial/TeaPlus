import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fetchMediaInput, isPlaylistResponse } from '@/services/safeMediaFetch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const input = new URL(request.url).searchParams.get('url');
  if (!input || input.length > 8192) {
    return Response.json({ error: 'A valid HTTP media URL is required.' }, { status: 400 });
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  request.signal.addEventListener('abort', abort, { once: true });
  let probe: ReturnType<typeof spawn> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    timer = setTimeout(() => controller.abort(), 15_000);
    const upstream = await fetchMediaInput(input, request.url, controller.signal, request.headers.get('cookie'));
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 15_000);
    if (!upstream.ok && upstream.status !== 206) {
      await upstream.body?.cancel().catch(() => {});
      return Response.json({ duration: null, error: 'Source unavailable.' }, { status: 502 });
    }
    if (!upstream.body || isPlaylistResponse(upstream, input)) {
      await upstream.body?.cancel().catch(() => {});
      return Response.json({ duration: null, error: 'HLS playlists are not probed.' }, { status: 415 });
    }

    const ffmpeg = process.env.FFMPEG_PATH;
    const executable = ffmpeg
      ? join(dirname(ffmpeg), /\.exe$/i.test(ffmpeg) ? 'ffprobe.exe' : 'ffprobe')
      : 'ffprobe';
    probe = spawn(
      /* turbopackIgnore: true */
      executable,
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'pipe,data,crypto',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        '-i',
        'pipe:0',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const probeStdin = probe.stdin;
    const probeStdout = probe.stdout;
    if (!probeStdin || !probeStdout) throw new Error('FFprobe pipes could not be opened.');
    probe.stderr?.resume();
    const stdout: Buffer[] = [];
    let outputSize = 0;
    probeStdout.on('data', (chunk: Buffer) => {
      outputSize += chunk.length;
      if (outputSize <= 4096) stdout.push(chunk);
      else probe?.kill();
    });
    Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream).pipe(probeStdin);
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      probe?.once('close', (code) => resolve(code));
      probe?.once('error', reject);
      controller.signal.addEventListener(
        'abort',
        () => {
          probe?.kill();
          reject(new Error('Probe timed out or was cancelled.'));
        },
        { once: true },
      );
    });
    if (exitCode !== 0) throw new Error('ffprobe failed');
    const duration = Number(Buffer.concat(stdout).toString('utf8').trim());
    return Response.json({ duration: Number.isFinite(duration) && duration > 0 ? duration : null });
  } catch (error) {
    probe?.kill();
    const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT';
    return Response.json(
      {
        duration: null,
        error: missing ? 'FFprobe is not installed.' : 'Could not inspect this source.',
      },
      { status: missing ? 503 : 502 },
    );
  } finally {
    if (timer) clearTimeout(timer);
    request.signal.removeEventListener('abort', abort);
  }
}
