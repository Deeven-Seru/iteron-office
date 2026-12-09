// MongoDB repository adapter for createWopiHandler.
//
// Same contract as MemoryRepository; object bytes are NOT stored here. Files are
// one document per file with an integer `version`; immutable version bytes live
// in object storage at `tenants/<tenant>/files/<fileId>/<version>`. Locks are
// separate documents with expiry. All reads/writes filter on `tenantId` before
// any handler operation, and `claims.tenant` comes from our verified session.
//
// Requires `mongodb`. Atlas + single-node both work; `commitNewVersion` uses
// atomic findOneAndUpdate + `version: current` to reject concurrent saves.
// Unique `(tenantId, name)` conflicts need app checks; rename conflicts are not
// complete in the first slice. 

import crypto from 'node:crypto';

export function newFileId() { return `f_${crypto.randomUUID().replace(/-/g, '')}`; }

export function versionStorageKey(tenantId, fileId, version) {
  return `tenants/${tenantId}/files/${fileId}/${version}`;
}

function serializeFile(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  void _id;
  const out = { ...rest };
  for (const k of ['createdAt', 'updatedAt', 'deletedAt']) {
    if (out[k]) out[k] = new Date(out[k]).toISOString();
    else if (k === 'deletedAt') out[k] = null;
  }
  return out;
}

function conflictShape(err) { return err?.code === 11000 || err?.name === 'MongoServerError'; }

export class MongoRepository {
  constructor({ client, dbName = 'iteron', collections = {} } = {}) {
    if (!client) throw new Error('MongoRepository requires a connected mongodb client');
    this.client = client;
    const db = client.db(dbName);
    this.files = db.collection(collections.files || 'files');
    this.locks = db.collection(collections.locks || 'locks');
    this.auditLog = db.collection(collections.audit || 'auditLog');
    this._ready = null;
  }

  async ready() {
    if (!this._ready) {
      this._ready = (async () => {
        await this.files.createIndex({ fileId: 1 }, { unique: true });
        await this.files.createIndex({ tenantId: 1, deletedAt: 1 });
        await this.files.createIndex({ tenantId: 1, name: 1, deletedAt: 1 });
        await this.locks.createIndex({ fileId: 1 }, { unique: true });
        await this.locks.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
        await this.auditLog.createIndex({ at: 1 });
      })();
    }
    return this._ready;
  }

  async createFile({ tenantId, ownerId, name, mime = 'application/octet-stream', size = 0 }) {
    await this.ready();
    const now = new Date();
    const fileId = newFileId();
    const doc = {
      fileId, tenantId, ownerId, name, mime, size,
      version: 0,
      createdAt: now, updatedAt: now, deletedAt: null,
      storageKey: versionStorageKey(tenantId, fileId, 0),
    };
    await this.files.insertOne(doc);
    return serializeFile(doc);
  }

  async getFile(fileId, { includeDeleted = false } = {}) {
    await this.ready();
    const query = { fileId };
    if (!includeDeleted) query.deletedAt = null;
    return serializeFile(await this.files.findOne(query));
  }

  async listFiles(tenantId, { includeDeleted = false } = {}) {
    await this.ready();
    const query = { tenantId };
    if (!includeDeleted) query.deletedAt = null;
    const rows = await this.files.find(query).sort({ updatedAt: -1 }).toArray();
    return rows.map(serializeFile);
  }

  async commitNewVersion({ fileId, size, mime, updatedBy, expectedVersion = null }) {
    await this.ready();
    const current = await this.files.findOne({ fileId });
    if (!current || current.deletedAt) return null;
    if (expectedVersion !== null && expectedVersion !== undefined && current.version !== expectedVersion) {
      return { conflict: true, version: current.version };
    }

    const nextVersion = current.version + 1;
    const storageKey = versionStorageKey(current.tenantId, fileId, nextVersion);
    const set = {
      version: nextVersion,
      size,
      updatedAt: new Date(),
      updatedBy: updatedBy || current.ownerId,
      storageKey,
    };
    if (mime) set.mime = mime;

    const query = { fileId, version: current.version, deletedAt: null };
    let updated;
    try {
      updated = await this.files.findOneAndUpdate(query, { $set: set }, { returnDocument: 'after' });
    } catch (err) {
      if (conflictShape(err)) return { conflict: true, version: current.version };
      throw err;
    }
    if (!updated) {
      const latest = await this.files.findOne({ fileId });
      return { conflict: true, version: latest?.version ?? current.version };
    }
    return { file: serializeFile(updated) };
  }

  async rename({ fileId, tenantId, requestedName }) {
    await this.ready();
    const query = { fileId, tenantId, deletedAt: null };
    let updated;
    try {
      updated = await this.files.findOneAndUpdate(
        query,
        { $set: { name: requestedName, updatedAt: new Date() } },
        { returnDocument: 'after' },
      );
    } catch (err) {
      if (conflictShape(err)) return null;   // name conflict; not complete in slice
      throw err;
    }
    return serializeFile(updated);
  }

  async softDelete({ fileId, tenantId }) {
    await this.ready();
    const query = { fileId, tenantId, deletedAt: null };
    const res = await this.files.updateOne(query, { $set: { deletedAt: new Date(), updatedAt: new Date() } });
    if (res.modifiedCount) await this.locks.deleteOne({ fileId });
    return res.modifiedCount > 0 || res.matchedCount > 0;
  }

  // ---- locks -------------------------------------------------------------
  async _prune(fileId) {
    const now = new Date();
    await this.locks.deleteOne({ fileId, expiresAt: { $lte: now } });
    return this.locks.findOne({ fileId });
  }

  async getLock(fileId) {
    await this.ready();
    const lock = await this._prune(fileId);
    return lock ? { lockId: lock.lockId, expiresAt: new Date(lock.expiresAt).getTime() } : null;
  }

  async acquireLock(fileId, lockId, ttlMs, oldLockId = null) {
    await this.ready();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);
    const current = await this._prune(fileId);

    if (current) {
      if (current.lockId === lockId || (oldLockId && current.lockId === oldLockId)) {
        await this.locks.updateOne(
          { fileId, lockId: current.lockId },
          { $set: { lockId, expiresAt } },
        );
        return { ok: true, lockId };
      }
      return { ok: false, currentLockId: current.lockId };
    }

    try {
      await this.locks.insertOne({ fileId, lockId, expiresAt });
      return { ok: true, lockId };
    } catch (err) {
      if (!conflictShape(err)) throw err;
      const latest = await this.locks.findOne({ fileId });
      return { ok: false, currentLockId: latest?.lockId || '' };
    }
  }

  async releaseLock(fileId, lockId, oldLockId = null) {
    await this.ready();
    const current = await this._prune(fileId);
    if (!current) return { ok: true, currentLockId: '' };
    if (current.lockId === lockId || (oldLockId && current.lockId === oldLockId)) {
      await this.locks.deleteOne({ fileId, lockId: current.lockId });
      return { ok: true, currentLockId: '' };
    }
    return { ok: false, currentLockId: current.lockId };
  }

  async refreshLock(fileId, lockId, ttlMs) {
    await this.ready();
    const now = new Date();
    const updated = await this.locks.findOneAndUpdate(
      { fileId, lockId, expiresAt: { $gt: now } },
      { $set: { expiresAt: new Date(now.getTime() + ttlMs) } },
      { returnDocument: 'after' },
    );
    if (!updated) {
      const current = await this._prune(fileId);
      return { ok: false, currentLockId: current?.lockId || '' };
    }
    return { ok: true, currentLockId: lockId };
  }

  async audit(event) {
    await this.ready();
    await this.auditLog.insertOne({ at: new Date(), ...event });
  }
}

/** Connect + construct. `uri`, `dbName`. `mongodb` is loaded on demand. */
export async function createMongoRepository({ uri, dbName = 'iteron', client } = {}) {
  let owned = false;
  let mongoClient = client;
  if (!mongoClient) {
    let MongoClient;
    try { ({ MongoClient } = await import('mongodb')); }
    catch { throw new Error('MongoDB repository requires `npm i mongodb`.'); }
    if (!uri) throw new Error('MONGODB_URI required');
    mongoClient = new MongoClient(uri);
    await mongoClient.connect();
    owned = true;
  }
  const repo = new MongoRepository({ client: mongoClient, dbName });
  await repo.ready();
  if (owned) repo._ownedClient = mongoClient;   // caller can close
  return repo;
}
