import { fork } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { ZangetsuManifest, ZangetsuSource } from '@/types/provider';

const DEFAULT_REPO_RAW = 'https://raw.githubusercontent.com/Spyou/zangetsu-providers/main';
// Official extension repository used when the user has not configured a repo.
// Without a default source the manifest is empty and no title can play.
const OFFICIAL_REPO_URL = 'https://github.com/Spyou/zangetsu-providers';

// ── Timeouts & Limits ─────────────────────────────────────────────────────────
/** Per-HTTP-request timeout inside provider sandbox */
const SANDBOX_FETCH_TIMEOUT_MS = 12_000;
/** Total budget per provider method call (search / getEpisodes / getVideoSources) */
const METHOD_TIMEOUT_MS = 20_000;
const MAX_ACTIVE_PROVIDER_WORKERS = 4;
const MAX_PROVIDER_FETCHES = 50;
const MAX_PROVIDER_FETCH_BYTES = 4 * 1024 * 1024;
const MAX_PROVIDER_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_PROVIDER_SCRIPT_BYTES = 2 * 1024 * 1024;
/** How long manifest / scripts stay cached */
const CACHE_TTL = 1000 * 60 * 30; // 30 min
/** Maximum entries held in the remote script cache. */
const MAX_CACHE_SIZE = 50;

export const ALLOWED_PROVIDER_METHODS = new Set([
  'getInfo',
  'getHome',
  'search',
  'popular',
  'getDetail',
  'getEpisodes',
  'getVideoSources',
  'getSettings',
]);

// ── In-process caches ─────────────────────────────────────────────────────────
let cachedManifest: { data: ZangetsuManifest; timestamp: number } | null = null;
const scriptCache = new Map<string, { code: string; timestamp: number }>();

/**
 * Compiled provider function objects — avoids re-eval on every API call.
 * Key: `${customRepoUrl || 'default'}:${providerId}:${scriptVersion}`
 */
let activeProviderWorkers = 0;

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, maxSize = MAX_CACHE_SIZE): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= maxSize) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

// ── Fallback ──────────────────────────────────────────────────────────────────
// Fallback manifest is now empty to prioritize the Extension Repository system.
export const FALLBACK_MANIFEST: ZangetsuManifest = {
  name: 'Extensions Hub',
  description: 'Dynamic extensions repository for streaming scrapers.',
  sources: [],
};

// ── SSRF & URL Validation ─────────────────────────────────────────────────────

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return true;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;

  const [a, b, c] = nums;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function parseIpv6Groups(rawIp: string): number[] | null {
  let ip = rawIp.toLowerCase();
  if (ip.includes('%')) return null;

  // Handle dotted-quad IPv4 suffix (e.g., ::ffff:127.0.0.1)
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const ipv4Part = ip.slice(lastColon + 1);
    if (net.isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split('.').map(Number);
    const g1 = ((octets[0] << 8) | octets[1]).toString(16);
    const g2 = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon)}:${g1}:${g2}`;
  }

  const dblParts = ip.split('::');
  if (dblParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (const t of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(t)) return null;
      out.push(parseInt(t, 16));
    }
    return out;
  };

  if (dblParts.length === 1) {
    const groups = parseSide(dblParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(dblParts[0]);
  const right = parseSide(dblParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);
  if (version === 4) {
    return isPrivateIpv4(clean);
  }
  if (version === 6) {
    const groups = parseIpv6Groups(clean);
    if (!groups) return true;
    // Unspecified ::
    if (groups.every((g) => g === 0)) return true;
    // Loopback ::1
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true;
    // IPv4-mapped ::ffff:0:0/96
    if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return true;
    // IPv4-compatible ::/96
    if (groups.slice(0, 6).every((g) => g === 0)) return true;
    // Link-local fe80::/10
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    // Site-local fec0::/10
    if ((groups[0] & 0xffc0) === 0xfec0) return true;
    // ULA fc00::/7
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    // Multicast ff00::/8
    if ((groups[0] & 0xff00) === 0xff00) return true;
    // Documentation 2001:db8::/32
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;
    return false;
  }
  return true;
}

/**
 * Validate a remote URL against SSRF vectors (protocol allowlist + DNS/IP private range blocking).
 * By default requires `https:`; pass `allowHttp = true` only for stream proxy / sandbox fetch.
 */
export async function assertSafeRemoteUrl(rawUrl: string, allowHttp = false): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid remote URL');
  }

  const allowedProtocol =
    parsed.protocol === 'https:' || (allowHttp && parsed.protocol === 'http:');
  if (!allowedProtocol) {
    throw new Error(`Disallowed URL protocol: ${parsed.protocol}`);
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed');
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    throw new Error('Missing hostname in URL');
  }

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error(`Blocked local hostname: ${hostname}`);
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`Blocked private or reserved IP: ${hostname}`);
    }
    return parsed;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw new Error(`Failed to resolve hostname: ${hostname}`);
  }

  if (!records || records.length === 0) {
    throw new Error(`No DNS records found for hostname: ${hostname}`);
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error(`Blocked private or reserved address resolved for ${hostname}`);
    }
  }

  return parsed;
}

/**
 * Perform a fetch while manually validating every redirect target against SSRF rules.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  options: { allowHttp?: boolean; maxRedirects?: number; followRedirects?: boolean } = {},
): Promise<Response> {
  const { allowHttp = false, maxRedirects = 5, followRedirects = true } = options;
  let currentUrl = (await assertSafeRemoteUrl(rawUrl, allowHttp)).toString();
  let currentInit: RequestInit = { ...init, redirect: 'manual' };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetchPinned(currentUrl, currentInit);
    const isRedirect = [301, 302, 303, 307, 308].includes(res.status);
    if (!isRedirect || !followRedirects) {
      return res;
    }

    const location = res.headers.get('location');
    if (!location) {
      return res;
    }

    await res.body?.cancel().catch(() => {});

    if (hop === maxRedirects) {
      throw new Error(`Too many redirects while fetching ${rawUrl}`);
    }

    const previousOrigin = new URL(currentUrl).origin;
    const nextUrl = new URL(location, currentUrl).toString();
    currentUrl = (await assertSafeRemoteUrl(nextUrl, allowHttp)).toString();

    if (new URL(currentUrl).origin !== previousOrigin) {
      const headers = new Headers(currentInit.headers);
      headers.delete('authorization');
      headers.delete('cookie');
      headers.delete('proxy-authorization');
      currentInit = { ...currentInit, headers };
    }

    const method = (currentInit.method || 'GET').toUpperCase();
    if ([301, 302, 303].includes(res.status) && method !== 'GET' && method !== 'HEAD') {
      currentInit = {
        ...currentInit,
        method: 'GET',
        body: undefined,
      };
    }
  }

  throw new Error('Redirect handling exhausted');
}

async function fetchPinned(rawUrl: string, init: RequestInit): Promise<Response> {
  const url = new URL(rawUrl);
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  let addresses: Array<{ address: string; family: number }>;
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) throw new Error(`Blocked private or reserved IP: ${hostname}`);
    addresses = [{ address: hostname, family: net.isIP(hostname) }];
  } else {
    addresses = await dns.lookup(hostname, { all: true });
    if (!addresses.length || addresses.some((entry) => isPrivateOrReservedIp(entry.address))) {
      throw new Error(`Blocked private or reserved address resolved for ${hostname}`);
    }
  }

  const headers = new Headers(init.headers);
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'identity');
  const requestHeaders: Record<string, string> = {};
  headers.forEach((value, key) => {
    requestHeaders[key] = value;
  });
  const firstAddress = addresses[0];
  const lookup = ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (options?.all) callback(null, addresses);
    else callback(null, firstAddress.address, firstAddress.family);
  }) as never;
  const transport = url.protocol === 'https:' ? https : http;

  return new Promise<Response>((resolve, reject) => {
    const request = transport.request(
      url,
      {
        method: init.method || 'GET',
        headers: requestHeaders,
        lookup,
        agent: false,
        ...(init.signal ? { signal: init.signal as AbortSignal } : {}),
        ...(url.protocol === 'https:' && net.isIP(hostname) === 0 ? { servername: hostname } : {}),
      },
      (incoming) => {
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) {
            for (const entry of value) responseHeaders.append(key, entry);
          } else if (value !== undefined) {
            responseHeaders.set(key, value);
          }
        }
        const status = incoming.statusCode || 502;
        const body = [204, 205, 304].includes(status)
          ? null
          : Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
        const response = new Response(body, {
          status,
          statusText: incoming.statusMessage,
          headers: responseHeaders,
        });
        Object.defineProperty(response, 'url', { value: url.href });
        resolve(response);
      },
    );

    request.once('error', reject);
    const body = init.body;
    if (typeof body === 'string' || Buffer.isBuffer(body) || body instanceof Uint8Array) {
      request.end(body);
    } else if (body instanceof URLSearchParams) {
      request.end(body.toString());
    } else if (body instanceof ReadableStream) {
      Readable.fromWeb(body as unknown as import('node:stream/web').ReadableStream).pipe(request);
    } else if (body) {
      request.destroy(new Error('Unsupported remote request body type.'));
    } else {
      request.end();
    }
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Race a promise against a rejection timeout and always clear the timer. */
async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timeout (${ms}ms) [${label}]`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
}

// ── Manifest ──────────────────────────────────────────────────────────────────

export interface ManifestLoad {
  manifest: ZangetsuManifest;
  manifestUrl: string;
  usingFallback: boolean;
  error?: string;
}

function describeFetchError(err: unknown): string {
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
  const code = cause?.code;
  if (code === 'SELF_SIGNED_CERT_IN_CHAIN' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') {
    return 'The repository certificate was rejected by this computer’s trust store.';
  }
  if (err instanceof Error && err.message) return err.message;
  return 'Could not download the repository.';
}

/**
 * Turn a GitHub repo page, tree link, blob link, or raw file URL into manifest URLs.
 * A plain repository is tried on `main`, then `master`.
 */
export function manifestCandidates(rawInput: string): string[] {
  const input = rawInput.trim();
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('Enter a full https URL for the repository.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Repository URLs must use https.');
  }

  const host = parsed.hostname.toLowerCase();
  const parts = parsed.pathname
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });

  if (host === 'github.com') {
    if (parts.length < 2) {
      throw new Error('That GitHub URL is missing an owner and repository name.');
    }
    const [owner, repoRaw, kind, branch, ...rest] = parts;
    const repo = repoRaw.replace(/\.git$/i, '');

    if ((kind === 'blob' || kind === 'tree') && branch) {
      // `blob` links name a specific file; `tree` links name a folder whose
      // manifest is its index.json. Previously both cases appended `/index.json`,
      // so a blob link such as ".../blob/main/sources/foo.js" was turned into the
      // invalid ".../sources/foo.js/index.json".
      const rawPath = rest.join('/').replace(/\/$/, '');
      const path =
        kind === 'tree' && !rawPath.endsWith('.json')
          ? `${rawPath ? `${rawPath}/` : ''}index.json`
          : rawPath;

      return [`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`];
    }

    // For a base repo URL, try common default branches and the root index.json
    return ['main', 'master', 'dev'].map(
      (defaultBranch) =>
        `https://raw.githubusercontent.com/${owner}/${repo}/${defaultBranch}/index.json`,
    );
  }

  // Handle Codeberg / Gitea / Custom Git hosts (simplistic approach)
  if (host === 'codeberg.org') {
    const [owner, repo] = parts;
    return [`https://codeberg.org/${owner}/${repo}/raw/branch/main/index.json`];
  }

  const asString = parsed.toString();
  if (asString.endsWith('.json')) return [asString];
  return [`${asString.replace(/\/$/, '')}/index.json`];
}

async function fetchManifestDocument(url: string, isCustom: boolean): Promise<ZangetsuManifest> {
  await assertSafeRemoteUrl(url, false);

  const res = await withTimeout(
    safeFetch(
      url,
      {
        headers: { 'User-Agent': 'TeaPlus-ProviderClient/1.0', Accept: 'application/json' },
        next: isCustom ? { revalidate: 0 } : { revalidate: 1800 },
      },
      { allowHttp: false },
    ),
    10_000,
    'getManifest',
  );

  if (!res.ok) {
    throw new Error(`Failed to fetch manifest from ${url} (HTTP ${res.status})`);
  }

  let data: ZangetsuManifest;
  try {
    data = JSON.parse(await readBoundedText(res, MAX_MANIFEST_BYTES)) as ZangetsuManifest;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid manifest format: response was not valid JSON.');
    throw error;
  }
  if (!data || !Array.isArray(data.sources) || data.sources.length > 500) {
    throw new Error('Invalid manifest format: missing sources array');
  }
  if (
    data.sources.some(
      (source) =>
        !source ||
        typeof source.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(source.id) ||
        typeof source.name !== 'string' ||
        typeof source.file !== 'string' ||
        source.file.length > 2048 ||
        typeof source.version !== 'string',
    )
  ) {
    throw new Error('Invalid manifest format: a source entry is malformed.');
  }

  const baseUrl = url.substring(0, url.lastIndexOf('/'));
  data.sources = data.sources.map((source) => {
    const rawLogo = typeof source.logo === 'string' ? source.logo : '';
    const resolvedLogo = rawLogo.startsWith('http')
      ? rawLogo
      : rawLogo
        ? `${baseUrl}/${rawLogo.replace(/^\//, '')}`
        : '';

    let fileUrl = source.file;
    if (!fileUrl.startsWith('http')) {
      fileUrl = `${baseUrl}/${fileUrl.replace(/^\//, '')}`;
    }

    return {
      ...source,
      logo: resolvedLogo,
      file: fileUrl, // Ensure file URL is fully resolved
      sourceRepo: isCustom ? url : 'https://github.com/Spyou/zangetsu-providers',
      customRepoUrl: isCustom ? url : undefined,
      description:
        source.description ||
        FALLBACK_MANIFEST.sources.find((item) => item.id === source.id)?.description ||
        `${source.name} ${source.type} streaming extension.`,
    };
  });
  data.resolvedManifestUrl = url;
  return data;
}

function shouldTryNextCandidate(err: unknown): boolean {
  const message = err instanceof Error ? err.message : '';
  return /HTTP 404|Invalid manifest format|Unexpected token|not valid JSON/i.test(message);
}

export async function loadManifest(customRepoUrl?: string): Promise<ManifestLoad> {
  if (!customRepoUrl && cachedManifest && Date.now() - cachedManifest.timestamp < CACHE_TTL) {
    return {
      manifest: cachedManifest.data,
      manifestUrl: cachedManifest.data.resolvedManifestUrl || '',
      usingFallback: false,
    };
  }

  // When no custom repo is supplied, fall back to the official extension
  // repository so there is always a default set of sources available.
  const repoUrl = customRepoUrl || OFFICIAL_REPO_URL;
  const candidates = manifestCandidates(repoUrl);
  let lastError: unknown;

  for (const url of candidates) {
    try {
      const manifest = await fetchManifestDocument(url, Boolean(customRepoUrl));
      if (!customRepoUrl) {
        cachedManifest = { data: manifest, timestamp: Date.now() };
      }
      return { manifest, manifestUrl: url, usingFallback: false };
    } catch (err) {
      lastError = err;
      if (shouldTryNextCandidate(err)) continue;
      break;
    }
  }

  const error = describeFetchError(lastError);
  if (customRepoUrl) {
    throw new Error(error);
  }

  console.warn('Error fetching manifest, returning fallback:', lastError);
  return {
    manifest: { ...FALLBACK_MANIFEST, usingFallback: true, manifestError: error },
    manifestUrl: '',
    usingFallback: true,
    error,
  };
}

export async function getManifest(customRepoUrl?: string): Promise<ZangetsuManifest> {
  return (await loadManifest(customRepoUrl)).manifest;
}

// ── Script download ───────────────────────────────────────────────────────────

export async function getProviderScript(
  source: ZangetsuSource,
  customRepoUrl?: string,
): Promise<string> {
  const cacheKey = `${customRepoUrl || 'default'}:${source.id}:${source.version}`;
  const cached = scriptCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) return cached.code;

  let fileUrl = source.file;
  if (!fileUrl.startsWith('http')) {
    const baseRepo = customRepoUrl
      ? customRepoUrl.substring(0, customRepoUrl.lastIndexOf('/'))
      : DEFAULT_REPO_RAW;
    fileUrl = `${baseRepo}/${source.file.replace(/^\//, '')}`;
  }

  await assertSafeRemoteUrl(fileUrl, false);

  const res = await withTimeout(
    safeFetch(
      fileUrl,
      { headers: { 'User-Agent': 'TeaPlus-ProviderClient/1.0', Accept: '*/*' } },
      { allowHttp: false },
    ),
    15_000,
    `download:${source.id}`,
  );

  if (!res.ok) {
    throw new Error(`Failed to download provider script from ${fileUrl} (HTTP ${res.status})`);
  }

  const code = await readBoundedText(res, MAX_PROVIDER_SCRIPT_BYTES);
  setBoundedCache(scriptCache, cacheKey, { code, timestamp: Date.now() });
  return code;
}

// ── Restricted provider execution ────────────────────────────────────────────

function normalizeRepoIdentity(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  const path = parsed.pathname.replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase();
  return parsed.origin.toLowerCase() + path;
}

function assertTrustedProviderRepo(customRepoUrl?: string): void {
  if (!customRepoUrl || process.env.NODE_ENV !== 'production') return;
  const configured = (process.env.TEA_TRUSTED_PROVIDER_REPOS || OFFICIAL_REPO_URL)
    .split(';')
    .map((value) => value.trim())
    .filter(Boolean);
  const trusted = new Set(configured.map((value) => normalizeRepoIdentity(value)));
  if (!trusted.has(normalizeRepoIdentity(customRepoUrl))) {
    throw new Error('This provider repository is not trusted by the server. Add it to TEA_TRUSTED_PROVIDER_REPOS.');
  }
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const statedLength = Number(response.headers.get('content-length') || 0);
  if (statedLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Remote response is too large.');
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('Remote response is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(result);
}

async function brokerProviderFetch(
  message: Record<string, unknown>,
  child: ReturnType<typeof fork>,
  transferState: { calls: number; bytes: number; controllers: Map<number, AbortController> },
): Promise<void> {
  const id = Number(message.id);
  const sendResult = (payload: Record<string, unknown>) => {
    try {
      child.send({ type: 'fetch-result', id, ...payload });
    } catch {
      // The worker may have exited after the request was sent.
    }
  };
  if (!Number.isSafeInteger(id) || id < 1) return;
  if (transferState.calls >= MAX_PROVIDER_FETCHES) {
    sendResult({ error: 'Provider exceeded its network request budget.' });
    return;
  }
  transferState.calls += 1;

  const rawUrl = typeof message.url === 'string' ? message.url : '';
  const method = typeof message.method === 'string' ? message.method.toUpperCase() : 'GET';
  if (rawUrl.length > 8192 || !['GET', 'HEAD', 'POST'].includes(method)) {
    sendResult({ error: 'Invalid provider network request.' });
    return;
  }

  const headers = new Headers();
  if (message.headers && typeof message.headers === 'object' && !Array.isArray(message.headers)) {
    const entries = Object.entries(message.headers as Record<string, unknown>);
    if (entries.length > 64) {
      sendResult({ error: 'Provider sent too many request headers.' });
      return;
    }
    try {
      for (const [name, value] of entries) {
        if (!/^[!#$%&'*+.^_|~0-9A-Za-z-]+$/.test(name) || typeof value !== 'string' || value.length > 4096) {
          throw new Error('Invalid provider request header.');
        }
        if (!['host', 'connection', 'content-length', 'transfer-encoding'].includes(name.toLowerCase())) {
          headers.set(name, value);
        }
      }
    } catch {
      sendResult({ error: 'Invalid provider request headers.' });
      return;
    }
  }

  let body: string | undefined;
  if (typeof message.body === 'string') {
    if (message.body.length > 128 * 1024 || method !== 'POST') {
      sendResult({ error: 'Invalid provider request body.' });
      return;
    }
    body = message.body;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SANDBOX_FETCH_TIMEOUT_MS);
  transferState.controllers.set(id, controller);
  try {
    const response = await safeFetch(
      rawUrl,
      { method, headers, body, signal: controller.signal },
      { allowHttp: true },
    );
    const text = await readBoundedText(response, MAX_PROVIDER_FETCH_BYTES);
    transferState.bytes += Buffer.byteLength(text, 'utf8');
    if (transferState.bytes > MAX_PROVIDER_TOTAL_BYTES) {
      sendResult({ error: 'Provider exceeded its network response budget.' });
      return;
    }
    sendResult({
      response: {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries()),
        url: response.url || rawUrl,
        body: text,
      },
    });
  } catch (error) {
    const text = error instanceof Error ? error.message : 'Provider request failed.';
    sendResult({ error: text.slice(0, 1_000) });
  } finally {
    clearTimeout(timer);
    transferState.controllers.delete(id);
  }
}

async function executeInRestrictedWorker(
  providerId: string,
  method: string,
  args: unknown[],
  code: string,
): Promise<unknown> {
  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] || '0', 10);
  if (nodeMajor < 26) {
    throw new Error('Provider isolation requires Node.js 26 or newer.');
  }
  if (activeProviderWorkers >= MAX_ACTIVE_PROVIDER_WORKERS) {
    throw new Error('Provider workers are busy. Try again shortly.');
  }

  activeProviderWorkers += 1;
  const workerPath = join(process.cwd(), 'src', 'services', 'providerWorker.mjs');
  const runtimePath = join(process.cwd(), 'src', 'services', 'providerRuntime.mjs');
  const childEnv: Record<string, string> = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR']) {
    if (process.env[key]) childEnv[key] = process.env[key];
  }

  let child: ReturnType<typeof fork>;
  try {
    child = fork(/* turbopackIgnore: true */ workerPath, [], {
      execPath: process.execPath,
      execArgv: [
        '--permission',
        '--disable-sigusr1',
        '--max-old-space-size=128',
        '--allow-fs-read=' + runtimePath,
      ],
      cwd: process.cwd(),
      env: childEnv as NodeJS.ProcessEnv,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
  } catch (error) {
    activeProviderWorkers = Math.max(0, activeProviderWorkers - 1);
    throw error;
  }

  return new Promise<unknown>((resolve, reject) => {
    const transferState = { calls: 0, bytes: 0, controllers: new Map<number, AbortController>() };
    let settled = false;
    const timer = setTimeout(() => finish(new Error('Provider timed out after ' + METHOD_TIMEOUT_MS + 'ms.')), METHOD_TIMEOUT_MS);
    const finish = (error?: Error, result?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const controller of transferState.controllers.values()) controller.abort();
      transferState.controllers.clear();
      activeProviderWorkers = Math.max(0, activeProviderWorkers - 1);
      child.kill();
      if (error) reject(error);
      else resolve(result);
    };

    child.on('message', (message: unknown) => {
      if (!message || typeof message !== 'object') return;
      const event = message as Record<string, unknown>;
      if (event.type === 'fetch') {
        void brokerProviderFetch(event, child, transferState);
      } else if (event.type === 'result') {
        if (event.success === true) finish(undefined, event.result);
        else finish(new Error(typeof event.error === 'string' ? event.error : 'Provider execution failed.'));
      }
    });
    child.once('error', (error) => finish(error));
    child.once('exit', (code) => {
      if (!settled) finish(new Error('Provider worker exited unexpectedly (' + (code ?? 'unknown') + ').'));
    });
    child.send({ type: 'run', payload: { providerId, code, method, args } }, (error) => {
      if (error) finish(error);
    });
  });
}
// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Execute remote provider code in a permission-restricted child process.
 */
export async function executeProviderMethod(
  providerId: string,
  method: string,
  args: any[] = [],
  customRepoUrl?: string,
): Promise<any> {
  if (typeof providerId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(providerId)) {
    throw new Error('Invalid provider id.');
  }
  if (!ALLOWED_PROVIDER_METHODS.has(method)) {
    throw new Error(`Method "${method}" is not allowed.`);
  }
  if (!Array.isArray(args) || args.length > 16 || Buffer.byteLength(JSON.stringify(args), 'utf8') > 64 * 1024) {
    throw new Error('Invalid or oversized provider arguments.');
  }
  assertTrustedProviderRepo(customRepoUrl);

  const manifest = await getManifest(customRepoUrl);
  const source = manifest.sources.find((s) => s.id === providerId);
  if (!source) {
    throw new Error('No extensions added. Please install extensions from the Extensions Manager.');
  }

  const code = await getProviderScript(source, customRepoUrl);
  return executeInRestrictedWorker(providerId, method, args, code);
}
