import { checkFileAccess } from '@/lib/access';
import { getIdentity, jsonError } from '@/lib/clerk-identity';
import { ensureIndexes, getDb } from '@/lib/office-db';

export async function GET() {
  try {
    const identity = await getIdentity(); if (!identity) return jsonError('Unauthorized', 401);
    await ensureIndexes();
    const db = await getDb();
    const { listAccessibleFiles } = await import('@/lib/access');
    const files = await listAccessibleFiles(db, identity);
    return Response.json({ files });
  } catch (err) { return jsonError(err instanceof Error ? err.message : 'error', 500); }
}

export async function POST(request: Request) {
  try {
    const identity = await getIdentity(); if (!identity) return jsonError('Unauthorized', 401);
    await ensureIndexes();
    const db = await getDb();
    const body = await request.json().catch(() => ({})) as { name?: string; type?: string };
    const { createBlankFile } = await import('@/lib/create-file');
    const file = await createBlankFile(db, identity, body.name || '', body.type || '.docx');
    return Response.json({ file }, { status: 201 });
  } catch (err) {
    const status = (err as { status?: number }).status || 500;
    return jsonError(err instanceof Error ? err.message : 'error', status);
  }
}

// checkFileAccess re-export not used here; imported for tree clarity.
void checkFileAccess;
