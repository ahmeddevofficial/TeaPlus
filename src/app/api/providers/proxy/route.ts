import { NextResponse } from 'next/server';
import { assertSafeRemoteUrl, safeFetch } from '@/services/providerRunner';
import { readProxyHeaderSession } from '@/services/proxyHeaderSessions';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    let targetUrl = searchParams.get('url');
    let sessionParam = searchParams.get('session');

    if (!targetUrl) {
      return new NextResponse('Missing target URL', { status: 400 });
    }

    const requestOrigin = new URL(request.url).origin;

    // Iteratively unwrap nested proxy URLs to find the actual remote source
    // This fixes 502/403 errors when the rewriter or scraper produces nested /api/providers/proxy?url=...
    let currentTargetUrl = targetUrl;
    let currentSessionParam: string | null = sessionParam;

    for (let i = 0; i < 5; i++) {
      if (
        currentTargetUrl.startsWith('/') ||
        currentTargetUrl.startsWith(requestOrigin) ||
        currentTargetUrl.includes('/api/providers/proxy')
      ) {
        try {
          const urlObj = new URL(currentTargetUrl, requestOrigin);
          const nestedUrl = urlObj.searchParams.get('url');

          const nestedSession = urlObj.searchParams.get('session');

          if (nestedUrl && nestedUrl !== currentTargetUrl) {
            currentTargetUrl = nestedUrl;
            if (nestedSession) currentSessionParam = nestedSession;
          } else {
            break;
          }
        } catch (e) {
          break;
        }
      } else {
        break;
      }
    }

    targetUrl = currentTargetUrl;
    sessionParam = currentSessionParam;

    // Final sanity check: targetUrl must be absolute and remote
    if (!targetUrl.startsWith('http')) {
      return new NextResponse(`Invalid target URL: ${targetUrl}`, { status: 400 });
    }

    // SSRF guard: the target URL is fully client-controlled, so reject loopback,
    // private, link-local (169.254.169.254 metadata) and reserved hosts before
    // touching the network. Provider scripts are already validated this way; the
    // proxy previously skipped the check entirely.
    try {
      await assertSafeRemoteUrl(targetUrl, true);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Blocked target URL';
      return new NextResponse(message, { status: 400 });
    }

    let parsedHeaders: Record<string, string> = {
      'User-Agent':
        request.headers.get('user-agent') ||
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      Accept: '*/*',
      'Accept-Language': request.headers.get('accept-language') || 'en-US,en;q=0.9',
      'Sec-Ch-Ua': '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
      'Sec-Ch-Ua-Mobile': '?0',
      'Sec-Ch-Ua-Platform': '"Windows"',
      'Sec-Fetch-Mode': 'no-cors',
      'Sec-Fetch-Site': 'cross-site',
      'Sec-Fetch-Dest': 'video',
    };

    if (searchParams.has('headers')) {
      return new NextResponse('Stream headers must use an encrypted proxy session.', { status: 400 });
    }
    if (sessionParam) {
      try {
        const extraHeaders = readProxyHeaderSession(sessionParam);
        // Normalize keys to lowercase for consistent overriding
        for (const [key, value] of Object.entries(extraHeaders)) {
          const lowerKey = key.toLowerCase();
          // Find if we already have this header (case-insensitive) and replace it
          const existingKey = Object.keys(parsedHeaders).find((k) => k.toLowerCase() === lowerKey);
          if (existingKey) {
            delete parsedHeaders[existingKey];
          }
          parsedHeaders[key] = value as string;
        }
      } catch (e) {
        return new NextResponse('Invalid or expired proxy session.', { status: 400 });
      }
    }

    // Add Referer/Origin if missing — critical for Hubcloud/Dood/etc.
    if (!parsedHeaders['Referer'] && !parsedHeaders['referer']) {
      try {
        const urlObj = new URL(targetUrl);
        // Special case for Pixeldrain: they sometimes block if Referer is the API itself
        if (urlObj.hostname.includes('pixeldrain.com')) {
          parsedHeaders['Referer'] = 'https://pixeldrain.com/';
        } else {
          parsedHeaders['Referer'] = urlObj.origin + '/';
        }
        parsedHeaders['Origin'] = urlObj.origin;
      } catch (e) {
        // Ignore
      }
    }

    // Support Range headers for direct video seeking
    const rangeHeader = request.headers.get('range');
    if (rangeHeader) {
      parsedHeaders['Range'] = rangeHeader;
    }

    // Follow redirects manually (via safeFetch) so every hop is re-validated
    // against the SSRF rules — `redirect: 'follow'` would let an allowed host
    // bounce the request to an internal address.
    const res = await safeFetch(targetUrl, { headers: parsedHeaders }, { allowHttp: true });

    if (!res.ok && res.status !== 206) {
      return new NextResponse(`Upstream failed with status ${res.status}`, { status: res.status });
    }

    const contentType = res.headers.get('content-type') || '';
    const isM3U8 =
      targetUrl.includes('.m3u8') ||
      contentType.includes('application/vnd.apple.mpegurl') ||
      contentType.includes('application/x-mpegurl') ||
      (await isM3U8Content(res));

    if (isM3U8) {
      const statedLength = Number(res.headers.get('content-length') || 0);
      if (statedLength > 2 * 1024 * 1024) {
        await res.body?.cancel().catch(() => {});
        return new NextResponse('Playlist is too large.', { status: 413 });
      }
      const text = await res.text();
      if (text.length > 2 * 1024 * 1024) {
        return new NextResponse('Playlist is too large.', { status: 413 });
      }
      const baseUrl = new URL(res.url); // Use the final URL after redirects

      // Rewrite segment URLs and nested playlist URLs
      const rewritten = text
        .split('\n')
        .map((line) => {
          const trimmed = line.trim();
          if (!trimmed) return line;

          if (trimmed.startsWith('#')) {
            // Handle URI= attributes in tags like #EXT-X-STREAM-INF or #EXT-X-MEDIA
            return line.replace(/URI=["']([^"']+)["']/g, (match, uri) => {
              const fullUrl = new URL(uri, baseUrl).toString();
              if (fullUrl.includes('/api/providers/proxy')) return match;
              const sessionPart = sessionParam ? `&session=${encodeURIComponent(sessionParam)}` : '';
              return `URI="/api/providers/proxy?url=${encodeURIComponent(fullUrl)}${sessionPart}"`;
            });
          }

          // Resolve relative or absolute URL for segments
          const fullUrl = new URL(trimmed, baseUrl).toString();
          if (fullUrl.includes('/api/providers/proxy')) return line;

          const sessionPart = sessionParam ? `&session=${encodeURIComponent(sessionParam)}` : '';
          return `/api/providers/proxy?url=${encodeURIComponent(fullUrl)}${sessionPart}`;
        })
        .join('\n');

      return new NextResponse(rewritten, {
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache',
        },
      });
    }

    // Forward binary media as it arrives. A full-file buffer delays playback
    // for large MKV sources and prevents the transcoder from starting promptly.
    const responseHeaders: Record<string, string> = {
      'Content-Type': contentType || 'video/MP2T',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    };

    // Forward range response headers
    if (res.status === 206) {
      const contentRange = res.headers.get('content-range');
      const contentLength = res.headers.get('content-length');
      if (contentRange) responseHeaders['Content-Range'] = contentRange;
      if (contentLength) responseHeaders['Content-Length'] = contentLength;
    }

    return new NextResponse(res.body, {
      status: res.status,
      headers: responseHeaders,
    });
  } catch (error: any) {
    console.error('Stream proxy error:', error);
    return new NextResponse('Stream proxy failed', { status: 502 });
  }
}

async function isM3U8Content(res: Response): Promise<boolean> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const url = res.url.toLowerCase();

  if (
    contentType.includes('application/vnd.apple.mpegurl') ||
    contentType.includes('application/x-mpegurl') ||
    contentType.includes('audio/mpegurl') ||
    url.includes('.m3u8')
  ) {
    return true;
  }
  return false;
}
