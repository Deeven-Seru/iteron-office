import crypto from 'node:crypto';

export type Role = 'owner' | 'editor' | 'viewer';
export type GrantRole = Exclude<Role, 'owner'>;
export type GranteeType = 'user' | 'organization';

export type OfficeFile = {
  fileId: string;
  tenantId: string;
  ownerId: string;
  name: string;
  mime: string;
  size: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
  storageKey?: string;
};

export type Identity = { userId: string; tenantId: string };
export type ShareGrant = {
  shareId: string;
  fileId: string;
  tenantId: string;          // owning workspace, not grantee workspace
  granteeType: GranteeType;
  granteeId: string;
  role: GrantRole;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date | null;
};

export const WOPI_PERMS = ['read', 'write', 'rename', 'delete', 'write_relative'] as const;
export type WopiPerm = (typeof WOPI_PERMS)[number];

export function newFileId(): string { return `f_${crypto.randomUUID().replace(/-/g, '')}`; }
export function newShareId(): string { return `s_${crypto.randomUUID().replace(/-/g, '')}`; }

export function versionStorageKey(tenantId: string, fileId: string, version: number): string {
  return `tenants/${tenantId}/files/${fileId}/${version}`;
}

export function sanitizeFileName(name: string, maxLength = 180): string {
  let out = String(name ?? '').replace(/\\/g, '/').slice(0, 1000);
  out = out.slice(out.lastIndexOf('/') + 1);
  out = out.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  out = out.replace(/^\.+/, '').replace(/\.+$/, '');
  if (!out) out = 'untitled';
  if (out.length > maxLength) {
    const dot = out.lastIndexOf('.');
    const ext = dot > 0 ? out.slice(dot) : '';
    out = out.slice(0, maxLength - ext.length) + ext;
  }
  return out;
}

export function permsForRole(role: Role): WopiPerm[] {
  if (role === 'owner') return [...WOPI_PERMS];
  if (role === 'editor') return ['read', 'write', 'rename', 'write_relative'];
  return ['read'];
}

export function roleRank(role: Role | null): number {
  return role === 'owner' ? 3 : role === 'editor' ? 2 : role === 'viewer' ? 1 : 0;
}

export function pickRole(roles: Array<Role | null>): Role | null {
  let best: Role | null = null;
  for (const r of roles) if (roleRank(r) > roleRank(best)) best = r;
  return best;
}

export function permissionSatisfied(role: Role | null, required: string): boolean {
  const perms = role ? permsForRole(role) : [];
  return perms.includes(required as WopiPerm);
}
