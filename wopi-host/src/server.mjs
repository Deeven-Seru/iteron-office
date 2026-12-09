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
import { issueFileToken } from './tokens.mjs';
import { proofKeysFromDiscoveryXml } from './proof.mjs';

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
const repo = new MemoryRepository();
const storage = new MemoryStorage();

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
});
