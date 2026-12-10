// Runnable standalone WOPI host server (Node 20+, no dependencies).
//
//   WOPI_TOKEN_SECRET=$(openssl rand -hex 32) \
//   APP_URL=https://app.iteron.deeven.me \
//   EDITOR_URL=https://edit.iteron.deeven.me \
//   WOPI_PROOF_KEYS_JSON=...            # or WOPI_DISCOVERY_URL=https://edit... \
//   node src/server.mjs
//
// Production note: swap MemoryRepository/MemoryStorage for Postgres + S3/Blob.

import http from 'node:http';
import { randomBytes } from 'node:crypto';

import { createWopiHandler, HttpError } from './wopi.mjs';
import { MemoryRepository, MemoryStorage } from './memory.mjs';
import { MongoRepository } from './mongo.mjs';
import { GridFsStorage } from './gridfs.mjs';
import { LocalFileStorage } from './local-storage.mjs';
import { S3Storage, tencentCosStorage } from './s3.mjs';
import { checkMongoFileAccess } from './sharing.mjs';
import { issueFileToken } from './tokens.mjs';
import { proofKeysFromDiscoveryXml } from './proof.mjs';
import { DEFAULT_WOPI_PERMS, issueWopiTokenFromClerk } from './clerk-auth.mjs';

const PORT = Number(process.env.PORT || 3000);
const APP_URL = process.env.APP_URL || `http://localhost:${PORT}`;
const EDITOR_URL = process.env.EDITOR_URL || 'https://edit.iteron.deeven.me';
const TOKEN_SECRET = process.env.WOPI_TOKEN_SECRET || randomBytes(32).toString('hex');
const MAX_FILE_SIZE = Number(process.env.MAX_FILE_SIZE_MB || 100) * 1024 * 1024;
const REQUIRE_PROOF = process.env.WOPI_REQUIRE_PROOF
  ? process.env.WOPI_REQUIRE_PROOF === 'true'
  : process.env.NODE_ENV === 'production';

if (!process.env.WOPI_TOKEN_SECRET) {
  console.warn('WOPI_TOKEN_SECRET not set; generated an ephemeral secret (tokens die on restart).');
}

// ---- proof keys ------------------------------------------------------------
let cachedProofKeys = null;

async function loadProofKeys() {
  if (cachedProofKeys) return cachedProofKeys;
  cachedProofKeys = await fetchProofKeys();
  return cachedProofKeys;
}

async function reloadProofKeys() {
  cachedProofKeys = await fetchProofKeys();
  return cachedProofKeys;
}

async function fetchProofKeys() {
  // 1. Explicit keys: discovery `modulus/exponent/oldmodulus/oldexponent`.
  if (process.env.WOPI_PROOF_KEYS_JSON) {
    return JSON.parse(process.env.WOPI_PROOF_KEYS_JSON);
  }
  // 2. Fetch coolwsd discovery.
  if (process.env.WOPI_DISCOVERY_URL || EDITOR_URL) {
    const discoveryUrl = process.env.WOPI_DISCOVERY_URL
      || `${EDITOR_URL.replace(/\/+$/, '')}/hosting/discovery`;
    const res = await fetch(discoveryUrl, { headers: { accept: 'text/xml' } });
    if (!res.ok) throw new Error(`discovery fetch failed: ${res.status}`);
    const xml = await res.text();
    const keys = proofKeysFromDiscoveryXml(xml);
    if (!keys?.modulus || !keys?.exponent) throw new Error('no proof-key in discovery');
    return keys;
  }
  return null;
}

// ---- repo + storage --------------------------------------------------------
let repo = new MemoryRepository();
let storage = new MemoryStorage();
let persistence = 'memory';
let mongoClient = null;

const MONGODB_URI = process.env.MONGODB_URI || '';
const MONGODB_DB = process.env.MONGODB_DB || 'iteron';
const STORAGE_DRIVER = process.env.STORAGE_DRIVER || (MONGODB_URI ? 'gridfs' : 'memory');

if (MONGODB_URI) {
  let MongoClient;
  try { ({ MongoClient } = await import('mongodb')); }
  catch { throw new Error('MONGODB_URI requires `npm i mongodb`.'); }
  mongoClient = new MongoClient(MONGODB_URI);
  await mongoClient.connect();
  repo = new MongoRepository({ client: mongoClient, dbName: MONGODB_DB });
  await repo.ready();
  const mongoDb = mongoClient.db(MONGODB_DB);
  repo.canUserAccess = (ctx) => checkMongoFileAccess(mongoDb, ctx);
  persistence = 'mongodb';
}

if (STORAGE_DRIVER === 'gridfs') {
  if (!mongoClient) throw new Error('STORAGE_DRIVER=gridfs requires MONGODB_URI');
  storage = new GridFsStorage({
    client: mongoClient, dbName: MONGODB_DB, bucketName: process.env.GRIDFS_BUCKET || 'documents',
  });
  persistence = 'mongodb+gridfs';
} else if (STORAGE_DRIVER === 'local') {
  storage = new LocalFileStorage(process.env.LOCAL_STORAGE_ROOT || '/var/lib/iteron-office/documents');
  persistence = mongoClient ? 'mongodb+local' : 'memory-repo+local';
} else if (STORAGE_DRIVER === 's3' || STORAGE_DRIVER === 'cos') {
  const isCos = STORAGE_DRIVER === 'cos' || process.env.OBJECT_STORAGE_PROVIDER === 'tencent-cos';
  const region = process.env.S3_REGION || process.env.COS_REGION || (isCos ? 'ap-guangzhou' : 'auto');
  const bucket = process.env.S3_BUCKET || process.env.COS_BUCKET;
  if (!bucket) throw new Error('S3_BUCKET / COS_BUCKET required');
  const accessKeyId = process.env.S3_ACCESS_KEY_ID || process.env.COS_SECRET_ID || process.env.TENCENT_SECRET_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY || process.env.COS_SECRET_KEY || process.env.TENCENT_SECRET_KEY;
  const sessionToken = process.env.S3_SESSION_TOKEN || process.env.COS_SESSION_TOKEN;
  const keyPrefix = process.env.S3_KEY_PREFIX || process.env.COS_KEY_PREFIX || '';
  if (isCos) {
    storage = tencentCosStorage({ region, bucket, accessKeyId, secretAccessKey, sessionToken, keyPrefix });
  } else {
    storage = new S3Storage({
      region,
      bucket,
      endpoint: process.env.S3_ENDPOINT || process.env.COS_ENDPOINT,
      accessKeyId, secretAccessKey, sessionToken, keyPrefix,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    });
  }
  persistence = `${mongoClient ? 'mongodb' : 'memory-repo'}+${isCos ? 'tencent-cos' : 's3'}`;
} else if (STORAGE_DRIVER !== 'memory') {
  throw new Error(`Unknown STORAGE_DRIVER: ${STORAGE_DRIVER} (memory|gridfs|local|s3|cos)`);
}

const handler = createWopiHandler({
  repo,
  storage,
  tokenSecret: TOKEN_SECRET,
  issuer: APP_URL,
  audience: EDITOR_URL,
  proofKeys: loadProofKeys,          // resolves current + old keys
  reloadProofKeys,                   // retry once on bad signature (rotation)
  requireProof: REQUIRE_PROOF,
  postMessageOrigin: APP_URL,
  maxFileSize: MAX_FILE_SIZE,
  trustProxy: true,                  // Cloudflare / Caddy in front
});

// ---- optional dev seed + token endpoint (off in production) -----------------
const DEV_SEED = process.env.DEV_SEED === '1';

// ---- optional Clerk session auth --------------------------------------------
const CLERK_AUTH = process.env.AUTH_PROVIDER === 'clerk';
const CLERK_SECRET_KEY = process.env.CLERK_SECRET_KEY || '';
const CLERK_JWT_KEY = process.env.CLERK_JWT_KEY || '';
const CLERK_AUTHORIZED_PARTIES = (process.env.CLERK_AUTHORIZED_PARTIES || APP_URL)
  .split(',').map((s) => s.trim()).filter(Boolean);
const CLERK_ISSUER = process.env.CLERK_ISSUER || '';
const CLERK_AUDIENCE = process.env.CLERK_AUDIENCE || '';
const CLERK_API_URL = process.env.CLERK_API_URL || '';

if (CLERK_AUTH && !CLERK_SECRET_KEY && !CLERK_JWT_KEY) {
  console.warn('AUTH_PROVIDER=clerk but no CLERK_SECRET_KEY / CLERK_JWT_KEY set.');
}

async function readBody(req, maxBytes) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > maxBytes) throw new HttpError(413, 'file too large');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'file too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function send(res, result) {
  const headers = { ...(result.headers || {}) };
  headers['Content-Length'] = String(Buffer.byteLength(result.body || Buffer.alloc(0)));
  res.writeHead(result.status, headers);
  res.end(result.body || undefined);
}

function sendError(res, status, message, headers = {}) {
  const body = Buffer.from(JSON.stringify({ error: message }));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    ...headers,
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', APP_URL);
    req.originalUrl = req.url;
    req.protocol = (req.headers['x-forwarded-proto'] || 'http').toString().split(',')[0];

    // Verified Clerk session -> short-lived, file-scoped WOPI token.
    if (CLERK_AUTH && req.method === 'POST' && url.pathname === '/auth/wopi-token') {
      const authz = (req.headers.authorization || '').toString();
      const token = authz.replace(/^Bearer\s+/i, '');
      if (!token) { sendError(res, 401, 'missing Clerk session token'); return; }

      const rawBody = await readBody(req, 64 * 1024);
      let input = {};
      try { input = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {}; }
      catch { sendError(res, 400, 'malformed JSON body'); return; }

      const fileId = typeof input.fileId === 'string' ? input.fileId : '';
      if (!fileId) { sendError(res, 400, 'fileId required'); return; }

      const allowed = new Set(DEFAULT_WOPI_PERMS);
      const permissions = Array.isArray(input.permissions)
        ? input.permissions.filter((p) => allowed.has(p))
        : DEFAULT_WOPI_PERMS;

      const result = await issueWopiTokenFromClerk(token, {
        secretKey: CLERK_SECRET_KEY,
        jwtKey: CLERK_JWT_KEY,
        authorizedParties: CLERK_AUTHORIZED_PARTIES,
        issuer: CLERK_ISSUER || undefined,
        audience: CLERK_AUDIENCE || undefined,
        apiUrl: CLERK_API_URL || undefined,
        fetchUserProfile: Boolean(CLERK_SECRET_KEY),
        tokenSecret: TOKEN_SECRET,
        wopiIssuer: APP_URL,
        wopiAudience: EDITOR_URL,
        fileId,
        permissions,
        ttlSeconds: Number(process.env.WOPI_TOKEN_TTL_SECONDS || 15 * 60),
      });

      const file = await repo.getFile(fileId);
      if (!file) { sendError(res, 404, 'file not found'); return; }
      const accessClaims = { sub: result.identity.userId, tenant: result.identity.tenantId };
      if (repo.canUserAccess) {
        const ok = await repo.canUserAccess({ fileId, claims: accessClaims, file, requiredPerm: 'read' });
        if (!ok) { sendError(res, 403, 'no access'); return; }
      } else if (file.tenantId !== result.identity.tenantId) {
        sendError(res, 403, 'no access'); return;
      }
      // Permissions inside `result.token` are clamped by our app. The WOPI
      // layer independently rechecks current sharing grants + per-tenant policy
      // on every subsequent CheckFileInfo / GetFile / PutFile / lock / rename /
      // delete / PutRelative request.

      const wopiSrc = `${APP_URL}/wopi/files/${encodeURIComponent(fileId)}`;
      const editorUrl = `${EDITOR_URL}/browser/dist/cool.html`
        + `?WOPISrc=${encodeURIComponent(wopiSrc)}`
        + `&access_token=${encodeURIComponent(result.token)}&lang=en&permission=${
          permissions.includes('write') ? 'edit' : 'readonly'}`;

      send(res, {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        body: Buffer.from(JSON.stringify({
          access_token: result.token,
          access_token_ttl: result.claims.exp * 1000,
          editorUrl,
          wopiSrc,
          identity: {
            userId: result.identity.userId,
            tenantId: result.identity.tenantId,
            name: result.identity.name,
            orgId: result.identity.orgId,
          },
        })),
      });
      return;
    }

    // Guarded development helper: mint a token for a seeded file.
    if (DEV_SEED && req.method === 'GET' && url.pathname === '/__dev/token') {
      const seeded = await repo.listFiles('t_dev');
      let file = seeded[0];
      if (!file) {
        file = await repo.createFile({ tenantId: 't_dev', ownerId: 'u_dev', name: 'Test.xlsx' });
      }
      const { token, claims } = issueFileToken({
        secret: TOKEN_SECRET, issuer: APP_URL, audience: EDITOR_URL,
        userId: 'u_dev', tenantId: 't_dev', fileId: file.fileId,
        permissions: ['read', 'write', 'rename', 'delete', 'write_relative'],
        friendlyName: 'Dev User', ttlSeconds: 3600,
      });
      const wopiSrc = `${APP_URL}/wopi/files/${file.fileId}`;
      const editorUrl = `${EDITOR_URL}/browser/dist/cool.html`
        + `?WOPISrc=${encodeURIComponent(wopiSrc)}`
        + `&access_token=${encodeURIComponent(token)}&lang=en&permission=edit`;
      send(res, {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: Buffer.from(JSON.stringify({ editorUrl, wopiSrc, claims }, null, 2)),
      });
      return;
    }

    const body = req.method === 'GET' || req.method === 'HEAD'
      ? Buffer.alloc(0)
      : await readBody(req, MAX_FILE_SIZE + 1024);

    const result = await handler.handle(req, body);
    send(res, result);
  } catch (err) {
    if (err instanceof HttpError) {
      sendError(res, err.status, err.message, err.headers || {});
      return;
    }
    console.error(err);
    sendError(res, 500, 'internal error');
  }
});

server.listen(PORT, () => {
  console.log(`wopi-host listening on :${PORT}`);
  console.log(`  APP_URL=${APP_URL}`);
  console.log(`  EDITOR_URL=${EDITOR_URL}`);
  console.log(`  requireProof=${REQUIRE_PROOF}`);
  console.log(`  maxFileSize=${MAX_FILE_SIZE}`);
  console.log(`  persistence=${persistence}`);
});

async function shutdown(signal) {
  console.log(`${signal}; shutting down`);
  server.close();
  if (mongoClient) await mongoClient.close().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', () => { shutdown('SIGTERM'); });
process.on('SIGINT', () => { shutdown('SIGINT'); });
