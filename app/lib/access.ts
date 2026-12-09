import type { Db } from 'mongodb';
import type { OfficeFile, Identity, Role, ShareGrant, WopiPerm } from './access-pure';
import { permissionSatisfied, permsForRole, pickRole } from './access-pure';

export async function getActiveFile(db: Db, fileId: string): Promise<OfficeFile | null> {
  return db.collection<OfficeFile>('files').findOne({ fileId, deletedAt: null });
}

/** Owner / explicit user share / explicit organization share. No ambient org admin. */
export async function getFileRole(db: Db, file: OfficeFile, identity: Identity): Promise<Role | null> {
  if (!identity.userId || !file || file.deletedAt) return null;
  if (file.ownerId === identity.userId) return 'owner';

  const now = new Date();
  const expiry = [{ expiresAt: null }, { expiresAt: { $gt: now } }, { expiresAt: { $exists: false } }];
  const grants = await db.collection<ShareGrant>('shares').find({
    fileId: file.fileId,
    $and: [{ $or: expiry }],
    $or: [
      { granteeType: 'user', granteeId: identity.userId },
      { granteeType: 'organization', granteeId: identity.tenantId },
    ],
  }).toArray();

  const roles: Array<Role | null> = grants.map((g) => (g.role === 'editor' ? 'editor' : 'viewer'));
  return pickRole(roles);
}

export async function checkFileAccess(
  db: Db,
  fileId: string,
  identity: Identity,
  requiredPerm = 'read',
): Promise<{ file: OfficeFile; role: Role; permissions: WopiPerm[] } | null> {
  const file = await getActiveFile(db, fileId);
  if (!file) return null;
  const role = await getFileRole(db, file, identity);
  if (!role || !permissionSatisfied(role, requiredPerm)) return null;
  return { file, role, permissions: permsForRole(role) };
}

export async function listAccessibleFiles(db: Db, identity: Identity): Promise<Array<OfficeFile & { role: Role }>> {
  if (!identity.userId) return [];
  const now = new Date();
  const grants = await db.collection<ShareGrant>('shares').find({
    $and: [{ $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }, { expiresAt: { $exists: false } }] }],
    $or: [
      { granteeType: 'user', granteeId: identity.userId },
      { granteeType: 'organization', granteeId: identity.tenantId },
    ],
  }).toArray();

  const sharedIds = [...new Set(grants.map((g) => g.fileId))];
  const query: Record<string, unknown> = { deletedAt: null };
  query.$or = [{ ownerId: identity.userId }, { fileId: { $in: sharedIds } }];

  const files = await db.collection<OfficeFile>('files').find(query).sort({ updatedAt: -1 }).toArray();
  const out: Array<OfficeFile & { role: Role }> = [];
  for (const file of files) {
    const role = await getFileRole(db, file, identity);
    if (role) out.push({ ...file, role });
  }
  return out;
}

export async function audit(db: Db, event: Record<string, unknown>): Promise<void> {
  await db.collection('auditLog').insertOne({ at: new Date(), ...event });
}
