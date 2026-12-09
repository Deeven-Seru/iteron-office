// WOPI host contract tests — full request lifecycle with real RSA proof keys
// and HS256 file tokens. No server, no VM. 

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { createWopiHandler } from '../src/wopi.mjs';
import { MemoryRepository, MemoryStorage } from '../src/memory.mjs';
import { issueFileToken } from '../src/tokens.mjs';
import { dotNetTicks, signProof } from '../src/proof.mjs';

const HOST = 'app.iteron.deeven.me';
const ORIGIN = `https://${HOST}`;
const SECRET = 'test-secret-do-not-use';
const ISSUER = ORIGIN;
const AUDIENCE = 'https://edit.iteron.deeven.me';

// RSA keypair + discovery-format keys.
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = publicKey.export({ format: 'jwk' });
const proofKeys = {
  modulus: Buffer.from(jwk.n, 'base64url').toString('base64'),
  exponent: Buffer.from(jwk.e, 'base64url').toString('base64'),
  oldmodulus: Buffer.from(jwk.n, 'base64url').toString('base64'),
  oldexponent: Buffer.from(jwk.e, 'base64url').toString('base64'),
};

function setup({ perms = ['read', 'write', 'rename', 'delete', 'write_relative'] } = {}) {
  const repo = new MemoryRepository();
  const storage = new MemoryStorage();
  const handler = createWopiHandler({
    repo, storage,
    tokenSecret: SECRET, issuer: ISSUER, audience: AUDIENCE,
    proofKeys, requireProof: true,
    postMessageOrigin: ORIGIN,
    maxFileSize: 1024 * 1024,
  });
  return { repo, storage, handler, perms };
}

async function makeFile(repo, name = 'Q4 plan.xlsx') {
  return repo.createFile({ tenantId: 't_abc', ownerId: 'user_owner', name, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

function tokenFor(file, perms, extra = {}) {
  return issueFileToken({
    secret: SECRET, issuer: ISSUER, audience: AUDIENCE,
    userId: 'user_123', tenantId: file.tenantId, fileId: file.fileId,
    permissions: perms, friendlyName: 'Ada Lovelace', ttlSeconds: 300, ...extra,
  }).token;
}

/** Build a signed WOPI request. */
function wopiReq(method, path, {
  accessToken, body = Buffer.alloc(0), headers = {}, query = '', override, lock, oldLock,
  proofPrivateKey = privateKey, timestampOffsetTicks = 0n, breakProof = false,
} = {}) {
  const sep = query ? `&${query}` : '';
  const rawUrl = `${ORIGIN}${path}?access_token=${encodeURIComponent(accessToken)}${sep}`;
  const ticks = dotNetTicks() + timestampOffsetTicks;
  let proof = signProof(proofPrivateKey, accessToken, rawUrl, ticks);
  if (breakProof) proof = Buffer.from('forged').toString('base64').replace(/=+$/, '').padEnd(8, 'A');
  const h = {
    host: HOST,
    'x-forwarded-proto': 'https',
    'x-wopi-timestamp': ticks.toString(),
    'x-wopi-proof': proof,
    'x-wopi-proofold': proof,
    ...headers,
  };
  if (override) h['x-wopi-override'] = override;
  if (lock) h['x-wopi-lock'] = lock;
  if (oldLock) h['x-wopi-oldlock'] = oldLock;
  return { method, url: rawUrl, originalUrl: rawUrl, headers: h, body };
}

const body = async (res) => Buffer.from(res.body).toString('utf8');
const json = async (res) => JSON.parse(await body(res));

test('CheckFileInfo returns contract fields', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);
  const accessToken = tokenFor(file, perms);
  const res = await handler.handle(wopiReq('GET', `/wopi/files/${file.fileId}`, { accessToken }));
  assert.equal(res.status, 200);
  const info = await json(res);
  assert.equal(info.BaseFileName, 'Q4 plan.xlsx');
  assert.equal(info.Size, 0);
  assert.equal(info.Version, '0');
  assert.equal(info.OwnerId, 'user_owner');
  assert.equal(info.UserId, 'user_123');
  assert.equal(info.UserFriendlyName, 'Ada Lovelace');
  assert.equal(info.UserCanWrite, true);
  assert.equal(info.SupportsLocks, true);
  assert.equal(info.SupportsUpdate, true);
  assert.equal(info.SupportsRename, true);
  assert.equal(info.SupportsDeleteFile, true);
  assert.equal(info.PostMessageOrigin, ORIGIN);
  assert.ok(info.access_token_ttl > Date.now());
  assert.ok(info.LastModifiedTime);
});

test('full PutFile / GetFile lifecycle with locks + optimistic version', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);
  const accessToken = tokenFor(file, perms);
  const root = `/wopi/files/${file.fileId}`;
  const contents = `${root}/contents`;

  // PutFile on empty unlocked file.
  let res = await handler.handle(wopiReq('POST', contents, {
    accessToken, body: Buffer.from('hello'), override: 'PUT',
  }));
  assert.equal(res.status, 200, await body(res));
  assert.equal(res.headers['X-WOPI-ItemVersion'], '1');

  // GetFile.
  res = await handler.handle(wopiReq('GET', contents, { accessToken }));
  assert.equal(res.status, 200);
  assert.equal(await body(res), 'hello');
  assert.equal(res.headers['X-WOPI-ItemVersion'], '1');

  // Range.
  res = await handler.handle(wopiReq('GET', contents, { accessToken, headers: { range: 'bytes=0-2' } }));
  assert.equal(res.status, 206);
  assert.equal(await body(res), 'hel');
  assert.equal(res.headers['Content-Range'], 'bytes 0-2/5');

  // CheckFileInfo size + version.
  res = await handler.handle(wopiReq('GET', root, { accessToken }));
  let info = await json(res);
  assert.equal(info.Size, 5);
  assert.equal(info.Version, '1');

  // PutFile on unlocked non-empty file without a lock → 409.
  res = await handler.handle(wopiReq('POST', contents, {
    accessToken, body: Buffer.from('x'), override: 'PUT',
  }));
  assert.equal(res.status, 409);
  assert.equal(res.headers['X-WOPI-Lock'], '');

  // Lock.
  res = await handler.handle(wopiReq('POST', root, { accessToken, override: 'LOCK', lock: 'L1' }));
  assert.equal(res.status, 200);
  assert.equal(res.headers['X-WOPI-Lock'], '');

  // Conflicting lock.
  res = await handler.handle(wopiReq('POST', root, { accessToken, override: 'LOCK', lock: 'L2' }));
  assert.equal(res.status, 409);
  assert.equal(res.headers['X-WOPI-Lock'], 'L1');

  // Refresh.
  res = await handler.handle(wopiReq('POST', root, { accessToken, override: 'REFRESH_LOCK', lock: 'L1' }));
  assert.equal(res.status, 200);

  // GET_LOCK.
  res = await handler.handle(wopiReq('POST', root, { accessToken, override: 'GET_LOCK' }));
  assert.equal(res.headers['X-WOPI-Lock'], 'L1');

  // PutFile with wrong lock → 409.
  res = await handler.handle(wopiReq('POST', contents, {
    accessToken, body: Buffer.from('x'), override: 'PUT', lock: 'nope',
  }));
  assert.equal(res.status, 409);
  assert.equal(res.headers['X-WOPI-Lock'], 'L1');

  // PutFile with correct lock + current version → version 2.
  res = await handler.handle(wopiReq('POST', contents, {
    accessToken, body: Buffer.from('hello world'), override: 'PUT', lock: 'L1',
    headers: { 'x-wopi-itemversion': '1' },
  }));
  assert.equal(res.status, 200, await body(res));
  assert.equal(res.headers['X-WOPI-ItemVersion'], '2');

  // Stale version → 409.
  res = await handler.handle(wopiReq('POST', contents, {
    accessToken, body: Buffer.from('x'), override: 'PUT', lock: 'L1',
    headers: { 'x-wopi-itemversion': '1' },
  }));
  assert.equal(res.status, 409);
  assert.equal(res.headers['X-WOPI-ItemVersion'], '2');

  // Old version bytes still retrievable in storage; current is 'hello world'.
  res = await handler.handle(wopiReq('GET', contents, { accessToken }));
  assert.equal(await body(res), 'hello world');

  // Unlock.
  res = await handler.handle(wopiReq('POST', root, { accessToken, override: 'UNLOCK', lock: 'L1' }));
  assert.equal(res.status, 200);
  res = await handler.handle(wopiReq('POST', root, { accessToken, override: 'GET_LOCK' }));
  assert.equal(res.headers['X-WOPI-Lock'], '');
});

test('PutFile requires X-WOPI-Override: PUT', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);
  const accessToken = tokenFor(file, perms);
  const res = await handler.handle(wopiReq('POST', `/wopi/files/${file.fileId}/contents`, {
    accessToken, body: Buffer.from('x'),
  }));
  assert.equal(res.status, 400);
});

test('PutFile rejects oversized bodies with 413', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);
  const accessToken = tokenFor(file, perms);
  const res = await handler.handle(wopiReq('POST', `/wopi/files/${file.fileId}/contents`, {
    accessToken, body: Buffer.alloc(2 * 1024 * 1024, 1), override: 'PUT',
  }));
  assert.equal(res.status, 413);
});

test('RENAME_FILE per WOPI: no extension in request; response Name without extension', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);            // Q4 plan.xlsx
  const accessToken = tokenFor(file, perms);
  const root = `/wopi/files/${file.fileId}`;

  let res = await handler.handle(wopiReq('POST', root, {
    accessToken, override: 'RENAME_FILE', headers: { 'x-wopi-requestedname': 'Annual Budget' },
  }));
  assert.equal(res.status, 200, await body(res));
  const name = (await json(res)).Name;
  assert.equal(name, 'Annual Budget');           // no extension
  let saved = await repo.getFile(file.fileId);
  assert.equal(saved.name, 'Annual Budget.xlsx'); // extension preserved on disk
  assert.equal(saved.fileId, file.fileId);        // File ID unchanged

  // Tolerate a client that includes the current extension.
  res = await handler.handle(wopiReq('POST', root, {
    accessToken, override: 'RENAME_FILE', headers: { 'x-wopi-requestedname': 'Q4 Budget.xlsx' },
  }));
  assert.equal(res.status, 200, await body(res));
  saved = await repo.getFile(file.fileId);
  assert.equal(saved.name, 'Q4 Budget.xlsx');     // no double extension
  assert.equal((await json(res)).Name, 'Q4 Budget');
});

test('RENAME_FILE sanitizes path separators; invalid names rejected', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);
  const accessToken = tokenFor(file, perms);
  const root = `/wopi/files/${file.fileId}`;

  // Path separators are stripped to a safe name or rejected; never escape.
  let res = await handler.handle(wopiReq('POST', root, {
    accessToken, override: 'RENAME_FILE', headers: { 'x-wopi-requestedname': '../evil' },
  }));
  if (res.status === 200) {
    const saved = await repo.getFile(file.fileId);
    assert.ok(!saved.name.includes('/') && !saved.name.includes('\\'));
    assert.ok(!saved.name.startsWith('..'));
  } else {
    assert.equal(res.status, 400);
    assert.ok(res.headers['X-WOPI-InvalidFileNameError']);
  }

  // Missing name.
  const { repo: repo2, handler: handler2, perms: perms2 } = setup();
  const file2 = await makeFile(repo2);
  const token2 = tokenFor(file2, perms2);
  res = await handler2.handle(wopiReq('POST', `/wopi/files/${file2.fileId}`, {
    accessToken: token2, override: 'RENAME_FILE',
  }));
  assert.equal(res.status, 400);
});

test('DELETE_FILE soft-deletes; then CheckFileInfo 404', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);
  const accessToken = tokenFor(file, perms);
  const root = `/wopi/files/${file.fileId}`;
  let res = await handler.handle(wopiReq('POST', root, { accessToken, override: 'DELETE_FILE' }));
  assert.equal(res.status, 200);
  res = await handler.handle(wopiReq('GET', root, { accessToken }));
  assert.equal(res.status, 404);
});

test('PUT_RELATIVE creates a copy; conflict reported', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);
  const accessToken = tokenFor(file, perms);
  // seed original content
  await handler.handle(wopiReq('POST', `/wopi/files/${file.fileId}/contents`, {
    accessToken, body: Buffer.from('seed'), override: 'PUT',
  }));

  let res = await handler.handle(wopiReq('POST', `/wopi/files/${file.fileId}`, {
    accessToken, body: Buffer.from('new contents'), override: 'PUT_RELATIVE',
    headers: { 'x-wopi-suggestedtarget': 'Copy' },
  }));
  assert.equal(res.status, 200, await body(res));
  const name = res.headers['X-WOPI-ValidRelativeTarget'];
  assert.equal(name, 'Copy.xlsx');

  // Conflict when target exists.
  res = await handler.handle(wopiReq('POST', `/wopi/files/${file.fileId}`, {
    accessToken, body: Buffer.from('x'), override: 'PUT_RELATIVE',
    headers: { 'x-wopi-relativetarget': name },
  }));
  assert.equal(res.status, 409);
});

test('security: forged proof rejected; proof checked before body; wrong file token rejected', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);
  const other = await makeFile(repo, 'other.xlsx');
  const accessToken = tokenFor(file, perms);

  // Forged proof.
  let res = await handler.handle(wopiReq('GET', `/wopi/files/${file.fileId}`, {
    accessToken, breakProof: true,
  }));
  assert.equal(res.status, 401);

  // Forging proof + sending body on PutFile: still rejected before parsing.
  res = await handler.handle(wopiReq('POST', `/wopi/files/${file.fileId}/contents`, {
    accessToken, body: Buffer.from('x'), override: 'PUT', breakProof: true,
  }));
  assert.equal(res.status, 401);

  // Token for a different file.
  const wrongFileToken = tokenFor(other, perms);
  res = await handler.handle(wopiReq('GET', `/wopi/files/${file.fileId}`, { accessToken: wrongFileToken }));
  assert.equal(res.status, 401);

  // Token for a different tenant... token itself is file-scoped; wrong tenant claim
  const badTenant = issueFileToken({
    secret: SECRET, issuer: ISSUER, audience: AUDIENCE,
    userId: 'u', tenantId: 't_other', fileId: file.fileId, permissions: perms,
  }).token;
  res = await handler.handle(wopiReq('GET', `/wopi/files/${file.fileId}`, { accessToken: badTenant }));
  assert.equal(res.status, 403);
});

test('security: expired token, wrong audience/issuer, missing proof headers', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);

  const expired = tokenFor(file, perms, { now: Date.now() - 60 * 60_000, ttlSeconds: 60 });
  let res = await handler.handle(wopiReq('GET', `/wopi/files/${file.fileId}`, { accessToken: expired }));
  assert.equal(res.status, 401);

  const wrongAud = issueFileToken({
    secret: SECRET, issuer: ISSUER, audience: 'https://evil.example',
    userId: 'u', tenantId: file.tenantId, fileId: file.fileId, permissions: perms,
  }).token;
  res = await handler.handle(wopiReq('GET', `/wopi/files/${file.fileId}`, { accessToken: wrongAud }));
  assert.equal(res.status, 401);

  const wrongIss = issueFileToken({
    secret: SECRET, issuer: 'https://evil.example', audience: AUDIENCE,
    userId: 'u', tenantId: file.tenantId, fileId: file.fileId, permissions: perms,
  }).token;
  res = await handler.handle(wopiReq('GET', `/wopi/files/${file.fileId}`, { accessToken: wrongIss }));
  assert.equal(res.status, 401);

  // Missing proof headers.
  const accessToken = tokenFor(file, perms);
  const rawUrl = `${ORIGIN}/wopi/files/${file.fileId}?access_token=${encodeURIComponent(accessToken)}`;
  res = await handler.handle({
    method: 'GET', url: rawUrl, originalUrl: rawUrl,
    headers: { host: HOST, 'x-forwarded-proto': 'https' },
  });
  assert.equal(res.status, 401);
});

test('permissions enforced per claims', async () => {
  const { repo, handler } = setup();
  const file = await makeFile(repo);
  const readOnly = tokenFor(file, ['read']);
  const root = `/wopi/files/${file.fileId}`;

  let res = await handler.handle(wopiReq('POST', `${root}/contents`, {
    accessToken: readOnly, body: Buffer.from('x'), override: 'PUT',
  }));
  assert.equal(res.status, 403);

  res = await handler.handle(wopiReq('POST', root, { accessToken: readOnly, override: 'DELETE_FILE' }));
  assert.equal(res.status, 403);

  const info = await json(await handler.handle(wopiReq('GET', root, { accessToken: readOnly })));
  assert.equal(info.UserCanWrite, false);
  assert.equal(info.SupportsDeleteFile, false);
});

test('unknown file + malformed routes', async () => {
  const { handler, repo, perms } = setup();
  const file = await makeFile(repo);
  const accessToken = tokenFor(file, perms);
  // Token is file-scoped; a request for an unknown id has no matching token,
  // but proof verification runs first. Sign correctly for the unknown id.
  const unknownId = 'f_doesnotexist';
  const rawUrl = `${ORIGIN}/wopi/files/${unknownId}?access_token=${encodeURIComponent(accessToken)}`;
  const ticks = dotNetTicks();
  const proof = signProof(privateKey, accessToken, rawUrl, ticks);
  const req = {
    method: 'GET', url: rawUrl, originalUrl: rawUrl,
    headers: { host: HOST, 'x-forwarded-proto': 'https', 'x-wopi-timestamp': ticks.toString(), 'x-wopi-proof': proof, 'x-wopi-proofold': proof },
  };
  // access token check would fail first anyway; assert it's not 500.
  const res = await handler.handle(req);
  assert.ok([401, 404].includes(res.status));

  const res2 = await handler.handle({ method: 'GET', url: '/nope', headers: {} });
  assert.equal(res2.status, 404);
});

test('healthz needs no proof or token', async () => {
  const { handler } = setup();
  const res = await handler.handle({ method: 'GET', url: '/healthz', headers: {} });
  assert.equal(res.status, 200);
  assert.equal((await json(res)).status, 'ok');
});

test('audit events recorded for saves and locks', async () => {
  const { repo, handler, perms } = setup();
  const file = await makeFile(repo);
  const accessToken = tokenFor(file, perms);
  const root = `/wopi/files/${file.fileId}`;
  await handler.handle(wopiReq('POST', `${root}/contents`, { accessToken, body: Buffer.from('x'), override: 'PUT' }));
  await handler.handle(wopiReq('POST', root, { accessToken, override: 'LOCK', lock: 'L' }));
  const types = repo.auditLog.map((e) => e.type);
  assert.ok(types.includes('file.put'));
  assert.ok(types.includes('file.lock'));
});
