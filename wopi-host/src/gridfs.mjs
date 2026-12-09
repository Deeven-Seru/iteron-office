// GridFS object storage on the same MongoDB instance.
//
// Fully working object storage for a single-node / small MVP; use S3-compatible
// storage (R2/S3/MinIO) or Azure Blob at scale. Object keys are stable immutable
// version names like `tenants/<tenant>/files/<fileId>/<version>`. GridFS permits
// duplicate `filename`s, so callers must not write the same version key twice;
// PutFile relies on repo version reservation. Reconciliation can remove orphan
// uploads by id.

function versionKey(tenantId, fileId, version) { return `tenants/${tenantId}/files/${fileId}/${version}`; }

async function readStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function upload(bucket, key, bytes, metadata = {}) {
  return new Promise((resolve, reject) => {
    const stream = bucket.openUploadStream(key, { metadata });
    stream.on('error', reject);
    stream.on('finish', resolve);
    stream.end(Buffer.from(bytes));
  });
}

async function downloadByName(bucket, key) {
  try {
    return await readStream(bucket.openDownloadStreamByName(key));
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.name === 'FileNotFoundError' || /FileNotFound/i.test(err?.message || '')) {
      throw new Error(`storage miss: ${key}`);
    }
    throw err;
  }
}

export class GridFsStorage {
  constructor({ client, dbName = 'iteron', bucketName = 'documents', db } = {}) {
    const mongoDb = db || client?.db(dbName);
    if (!mongoDb) throw new Error('GridFsStorage requires a connected mongodb client or db');
    this.db = mongoDb;
    this.bucketName = bucketName;
    this._bucket = null;
  }

  async bucket() {
    if (!this._bucket) {
      let GridFSBucket;
      try { ({ GridFSBucket } = await import('mongodb')); }
      catch { throw new Error('GridFS storage requires `npm i mongodb`.'); }
      this._bucket = new GridFSBucket(this.db, { bucketName: this.bucketName });
      // Create indexes (also created lazily by uploads, but explicit is clearer).
      await this.db.collection(`${this.bucketName}.files`).createIndex({ filename: 1 });
      await this.db.collection(`${this.bucketName}.files`).createIndex({ uploadDate: 1 });
      await this.db.collection(`${this.bucketName}.chunks`).createIndex({ files_id: 1, n: 1 }, { unique: true });
    }
    return this._bucket;
  }

  async read(key) { return downloadByName(await this.bucket(), key); }

  async write(key, bytes) {
    const bucket = await this.bucket();
    const buffer = Buffer.from(bytes);
    await upload(bucket, key, buffer);
    return { key, size: buffer.length };
  }

  async readVersion(tenantId, fileId, version) {
    if (version === 0) {
      const key = versionKey(tenantId, fileId, version);
      try { return await this.read(key); } catch { return Buffer.alloc(0); }
    }
    return this.read(versionKey(tenantId, fileId, version));
  }

  async writeVersion(tenantId, fileId, version, bytes) {
    return this.write(versionKey(tenantId, fileId, version), bytes);
  }

  /** Delete GridFS files (and their chunks) whose filename starts with prefix. */
  async deletePrefix(prefix) {
    const bucket = await this.bucket();
    const safePrefix = String(prefix).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cursor = bucket.find({ filename: { $regex: `^${safePrefix}` } });
    let removed = 0;
    for await (const file of cursor) {
      await bucket.delete(file._id);
      removed++;
    }
    return removed;
  }
}

export async function createGridFsStorage(opts) { return new GridFsStorage(opts); }
