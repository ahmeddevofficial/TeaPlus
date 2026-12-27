import { safeFetch } from '@/services/providerRunner';

const INTERNAL_MEDIA_PATHS = ['/api/providers/proxy', '/api/media/'];

export async function fetchMediaInput(
  rawInput: string,
  requestUrl: string,
  signal: AbortSignal,
  cookieHeader?: string | null,
): Promise<Response> {
  const requestOrigin = new URL(requestUrl).origin;
  const source = new URL(rawInput, requestOrigin);
  if (!['http:', 'https:'].includes(source.protocol) || source.username || source.password) {
    throw new Error('A valid HTTP media URL is required.');
  }

  if (source.origin === requestOrigin) {
    const allowedInternal = INTERNAL_MEDIA_PATHS.some(
      (path) => source.pathname === path || source.pathname.startsWith(path),
    );
    if (!allowedInternal) throw new Error('Unsupported internal media URL.');
    const headers = new Headers();
    if (source.pathname.startsWith('/api/media/') && cookieHeader) headers.set('cookie', cookieHeader);
    return fetch(source, { signal, redirect: 'error', headers });
  }

  return safeFetch(source.href, { signal }, { allowHttp: true });
}

export function isPlaylistResponse(response: Response, sourceUrl: string): boolean {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const finalUrl = response.url || sourceUrl;
  return (
    /\.m3u8?(?:$|[?#])/i.test(finalUrl) ||
    contentType.includes('mpegurl') ||
    contentType.includes('vnd.apple.mpegurl')
  );
}
