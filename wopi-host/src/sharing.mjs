// Per-file sharing checks shared by WOPI operations.

export function permsForRole(role) {
  if (role === 'owner') return ['read', 'write', 'rename', 'delete', 'write_relative'];
  if (role === 'editor') return ['read', 'write', 'rename', 'write_relative'];
  return ['read'];
}

function expiryClause() {
  return [
    { expiresAt: null },
    { expiresAt: { $exists: false } },
    { expiresAt: { $gt: new Date() } },
  ];
}

function grantsClause(claims) {
  const principals = [{ granteeType: 'user', granteeId: claims.sub }];
  if (claims.tenant) principals.push({ granteeType: 'organization', granteeId: claims.tenant });
  return principals;
}

/**
 * Real per-file access check. `requiredPerm` ∈ read/write/rename/delete/
 * write_relative. Owner + explicit user/organization grants. Current sharing
 * grants are consulted on every WOPI call, not just token issuance.
 */
export async function checkMongoFileAccess(db, { fileId, claims, file, requiredPerm = 'read' }) {
  if (!file || file.deletedAt || !claims?.sub) return false;

  if (file.ownerId === claims.sub) return true;   // owner check doesn't require tenant match

  let role = null;
  if (file.ownerId !== claims.sub) {
    const grants = await db.collection('shares').find({
      fileId,
      $and: [{ $or: expiryClause() }],
      $or: grantsClause(claims),
    }).toArray();
    if (grants.some((g) => g.role === 'editor')) role = 'editor';
    else if (grants.length > 0) role = 'viewer';
  } else {
    role = 'owner';
  }

  if (!role) return false;
  return permsForRole(role).includes(requiredPerm);
}
