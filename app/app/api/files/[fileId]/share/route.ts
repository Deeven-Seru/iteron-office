import type { ShareGrant } from '@/lib/access-pure';
import { newShareId } from '@/lib/access-pure';
import { checkFileAccess, audit } from '@/lib/access';
import { getIdentity, jsonError } from '@/lib/clerk-identity';
import { ensureIndexes, getDb } from '@/lib/office-db';

type Params = { params: Promise<{ fileId: string }> };

async function requireOwner(fileId: string, userId: string) {
  const db = await getDb();
  const file = await db.collection('files').findOne({ fileId, deletedAt: null });
  if (!file) return { error: jsonError('file not found', 404), db };
  if (file.ownerId !== userId) return { error: jsonError('only owner can manage sharing', 403), db };
  return { file, db };
}

export async function GET(_req: Request, { params }: Params) {
  try {
    const identity = await getIdentity(); if (!identity) return jsonError('Unauthorized', 401);
    await ensureIndexes();
    const { fileId } = await params;
    const access = await checkFileAccess(await getDb(), fileId, identity, 'read');
    if (!access) return jsonError('file not found or no access', 404);
    if (access.role !== 'owner') return jsonError('only owner can view sharing', 403);

    const shares = await (await getDb()).collection<ShareGrant>('shares').find({ fileId }).sort({ createdAt: -1 }).toArray();
    return Response.json({ shares });
  } catch (err) { return jsonError(err instanceof Error ? err.message : 'error', 500); }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const identity = await getIdentity(); if (!identity) return jsonError('Unauthorized', 401);
    await ensureIndexes();
    const { fileId } = await params;

    const { error, db, file } = await requireOwner(fileId, identity.userId);
    if (error || !db || !file) return error!;

    const body = await request.json().catch(() => ({})) as {
      granteeType?: string; granteeId?: string; role?: string; expiresAt?: string | null;
    };
    const granteeType = body.granteeType === 'organization' ? 'organization' : 'user';
    const granteeId = typeof body.granteeId === 'string' ? body.granteeId.trim() : '';
    const role = body.role === 'editor' ? 'editor' : 'viewer';
    if (!granteeId) return jsonError('granteeId required');             // Clerk user id, or organization id
    if (granteeId.length > 200) return jsonError('granteeId too long');
    if (granteeType === 'user' && granteeId === identity.userId) return jsonError('owner already has access');

    let expiresAt: Date | null = null;
    if (body.expiresAt) {
      const d = new Date(body.expiresAt);
      if (Number.isNaN(d.getTime())) return jsonError('malformed expiresAt');
      expiresAt = d;
    }

    const share: ShareGrant = {
      shareId: newShareId(),
      fileId,
      tenantId: file.tenantId,
      granteeType,
      granteeId,
      role,
      createdBy: identity.userId,
      createdAt: new Date(),
      expiresAt,
    };

    // Upsert grant for this principal; strongest requested role replaces old
    // (caller can `DELETE` first if lowering permissions).
    await db.collection<ShareGrant>('shares').updateOne(
      { fileId, granteeType, granteeId },
      (() => {
        const { shareId, ...rest } = share;
        void shareId;
        return {
          $set: { ...rest, createdAt: new Date() },
          $setOnInsert: { shareId: share.shareId },
        };
      })(),
      { upsert: true },
    );
    await audit(db, { type: 'file.share', fileId, userId: identity.userId, granteeType, granteeId, role });
    return Response.json({ share }, { status: 201 });
  } catch (err) { return jsonError(err instanceof Error ? err.message : 'error', 500); }
}

export async function DELETE(request: Request, { params }: Params) {
  try {
    const identity = await getIdentity(); if (!identity) return jsonError('Unauthorized', 401);
    await ensureIndexes();
    const { fileId } = await params;
    const { error, db } = await requireOwner(fileId, identity.userId); if (error || !db) return error!;

    const url = new URL(request.url);
    const shareId = url.searchParams.get('shareId');
    const granteeId = url.searchParams.get('granteeId');
    const query: Record<string, unknown> = { fileId };
    if (shareId) query.shareId = shareId;
    else if (granteeId) query.granteeId = granteeId;
    else return jsonError('shareId or granteeId required');

    const result = await db.collection<ShareGrant>('shares').deleteOne(query);
    if (result.deletedCount === 0) return jsonError('share not found', 404);
    await audit(db, { type: 'file.share_revoke', fileId, userId: identity.userId });
    return Response.json({ ok: true });
  } catch (err) { return jsonError(err instanceof Error ? err.message : 'error', 500); }
}
