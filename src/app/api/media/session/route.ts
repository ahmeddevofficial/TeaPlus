import { NextResponse } from 'next/server';
import {
  clearLocalMediaCookie,
  localMediaConfigured,
  localMediaCookie,
} from '@/services/localMedia';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const attempts = new Map<string, { count: number; resetAt: number }>();

async function readBodyWithinLimit(request: Request, maxBytes: number): Promise<string> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('Request is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

function limited(request: Request): boolean {
  const key = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  const now = Date.now();
  const state = attempts.get(key);
  if (!state || state.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  state.count += 1;
  return state.count > 10;
}

export async function POST(request: Request) {
  if (!localMediaConfigured()) {
    return NextResponse.json({ error: 'Local media is not configured.' }, { status: 503 });
  }
  if (limited(request)) return NextResponse.json({ error: 'Too many attempts.' }, { status: 429 });
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    return NextResponse.json({ error: 'Cross-origin requests are not allowed.' }, { status: 403 });
  }
  try {
    const length = Number(request.headers.get('content-length') || 0);
    if (length > 2048) return NextResponse.json({ error: 'Request is too large.' }, { status: 413 });
    const rawBody = await readBodyWithinLimit(request, 2048);
    const body = JSON.parse(rawBody) as { token?: unknown };
    const expected = process.env.MEDIA_ACCESS_TOKEN || '';
    if (typeof body.token !== 'string' || body.token.length > 512 || body.token !== expected) {
      return NextResponse.json({ error: 'The access token is incorrect.' }, { status: 401 });
    }
    const response = NextResponse.json({ ok: true });
    response.headers.set('Set-Cookie', localMediaCookie(body.token, new URL(request.url).protocol === 'https:'));
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch {
    const tooLarge = Number(request.headers.get('content-length') || 0) > 2048;
    return NextResponse.json(
      { error: tooLarge ? 'Request is too large.' : 'A valid JSON token is required.' },
      { status: tooLarge ? 413 : 400 },
    );
  }
}

export async function DELETE(request: Request) {
  const response = NextResponse.json({ ok: true });
  response.headers.set('Set-Cookie', clearLocalMediaCookie(new URL(request.url).protocol === 'https:'));
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
