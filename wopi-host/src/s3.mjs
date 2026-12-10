// S3-compatible object storage: AWS S3, Cloudflare R2, MinIO, Tencent COS,
// Azure Blob (S3 API where available), etc.
//
// Immutable version keys `tenants/<tenant>/files/<fileId>/<version>`.
// GridFS remains tested MVP; S3 adapter is implemented + unit-tested with an
// injected client, not yet tested against your COS bucket. 

let sdk = null;

async function loadSdk() {
  if (sdk) return sdk;
  try { sdk = await import('@aws-sdk/client-s3'); }
  catch { throw new Error('S3 storage requires `npm i @aws-sdk/client-s3`.'); }
  return sdk;
}

async function readBody(body) {
  if (!body) return Buffer.alloc(0);
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body.transformToByteArray === 'function') return Buffer.from(await body.transformToByteArray());
  if (typeof body.arrayBuffer === 'function') return Buffer.from(await body.arrayBuffer());
  // Node readable stream fallback
  const chunks = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export class S3Storage {
  constructor({
    bucket,
    region = 'auto',
    endpoint,
    accessKeyId,
    secretAccessKey,
    sessionToken,
    forcePathStyle = false,
    keyPrefix = '',
    client,                 // injected for tests / custom client
    commands,               // injected SDK command classes for tests
  } = {}) {
    if (!bucket) throw new Error('S3 bucket required');
    this.bucket = bucket;
    this.keyPrefix = keyPrefix ? keyPrefix.replace(/^\/+|\/+$/g, '') + '/' : '';
    this._client = client || null;
    this._commands = commands || null;
    this._clientOpts = {
      region,
      endpoint,
      forcePathStyle,
      credentials: accessKeyId && secretAccessKey ? {
        accessKeyId, secretAccessKey, sessionToken,
      } : undefined,
    };
  }

  objectKey(key) {
    const safe = String(key);
    if (safe.includes('..') || safe.startsWith('/') || safe.includes('\\')) throw new Error('unsafe object key');
    return this.keyPrefix + safe;
  }

  async clientAndCommands() {
    if (this._client && this._commands) return { client: this._client, C: this._commands };
    const C = await loadSdk();
    this._commands = {
      GetObjectCommand: C.GetObjectCommand,
      PutObjectCommand: C.PutObjectCommand,
      ListObjectsV2Command: C.ListObjectsV2Command,
      DeleteObjectsCommand: C.DeleteObjectsCommand,
    };
    if (!this._client) {
      this._client = new C.S3Client(this._clientOpts);
    }
    return { client: this._client, C: this._commands };
  }

  async read(key) {
    const { client, C } = await this.clientAndCommands();
    const res = await client.send(new C.GetObjectCommand({ Bucket: this.bucket, Key: this.objectKey(key) }));
    return readBody(res.Body);
  }

  async write(key, bytes, contentType = 'application/octet-stream') {
    const { client, C } = await this.clientAndCommands();
    const buffer = Buffer.from(bytes);
    await client.send(new C.PutObjectCommand({
      Bucket: this.bucket,
      Key: this.objectKey(key),
      Body: buffer,
      ContentType: contentType,
      ContentLength: buffer.length,
    }));
    return { key, size: buffer.length };
  }

  async readVersion(tenantId, fileId, version) {
    if (version === 0) {
      try { return await this.read(versionKey(tenantId, fileId, version)); } catch { return Buffer.alloc(0); }
    }
    return this.read(versionKey(tenantId, fileId, version));
  }

  async writeVersion(tenantId, fileId, version, bytes) {
    return this.write(versionKey(tenantId, fileId, version), bytes);
  }

  async deletePrefix(prefix) {
    const { client, C } = await this.clientAndCommands();
    let removed = 0;
    let ContinuationToken;
    const fullPrefix = this.objectKey(prefix);
    do {
      const listed = await client.send(new C.ListObjectsV2Command({
        Bucket: this.bucket, Prefix: fullPrefix, ContinuationToken,
      }));
      const objects = (listed.Contents || []).map((o) => ({ Key: o.Key })).filter((o) => o.Key);
      if (objects.length) {
        await client.send(new C.DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: objects } }));
        removed += objects.length;
      }
      ContinuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
    } while (ContinuationToken);
    return removed;
  }
}

function versionKey(tenantId, fileId, version) { return `tenants/${tenantId}/files/${fileId}/${version}`; }

/** Tencent COS convenience; uses S3-compatible API + permanent/temp keys. */
export function tencentCosStorage({ region, bucket, accessKeyId, secretAccessKey, sessionToken, keyPrefix }) {
  return new S3Storage({
    region,
    bucket,
    accessKeyId, secretAccessKey, sessionToken,
    endpoint: `https://cos.${region}.myqcloud.com`,
    forcePathStyle: false,
    keyPrefix,
  });
}
