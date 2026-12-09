// In-memory repository + object storage. Used by tests and a runnable local
// demo. Production on Azure maps the same interface onto PostgreSQL/Mongo +
// Blob/R2/S3. Immutable versions: a PutFile writes a NEW version; never
// mutate an old version's bytes.

import crypto from 'node:crypto';

export function newFileId() {
  return `f_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function versionStorageKey(tenantId, fileId, version) {
  return `tenants/${tenantId}/files/${fileId}/${version}`;
}

export class MemoryRepository {
  constructor() {
    /** @type {Map<string, object>} */
    this.files = new Map();
    /** @type {Map<string, object>} */
    this.locks = new Map();   // fileId -> {lockId, expiresAt}
    this.auditLog = [];
  }

  async createFile({ tenantId, ownerId, name, mime = 'application/octet-stream', size = 0 }) {
    const now = new Date();
    const fileId = newFileId();
    const record = {
      fileId,
      tenantId,
      ownerId,
      name,
      mime,
      size,
      version: 0,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      deletedAt: null,
      storageKey: versionStorageKey(tenantId, fileId, 0),
    };
    this.files.set(fileId, record);
    return { ...record };
  }

  async getFile(fileId, { includeDeleted = false } = {}) {
    const file = this.files.get(fileId);
    if (!file) return null;
    if (file.deletedAt && !includeDeleted) return null;
    return { ...file };
  }

  async listFiles(tenantId) {
    return [...this.files.values()].filter((f) => f.tenantId === tenantId && !f.deletedAt);
  }

  /** Atomically create version+1 with new size; assumes lock + version checks done. */
  async commitNewVersion({ fileId, size, mime, updatedBy, expectedVersion = null }) {
    const file = this.files.get(fileId);
    if (!file || file.deletedAt) return null;
    if (expectedVersion !== null && expectedVersion !== undefined && file.version !== expectedVersion) {
      return { conflict: true, version: file.version };
    }
    const nextVersion = file.version + 1;
    const updated = {
      ...file,
      version: nextVersion,
      size,
      mime: mime || file.mime,
      updatedAt: new Date().toISOString(),
      updatedBy: updatedBy || file.ownerId,
      storageKey: versionStorageKey(file.tenantId, fileId, nextVersion),
    };
    this.files.set(fileId, updated);
    return { file: { ...updated } };
  }

  async rename({ fileId, tenantId, requestedName }) {
    const file = this.files.get(fileId);
    if (!file || file.deletedAt || file.tenantId !== tenantId) return null;
    const updated = { ...file, name: requestedName, updatedAt: new Date().toISOString() };
    this.files.set(fileId, updated);
    return { ...updated };
  }

  async softDelete({ fileId, tenantId }) {
    const file = this.files.get(fileId);
    if (!file || file.tenantId !== tenantId) return null;
    this.files.set(fileId, { ...file, deletedAt: new Date().toISOString() });
    return true;
  }

  // ---- locks -------------------------------------------------------------
  _pruneLock(fileId) {
    const lock = this.locks.get(fileId);
    if (lock && lock.expiresAt <= Date.now()) this.locks.delete(fileId);
    return this.locks.get(fileId) || null;
  }

  async getLock(fileId) {
    const lock = this._pruneLock(fileId);
    return lock ? { lockId: lock.lockId, expiresAt: lock.expiresAt } : null;
  }

  async acquireLock(fileId, lockId, ttlMs, oldLockId = null) {
    const current = this._pruneLock(fileId);
    if (current) {
      if (current.lockId === lockId || (oldLockId && current.lockId === oldLockId)) {
        current.lockId = lockId;
        current.expiresAt = Date.now() + ttlMs;
        return { ok: true, lockId };
      }
      return { ok: false, currentLockId: current.lockId };
    }
    this.locks.set(fileId, { lockId, expiresAt: Date.now() + ttlMs });
    return { ok: true, lockId };
  }

  async releaseLock(fileId, lockId, oldLockId = null) {
    const current = this._pruneLock(fileId);
    if (!current) return { ok: true, currentLockId: '' };
    if (current.lockId === lockId || (oldLockId && current.lockId === oldLockId)) {
      this.locks.delete(fileId);
      return { ok: true, currentLockId: '' };
    }
    return { ok: false, currentLockId: current.lockId };
  }

  async refreshLock(fileId, lockId, ttlMs) {
    const current = this._pruneLock(fileId);
    if (!current) return { ok: false, currentLockId: '' };
    if (current.lockId !== lockId) return { ok: false, currentLockId: current.lockId };
    current.expiresAt = Date.now() + ttlMs;
    return { ok: true, currentLockId: current.lockId };
  }

  async audit(event) {
    this.auditLog.push({ at: new Date().toISOString(), ...event });
  }
}

export class MemoryStorage {
  constructor() {
    /** @type {Map<string, Buffer>} */
    this.objects = new Map();
  }

  async read(key) {
    const buf = this.objects.get(key);
    if (buf === undefined) throw new Error(`storage miss: ${key}`);
    return Buffer.from(buf);
  }

  async readVersion(tenantId, fileId, version) {
    // version 0 (creation) has no bytes until first save; treat as empty.
    const key = versionStorageKey(tenantId, fileId, version);
    if (!this.objects.has(key)) {
      if (version === 0) return Buffer.alloc(0);
      throw new Error(`storage miss: ${key}`);
    }
    return Buffer.from(this.objects.get(key));
  }

  async write(key, bytes) {
    this.objects.set(key, Buffer.from(bytes));
    return { key, size: bytes.length };
  }

  async writeVersion(tenantId, fileId, version, bytes) {
    const key = versionStorageKey(tenantId, fileId, version);
    return this.write(key, bytes);
  }

  async deletePrefix(prefix) {
    let removed = 0;
    for (const key of [...this.objects.keys()]) {
      if (key.startsWith(prefix)) { this.objects.delete(key); removed++; }
    }
    return removed;
  }
}
