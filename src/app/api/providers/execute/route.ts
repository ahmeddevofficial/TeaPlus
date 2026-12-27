import { NextResponse } from 'next/server';
import { executeProviderMethod } from '@/services/providerRunner';
import { createProxyHeaderSession } from '@/services/proxyHeaderSessions';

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
        throw new Error('Request body is too large.');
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

export async function POST(request: Request) {
  let providerId: string | undefined;
  let method: string | undefined;

  try {
    const statedLength = Number(request.headers.get('content-length') || 0);
    if (statedLength > 64 * 1024) {
      return NextResponse.json({ success: false, error: 'Request body is too large.' }, { status: 413 });
    }
    const rawBody = await readBodyWithinLimit(request, 64 * 1024);
    const body = JSON.parse(rawBody);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: 'A JSON object is required.' }, { status: 400 });
    }
    ({ providerId, method } = body as { providerId?: string; method?: string });
    const args = Array.isArray((body as { args?: unknown }).args)
      ? (body as { args: unknown[] }).args
      : [];
    const repoUrl = (body as { repoUrl?: unknown }).repoUrl;

    if (typeof providerId !== 'string' || typeof method !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Missing required parameters: providerId and method' },
        { status: 400 },
      );
    }
    if (repoUrl !== undefined && (typeof repoUrl !== 'string' || repoUrl.length > 2048)) {
      return NextResponse.json({ success: false, error: 'Invalid repository URL.' }, { status: 400 });
    }
    if (args.length > 16 || Buffer.byteLength(JSON.stringify(args), 'utf8') > 64 * 1024) {
      return NextResponse.json({ success: false, error: 'Provider arguments are too large.' }, { status: 413 });
    }

    const result = await executeProviderMethod(providerId, method, args, repoUrl as string | undefined);
    if (method === 'getVideoSources' && Array.isArray(result)) {
      const protectedSources = result.map((source) => {
        if (!source || typeof source !== 'object') return source;
        const { headers, ...publicSource } = source as Record<string, unknown>;
        const proxySession = createProxyHeaderSession(headers);
        return proxySession ? { ...publicSource, proxySession } : publicSource;
      });
      return NextResponse.json({ success: true, result: protectedSources });
    }
    return NextResponse.json({ success: true, result });
  } catch (error: any) {
    const msg: string = error?.message || 'Execution failed';
    if (msg === 'Request body is too large.') {
      return NextResponse.json({ success: false, error: msg }, { status: 413 });
    }

    // Provider-level errors (e.g. "no download links", "no playable links resolved",
    // search returned nothing, timeout) are expected outcomes — the provider ran but
    // found no results. Return 200 so the client's success-check handles it cleanly
    // and we don't flood the server console with 500s for routine failures.
    //
    // Only use 500 for infrastructure problems (request body unparseable, etc.) where
    // we couldn't even identify which provider/method to call.
    const isInfraError = !providerId || !method;
    const status = isInfraError ? 500 : 200;

    if (isInfraError) {
      console.error('Provider execute – infrastructure error:', msg);
    }
    // Provider-level failures are intentionally not logged server-side at error
    // level; the client logs them via resolveProviderStream's catch block.

    return NextResponse.json({ success: false, error: msg }, { status });
  }
}
