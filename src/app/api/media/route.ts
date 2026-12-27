import { NextResponse } from 'next/server';
import { isLocalMediaAuthorized, listLocalMediaFiles, localMediaConfigured } from '@/services/localMedia';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!localMediaConfigured()) {
    return NextResponse.json(
      { error: 'Set MEDIA_STORAGE_DIR and MEDIA_ACCESS_TOKEN to enable local media.' },
      { status: 503 },
    );
  }
  if (!isLocalMediaAuthorized(request)) {
    return NextResponse.json({ error: 'Unlock local media first.' }, { status: 401 });
  }
  try {
    return NextResponse.json({ files: await listLocalMediaFiles() }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch {
    return NextResponse.json({ error: 'Could not read the configured media folder.' }, { status: 500 });
  }
}
