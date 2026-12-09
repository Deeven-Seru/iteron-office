// Local immutable object storage. Single-replica testing / small self-host; use
// S3-compatible storage (R2/S3/MinIO) or Azure Blob in production.

import { promises as fs } from 'node:fs';
import path from 'node:path';

function keyToPath(root, key) {
  if (typeof key !== 'string' || key.length === 0) throw new Error('key required');
  if (key.startsWith('/') || key.startsWith('\\')) throw new Error('absolute key rejected');
  const parts = key.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..' || part.includes('\\'))) {
    throw new Error('unsafe object key');
  }
  const resolved = path.resolve(root, ...parts);
  const rootResolved = path.resolve(root);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    throw new Error('key escapes root');
  }
  return resolved;
}

export class LocalFileStorage {
  constructor(root) { this.root = root; }

  async read(key) { return fs.readFile(keyToPath(this.root, key)); }

  async write(key, bytes) {
    const target = keyToPath(this.root, key);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
    await fs.writeFile(tmp, Buffer.from(bytes));
    await fs.rename(tmp, target);            // immutable versions are never overwritten by PutFile
    return { key, size: bytes.length };
  }

  async readVersion(tenantId, fileId, version) {
    const key = `tenants/${tenantId}/files/${fileId}/${version}`;
    if (version === 0 && !(await exists(keyToPath(this.root, key)))) return Buffer.alloc(0);
    return this.read(key);
  }

  async writeVersion(tenantId, fileId, version, bytes) {
    const key = `tenants/${tenantId}/files/${fileId}/${version}`;
    return this.write(key, bytes);
  }

  async deletePrefix(prefix) { return removeDirPrefix(this.root, prefix); }
}

async function exists(p) { try { await fs.stat(p); return true; } catch { return false; } }

async function removeDirPrefix(root, prefix) {
  const target = keyToPath(root, prefix);
  // Only used for orphan reconciliation; don't silently broaden deletion.
  let removed = 0;
  if (!(await exists(target))) return removed;
  const stat = await fs.stat(target);
  if (stat.isDirectory()) {
    await fs.rm(target, { recursive: true });   // caller-owned prefix
    return 1;
  }
  await fs.unlink(target);
  return 1;
}
