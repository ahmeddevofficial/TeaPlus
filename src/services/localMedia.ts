import { createHmac, timingSafeEqual } from 'node:crypto';
import { readdir, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';

export const MEDIA_SESSION_COOKIE = 'tea_media_access';
const SUPPORTED_EXTENSIONS = new Set(['.avi', '.m4v', '.mkv', '.mov', '.mp4', '.mpeg', '.mpg', '.webm']);
const MIME_TYPES: Record<string, string> = {
  '.avi': 'video/x-msvideo',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.webm': 'video/webm',
};

export interface LocalMediaFile {
  filename: string;
  size: number;
  modifiedAt: string;
  contentType: string;
}

export function localMediaConfigured(): boolean {
  return Boolean(process.env.MEDIA_STORAGE_DIR && process.env.MEDIA_ACCESS_TOKEN);
}

function readCookie(request: Request): string | undefined {
  const raw = request.headers.get('cookie') || '';
  const value = raw
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(MEDIA_SESSION_COOKIE + '='))
    ?.slice(MEDIA_SESSION_COOKIE.length + 1);
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

export function isLocalMediaAuthorized(request: Request): boolean {
  const expected = process.env.MEDIA_ACCESS_TOKEN;
  const provided = readCookie(request);
  if (!expected || !provided) return false;
  const [expiryText, signature, extra] = provided.split('.');
  const expiry = Number(expiryText);
  if (extra !== undefined || !Number.isSafeInteger(expiry) || expiry < Date.now() || expiry > Date.now() + 3_600_000) {
    return false;
  }
  const expectedSignature = createHmac('sha256', expected).update(`tea-media:${expiryText}`).digest('hex');
  const expectedBytes = Buffer.from(expectedSignature);
  const providedBytes = Buffer.from(signature || '');
  return expectedBytes.length === providedBytes.length && timingSafeEqual(expectedBytes, providedBytes);
}

export function localMediaCookie(token: string, secure: boolean): string {
  const expiry = String(Date.now() + 3_600_000);
  const signature = createHmac('sha256', token).update(`tea-media:${expiry}`).digest('hex');
  return `${MEDIA_SESSION_COOKIE}=${encodeURIComponent(`${expiry}.${signature}`)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600${secure ? '; Secure' : ''}`;
}

export function clearLocalMediaCookie(secure: boolean): string {
  return `${MEDIA_SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;
}

function getConfiguredRoot(): string {
  const configured = process.env.MEDIA_STORAGE_DIR;
  if (!configured) throw new Error('MEDIA_STORAGE_DIR is not configured.');
  return resolve(configured);
}

function validateFilename(filename: string): string {
  if (
    !filename ||
    filename.length > 255 ||
    filename === '.' ||
    filename === '..' ||
    filename.includes('/') ||
    filename.includes('\\') ||
    filename !== filename.trim()
  ) {
    throw new Error('Invalid media filename.');
  }
  const extension = extname(filename).toLowerCase();
  if (!SUPPORTED_EXTENSIONS.has(extension)) throw new Error('Unsupported media type.');
  return extension;
}

export async function resolveLocalMediaFile(filename: string) {
  const extension = validateFilename(filename);
  const root = await realpath(getConfiguredRoot());
  const file = await realpath(join(root, filename));
  const relativePath = relative(root, file);
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error('Media file is outside the configured folder.');
  }
  const details = await stat(file);
  if (!details.isFile()) throw new Error('Media file was not found.');
  return {
    path: file,
    size: details.size,
    modifiedAt: details.mtime.toISOString(),
    contentType: MIME_TYPES[extension] || 'application/octet-stream',
  };
}

export async function listLocalMediaFiles(): Promise<LocalMediaFile[]> {
  const root = await realpath(getConfiguredRoot());
  const entries = await readdir(root, { withFileTypes: true });
  const files: LocalMediaFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    try {
      const file = await resolveLocalMediaFile(entry.name);
      files.push({
        filename: entry.name,
        size: file.size,
        modifiedAt: file.modifiedAt,
        contentType: file.contentType,
      });
      if (files.length >= 1000) break;
    } catch {
      // Ignore unsupported or inaccessible entries.
    }
  }
  return files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}
