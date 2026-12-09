// Clerk session verification, identity mapping, WOPI issuance, Svix webhooks.
// Clerk itself is an external service; `@clerk/backend` verifies real tokens.
// These tests inject verifiers + fetch + generated Svix signatures.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  verifyClerkSession,
  fetchClerkUserProfile,
  identityFromClerk,
  issueWopiTokenFromClerk,
  verifySvixWebhook,
  DEFAULT_WOPI_PERMS,
  ClerkAuthError,
} from '../src/clerk-auth.mjs';
import { verifyJwt } from '../src/tokens.mjs';

const claims = {
  sub: 'user_123',
  sid: 'sess_1',
  azp: 'https://app.iteron.deeven.me',
  org_id: 'org_abc',
  org_role: 'org:admin',
  org_permissions: ['org:office:write'],
  exp: Math.floor(Date.now() / 1000) + 60,
  iat: Math.floor(Date.now() / 1000),
};

test('verifyClerkSession delegates to Clerk verifyToken + checks subject', async () => {
  let received;
  const verifyToken = async (token, options) => { received = { token, options }; return claims; };
  const out = await verifyClerkSession('clerk-session', {
    secretKey: 'sk_test_x', authorizedParties: ['https://app.iteron.deeven.me'],
    verifyToken,
  });
  assert.equal(out.sub, 'user_123');
  assert.equal(received.token, 'clerk-session');
  assert.equal(received.options.secretKey, 'sk_test_x');
  assert.deepEqual(received.options.authorizedParties, ['https://app.iteron.deeven.me']);

  await assert.rejects(() => verifyClerkSession('', {}), ClerkAuthError);
  await assert.rejects(
    () => verifyClerkSession('x', { jwtKey: 'k', verifyToken: async () => { throw new Error('bad'); } }),
    /verification failed/,
  );
  await assert.rejects(
    () => verifyClerkSession('x', { jwtKey: 'k', verifyToken: async () => ({ errors: [{ message: 'nope' }] }) }),
    /verification failed/,
  );
  await assert.rejects(
    () => verifyClerkSession('x', { jwtKey: 'k', verifyToken: async () => ({ sub: '' }) }),
    /no subject/,
  );
});

test('Clerk requires a verification key', async () => {
  await assert.rejects(() => verifyClerkSession('x', {}), /KEY/);   // no key, no injected verifier
});

test('identity mapping: org tenant preferred; personal workspace fallback; claims/profile merge', () => {
  const org = identityFromClerk(claims, { email: 'ada@example.com', name: 'Ada' });
  assert.equal(org.userId, 'user_123');
  assert.equal(org.tenantId, 'org_abc');
  assert.equal(org.orgRole, 'org:admin');
  assert.equal(org.name, 'Ada');
  assert.equal(org.authProvider, 'clerk');

  const personal = identityFromClerk({ sub: 'user_9', first_name: 'A', last_name: 'B' });
  assert.equal(personal.tenantId, 'user_9');
  assert.equal(personal.name, 'A B');

  const override = identityFromClerk(claims, {}, { tenantId: 't_forced' });
  assert.equal(override.tenantId, 't_forced');
});

test('fetchClerkUserProfile reads primary email + name from Clerk Backend API', async () => {
  let calledUrl = ''; let calledAuth = '';
  const fetchImpl = async (url, init) => {
    calledUrl = url; calledAuth = init.headers.Authorization;
    return {
      ok: true,
      json: async () => ({
        id: 'user_123',
        first_name: 'Ada',
        last_name: 'Lovelace',
        primary_email_address_id: 'em_2',
        email_addresses: [
          { id: 'em_1', email_address: 'old@example.com' },
          { id: 'em_2', email_address: 'ada@example.com' },
        ],
        image_url: 'https://img.example/a.png',
      }),
    };
  };
  const profile = await fetchClerkUserProfile('user_123', { secretKey: 'sk', fetchImpl });
  assert.equal(profile.email, 'ada@example.com');
  assert.equal(profile.name, 'Ada Lovelace');
  assert.ok(calledUrl.endsWith('/users/user_123'));
  assert.equal(calledAuth, 'Bearer sk');
});

test('issueWopiTokenFromClerk verifies Clerk, then issues our file-scoped WOPI token', async () => {
  const verifyToken = async () => claims;
  const { token, claims: wopiClaims, identity } = await issueWopiTokenFromClerk('clerk', {
    verifyToken, jwtKey: 'k',          // pretend verified; key check satisfied
    fetchUserProfile: false,           // don't hit Clerk Backend API
    tokenSecret: 'wopi-secret',
    wopiIssuer: 'https://app.iteron.deeven.me',
    wopiAudience: 'https://edit.iteron.deeven.me',
    fileId: 'f_1',
    ttlSeconds: 600,
  });
  assert.equal(identity.tenantId, 'org_abc');
  const verified = verifyJwt(token, 'wopi-secret', {
    issuer: 'https://app.iteron.deeven.me', audience: 'https://edit.iteron.deeven.me',
  });
  assert.equal(verified.sub, 'user_123');
  assert.equal(verified.tenant, 'org_abc');
  assert.equal(verified.file, 'f_1');
  assert.deepEqual(verified.perms, DEFAULT_WOPI_PERMS);
  assert.equal(wopiClaims.exp - wopiClaims.iat, 600);

  // Clerk auth != WOPI permissions: custom perms + tenant resolution work.
  const scoped = await issueWopiTokenFromClerk('clerk', {
    verifyToken, jwtKey: 'k', fetchUserProfile: false,
    tokenSecret: 's', fileId: 'f_2', permissions: ['read'], tenantId: 't_override',
    wopiIssuer: 'i', wopiAudience: 'a',
  });
  const v = verifyJwt(scoped.token, 's', { issuer: 'i', audience: 'a' });
  assert.deepEqual(v.perms, ['read']);
  assert.equal(v.tenant, 't_override');
});

// ---------------------------------------------------------------------------
// Svix (Clerk webhooks)
// ---------------------------------------------------------------------------

function svixSign({ id, timestampSec, body, secret }) {
  const secretRaw = secret.startsWith('whsec_') ? secret.slice(6) : secret;
  const key = Buffer.from(secretRaw, 'base64');
  return 'v1,' + crypto.createHmac('sha256', key).update(`${id}.${timestampSec}.${body}`).digest('base64');
}

test('verifySvixWebhook accepts valid, rejects forged/stale/missing', () => {
  const secret = 'whsec_' + Buffer.from('webhook-test-key').toString('base64');
  const id = 'msg_1';
  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ type: 'user.created', data: { id: 'user_123' } });
  const signature = svixSign({ id, timestampSec: timestamp, body, secret });
  const headers = { 'svix-id': id, 'svix-timestamp': String(timestamp), 'svix-signature': signature };

  assert.deepEqual(verifySvixWebhook({ headers, body, secret }), { ok: true, id });

  // Multiple space-separated v1 signatures; one valid is enough.
  const multi = { ...headers, 'svix-signature': `v1,AAAA ${signature}` };
  assert.ok(verifySvixWebhook({ headers: multi, body, secret }).ok);

  assert.throws(() => verifySvixWebhook({ headers, body: body + 'x', secret }), /signature/);
  assert.throws(() => verifySvixWebhook({ headers, body, secret: 'whsec_' + Buffer.from('other').toString('base64') }), /signature/);
  assert.throws(() => verifySvixWebhook({ headers: {}, body, secret }), /missing/);
  assert.throws(
    () => verifySvixWebhook({ headers, body, secret, now: Date.now() + 10 * 60_000 }),
    /stale/,
  );
});
