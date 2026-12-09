import { checkFileAccess } from '@/lib/access';
import { getIdentity, jsonError } from '@/lib/clerk-identity';
import { ensureIndexes, getDb } from '@/lib/office-db';

const WOPI_HOST_URL = process.env.WOPI_HOST_URL || 'http://127.0.0.1:3001';
const APP_URL = process.env.APP_URL || 'http://localhost:3000';
const EDITOR_URL = process.env.EDITOR_URL || 'https://edit.iteron.deeven.me';

export async function POST(request: Request) {
  try {
    const identity = await getIdentity(); if (!identity) return jsonError('Unauthorized', 401);
    await ensureIndexes();
    const db = await getDb();

    const body = await request.json().catch(() => ({})) as { fileId?: string; mode?: string };
    const fileId = typeof body.fileId === 'string' ? body.fileId : '';
    if (!fileId) return jsonError('fileId required');

    const access = await checkFileAccess(db, fileId, identity, 'read');
    if (!access) return jsonError('file not found or no access', 404);

    // `mode=readonly` can only narrow, never widen, server-computed permissions.
    let permissions = access.permissions;
    if (body.mode === 'readonly') permissions = ['read'];

    const clerkToken = await (await import('@clerk/nextjs/server')).auth().then((a) => a.getToken());
    if (!clerkToken) return jsonError('Clerk session token unavailable', 401);

    const res = await fetch(`${WOPI_HOST_URL.replace(/\/+$/, '')}/auth/wopi-token`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${clerkToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, permissions }),
      cache: 'no-store',
    });
    const payload = await res.json().catch(() => ({})) as { error?: string; editorUrl?: string; [k: string]: unknown };
    if (!res.ok) return jsonError(payload.error || `WOPI token service ${res.status}`, res.status === 403 ? 403 : 502);

    return Response.json(payload, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : 'error', 500);
  }
}

void APP_URL; void EDITOR_URL;
