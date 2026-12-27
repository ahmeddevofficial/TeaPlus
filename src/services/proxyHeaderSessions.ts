import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

const TOKEN_TTL_MS = 30 * 60 * 1000;
const DEV_SECRET = 'tea-plus-local-proxy-session-development-key';

function encryptionKey(): Buffer {
  const secret = process.env.TEA_PROXY_SESSION_SECRET || (process.env.NODE_ENV === 'production' ? '' : DEV_SECRET);
  if (secret.length < 32) {
    throw new Error('Set TEA_PROXY_SESSION_SECRET to a random value of at least 32 characters.');
  }
  return createHash('sha256').update(secret).digest();
}

export function createProxyHeaderSession(rawHeaders: unknown): string | undefined {
  if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) return undefined;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(rawHeaders)) {
    if (
      !/^[!#$%&'*+.^_|~0-9A-Za-z-]{1,100}$/.test(name) ||
      typeof value !== 'string' ||
      value.length > 4096 ||
      /[\r\n]/.test(value)
    ) {
      throw new Error('Provider returned invalid stream headers.');
    }
    if (!['host', 'connection', 'content-length', 'transfer-encoding'].includes(name.toLowerCase())) {
      headers[name] = value;
    }
  }
  if (!Object.keys(headers).length) return undefined;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const payload = Buffer.from(JSON.stringify({ expiresAt: Date.now() + TOKEN_TTL_MS, headers }));
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function readProxyHeaderSession(token: string): Record<string, string> {
  if (!/^[A-Za-z0-9_-]{40,12_000}$/.test(token)) throw new Error('Invalid proxy session.');
  const bytes = Buffer.from(token, 'base64url');
  if (bytes.length < 29) throw new Error('Invalid proxy session.');
  const iv = bytes.subarray(0, 12);
  const tag = bytes.subarray(12, 28);
  const encrypted = bytes.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  const payload = JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')) as {
    expiresAt?: number;
    headers?: Record<string, string>;
  };
  if (!payload || typeof payload.expiresAt !== 'number' || payload.expiresAt < Date.now()) {
    throw new Error('Proxy session expired.');
  }
  return payload.headers || {};
}
