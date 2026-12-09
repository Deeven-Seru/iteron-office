import test from 'node:test';
import assert from 'node:assert/strict';

import { issueFileToken, verifyJwt, signJwt, TokenError, tokenAccessTtlMs } from '../src/tokens.mjs';

const base = {
  secret: 'k', issuer: 'https://app.iteron.deeven.me',
  audience: 'https://edit.iteron.deeven.me',
  userId: 'user_123', tenantId: 't_abc', fileId: 'f_1',
};

test('issueFileToken emits documented claims', () => {
  const { token, claims } = issueFileToken({ ...base, permissions: ['read', 'write'], ttlSeconds: 600 });
  const verified = verifyJwt(token, 'k', { issuer: base.issuer, audience: base.audience });
  assert.equal(verified.sub, 'user_123');
  assert.equal(verified.tenant, 't_abc');
  assert.equal(verified.file, 'f_1');
  assert.deepEqual(verified.perms, ['read', 'write']);
  assert.ok(verified.jti);
  assert.equal(verified.exp - verified.iat, 600);
  assert.equal(claims.exp * 1000, tokenAccessTtlMs(claims));
});

test('rejects tampering, wrong secret, wrong audience/issuer, expiry, nbf, malformed', () => {
  const { token } = issueFileToken({ ...base, ttlSeconds: 60 });
  assert.throws(() => verifyJwt(token, 'other', {}), TokenError);
  const parts = token.split('.');
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  payload.perms = ['write'];   // try privilege escalation
  const forged = `${parts[0]}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${parts[2]}`;
  assert.throws(() => verifyJwt(forged, 'k', {}), /bad signature/);
  assert.throws(() => verifyJwt(token, 'k', { audience: 'https://evil' }), /audience/);
  assert.throws(() => verifyJwt(token, 'k', { issuer: 'https://evil' }), /issuer/);
  assert.throws(() => verifyJwt(token, 'k', { now: Date.now() + 120_000 }), /expired/);
  assert.throws(() => verifyJwt('not-a-jwt', 'k', {}), TokenError);
  assert.throws(() => verifyJwt('', 'k', {}), TokenError);
});

test('nbf honoured', () => {
  const token = signJwt({ iat: 1, nbf: Math.floor(Date.now() / 1000) + 3600, exp: Math.floor(Date.now() / 1000) + 7200 }, 'k');
  assert.throws(() => verifyJwt(token, 'k', { leewayMs: 0 }), /not yet valid/);
});

test('alg confusion rejected', () => {
  // header.alg != HS256
  const body = Buffer.from(JSON.stringify({ iat: 1 })).toString('base64url');
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  assert.throws(() => verifyJwt(`${header}.${body}.x`, 'k', {}), /unsupported alg/);
});
