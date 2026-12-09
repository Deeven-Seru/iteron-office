import { getIdentity, jsonError } from '@/lib/clerk-identity';
import { ensureIndexes, getDb } from '@/lib/office-db';
import { createFileFromBuffer } from '@/lib/create-file';

export async function POST(request: Request) {
  try {
    const identity = await getIdentity(); if (!identity) return jsonError('Unauthorized', 401);
    await ensureIndexes();
    const db = await getDb();

    const form = await request.formData();
    const file = form.get('file');
    if (!(file instanceof File)) return jsonError('multipart file required');
    const requestedName = typeof form.get('name') === 'string' ? String(form.get('name')) : file.name;

    const bytes = Buffer.from(await file.arrayBuffer());
    const created = await createFileFromBuffer(db, identity, requestedName || file.name, bytes, file.type || undefined);
    return Response.json({ file: created }, { status: 201 });
  } catch (err) {
    const status = (err as { status?: number }).status || 500;
    return jsonError(err instanceof Error ? err.message : 'error', status);
  }
}
