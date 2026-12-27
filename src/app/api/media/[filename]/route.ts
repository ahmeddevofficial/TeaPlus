import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { NextResponse } from 'next/server';
import {
  isLocalMediaAuthorized,
  localMediaConfigured,
  resolveLocalMediaFile,
} from '@/services/localMedia';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ filename: string }> };

function notFound() {
  return NextResponse.json({ error: 'Media file not found.' }, { status: 404 });
}

export async function GET(request: Request, context: RouteContext) {
  if (!localMediaConfigured()) {
    return NextResponse.json({ error: 'Local media is not configured.' }, { status: 503 });
  }
  if (!isLocalMediaAuthorized(request)) {
    return NextResponse.json({ error: 'Unlock local media first.' }, { status: 401 });
  }

  try {
    const { filename } = await context.params;
    const file = await resolveLocalMediaFile(filename);
    const range = request.headers.get('range');
    let start = 0;
    let end = file.size - 1;
    let status = 200;

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match || file.size === 0) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${file.size}`, 'Accept-Ranges': 'bytes' },
        });
      }
      if (!match[1]) {
        const suffixLength = Number(match[2]);
        if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${file.size}`, 'Accept-Ranges': 'bytes' },
          });
        }
        start = Math.max(0, file.size - suffixLength);
      } else {
        start = Number(match[1]);
        if (match[2]) end = Number(match[2]);
      }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= file.size) {
        return new Response(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${file.size}`, 'Accept-Ranges': 'bytes' },
        });
      }
      end = Math.min(end, file.size - 1);
      status = 206;
    }

    const contentLength = file.size === 0 ? 0 : end - start + 1;
    const headers = new Headers({
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
      'Content-Length': String(contentLength),
      'Content-Type': file.contentType,
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'X-Content-Type-Options': 'nosniff',
    });
    if (status === 206) headers.set('Content-Range', `bytes ${start}-${end}/${file.size}`);
    if (request.method === 'HEAD') return new Response(null, { status, headers });

    const stream = createReadStream(file.path, file.size === 0 ? undefined : { start, end });
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers });
  } catch {
    return notFound();
  }
}

export async function HEAD(request: Request, context: RouteContext) {
  return GET(new Request(request, { method: 'HEAD' }), context);
}
