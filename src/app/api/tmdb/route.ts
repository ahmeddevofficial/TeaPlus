import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BASE_URL = 'https://api.themoviedb.org/3';
const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 120;
const requestCounts = new Map<string, { count: number; expiresAt: number }>();

function isAllowedEndpoint(value: string): boolean {
  if (value.length > 120 || !value.startsWith('/') || value.includes('..')) return false;
  return /^\/(?:movie|tv|search|discover|trending|genre)\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(
    value,
  );
}

function isRateLimited(request: Request): boolean {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const key = forwarded || request.headers.get('x-real-ip') || 'local';
  const now = Date.now();
  const entry = requestCounts.get(key);
  if (!entry || entry.expiresAt <= now) {
    requestCounts.set(key, { count: 1, expiresAt: now + WINDOW_MS });
    if (requestCounts.size > 5_000) {
      for (const [candidate, value] of requestCounts) {
        if (value.expiresAt <= now) requestCounts.delete(candidate);
      }
    }
    return false;
  }
  entry.count += 1;
  return entry.count > MAX_REQUESTS_PER_WINDOW;
}

export async function GET(request: Request) {
  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: 'TMDB is not configured on this server.' }, { status: 503 });
  }
  if (isRateLimited(request)) {
    return NextResponse.json({ error: 'Too many catalog requests. Try again shortly.' }, { status: 429 });
  }

  const incoming = new URL(request.url);
  const endpoint = incoming.searchParams.get('endpoint') || '';
  const language = incoming.searchParams.get('language') || 'en-US';
  if (!isAllowedEndpoint(endpoint)) {
    return NextResponse.json({ error: 'Unsupported catalog endpoint.' }, { status: 400 });
  }
  if (!/^[a-z]{2}(?:-[A-Z]{2})?$/i.test(language)) {
    return NextResponse.json({ error: 'Invalid catalog language.' }, { status: 400 });
  }

  const upstreamUrl = new URL(`${BASE_URL}${endpoint}`);
  upstreamUrl.searchParams.set('api_key', apiKey);
  upstreamUrl.searchParams.set('language', language);
  for (const [key, value] of incoming.searchParams) {
    if (key === 'endpoint' || key === 'language') continue;
    if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(key) || value.length > 256) {
      return NextResponse.json({ error: 'Invalid catalog query parameter.' }, { status: 400 });
    }
    upstreamUrl.searchParams.set(key, value);
  }

  try {
    const upstream = await fetch(upstreamUrl, {
      next: { revalidate: 3600 },
      signal: request.signal,
    });
    if (!upstream.ok) {
      return NextResponse.json({ error: 'The catalog service returned an error.' }, { status: 502 });
    }
    return NextResponse.json(await upstream.json(), {
      headers: { 'Cache-Control': 'private, max-age=60, stale-while-revalidate=300' },
    });
  } catch {
    return NextResponse.json({ error: 'The catalog service is unavailable.' }, { status: 502 });
  }
}
