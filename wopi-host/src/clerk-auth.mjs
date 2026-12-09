// Optional Clerk authentication adapter.
//
// We are NOT copying any Clerk or Twenty code. This is a thin server-side
// adapter: verify a Clerk session token, read a user profile, then issue our
// short-lived, file-scoped WOPI token. Clerk remains a separate free/paid
// service; `@clerk/backend` must be installed in production.
//
// Required env (examples):
//   CLERK_SECRET_KEY=sk_test_...            (or CLERK_SECRET_KEY=sk_live_...)
//   CLERK_PUBLISHABLE_KEY=pk_test_...       (for the frontend, not verified here)
//   CLERK_AUTHORIZED_PARTIES=https://app.iteron.deeven.me,http://localhost:3000
//   CLERK_WEBHOOK_SECRET=whsec_...          (for sync webhooks)
//
// Clerk session tokens contain `sub`, `sid`, `iat`, `exp`, `nbf`, `azp`,
// `org_id`/`org_role`/`org_permissions` when organizations are used. `email`
// is often NOT in the default session token; fetch profile via Backend API or
// add it as a custom claim in Clerk.

import crypto from 'node:crypto';

import { issueFileToken } from './tokens.mjs';

export class ClerkAuthError extends Error {
  constructor(message, reason = 'invalid') {
    super(message);
    this.name = 'ClerkAuthError';
    this.reason = reason;
  }
}

export const DEFAULT_WOPI_PERMS = ['read', 'write', 'rename', 'delete', 'write_relative'];

function timingSafeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function header(headers, name) {
  const v = headers?.[name] ?? headers?.[name.toLowerCase()] ?? headers?.[name.toUpperCase()];
  return typeof v === 'string' ? v : Array.isArray(v) ? v[0] : '';
}

/**
 * Verify a Clerk session token. `verifyToken` can be injected for tests;
 * otherwise `@clerk/backend.verifyToken` is loaded dynamically.
 */
export async function verifyClerkSession(token, {
  secretKey,
  jwtKey,
  authorizedParties,
  issuer,
  audience,
  verifyToken,             // injected verifier for tests / custom Clerk client
  apiUrl,                  // optional Clerk API base; passed through
  clockSkewInMs,           // optional
} = {}) {
  if (!token) throw new ClerkAuthError('missing Clerk session token');

  if (!secretKey && !jwtKey) {
    throw new ClerkAuthError('CLERK_SECRET_KEY or CLERK_JWT_KEY required', 'no-key');
  }

  let verifier = verifyToken;
  if (!verifier) {
    let backend;
    try {
      backend = await import('@clerk/backend');
    } catch {
      throw new ClerkAuthError(
        'Clerk auth requires `@clerk/backend`. Run `npm i @clerk/backend`.',
        'no-sdk',
      );
    }
    verifier = backend.verifyToken;
  }

  const options = {};
  if (secretKey) options.secretKey = secretKey;
  if (jwtKey) options.jwtKey = jwtKey;               // PEM public key, skips remote JWKS
  if (authorizedParties) options.authorizedParties = authorizedParties;
  if (issuer) options.issuer = issuer;
  if (audience) options.audience = audience;
  if (apiUrl) options.apiUrl = apiUrl;
  if (clockSkewInMs !== undefined) options.clockSkewInMs = clockSkewInMs;

  let claims;
  try {
    claims = await verifier(token, options);
  } catch (err) {
    throw new ClerkAuthError(`Clerk token verification failed: ${err.message}`, 'invalid');
  }

  // Some Clerk versions return { data, errors } instead of throwing.
  if (claims?.errors?.length) {
    throw new ClerkAuthError(
      `Clerk token verification failed: ${claims.errors[0]?.message || claims.errors[0]}`,
      'invalid',
    );
  }
  const payload = claims?.data ?? claims;

  if (!payload?.sub) throw new ClerkAuthError('Clerk token has no subject');
  return payload;
}

/** Fetch primary email + display name using Clerk Backend API. */
export async function fetchClerkUserProfile(userId, {
  secretKey,
  apiBase = 'https://api.clerk.com/v1',
  fetchImpl = fetch,
} = {}) {
  if (!userId) throw new ClerkAuthError('userId required');
  if (!secretKey) return { email: '', name: '', publicMetadata: {} };

  const res = await fetchImpl(`${apiBase.replace(/\/+$/, '')}/users/${encodeURIComponent(userId)}`, {
    headers: { Authorization: `Bearer ${secretKey}` },
  });
  if (!res.ok) throw new ClerkAuthError(`Clerk Backend API ${res.status}`);
  const user = await res.json();

  const emails = Array.isArray(user.email_addresses) ? user.email_addresses : [];
  const primaryId = user.primary_email_address_id;
  const primary = emails.find((e) => e.id === primaryId) || emails[0] || {};
  const first = user.first_name || '';
  const last = user.last_name || '';
  const name = [first, last].filter(Boolean).join(' ').trim()
    || user.username || primary.email_address || '';
  return {
    email: primary.email_address || user.email || '',
    name,
    imageUrl: user.image_url || '',
    publicMetadata: user.public_metadata || {},
  };
}

/**
 * Normalize Clerk claims + optional profile into app identity. Tenant comes
 * from a Clerk Organization (`org_id`) when used; otherwise personal workspace
 * keyed by Clerk `sub`. Never trust tenant ids sent by browsers.
 */
export function identityFromClerk(claims, profile = {}, { tenantId } = {}) {
  const orgId = claims.org_id || claims.orgId || claims.tenant_id || claims.tenantId;
  const resolvedTenant = tenantId || orgId || claims.sub;
  const claimName = claims.name
    || [claims.first_name, claims.last_name].filter(Boolean).join(' ').trim()
    || claims.user_name
    || claims.username
    || profile.name
    || claims.email
    || profile.email
    || claims.sub;

  return {
    userId: claims.sub,
    tenantId: resolvedTenant,
    email: claims.email || claims.email_address || profile.email || '',
    name: claimName,
    sessionId: claims.sid || '',
    orgId: orgId || '',
    orgRole: claims.org_role || '',
    orgPermissions: Array.isArray(claims.org_permissions) ? claims.org_permissions : [],
    authorizedParty: claims.azp || '',
    authProvider: 'clerk',
  };
}

/**
 * Verify Clerk session, optionally load profile, issue our WOPI `access_token`.
 * `fileId` + `file` access checks still happen inside createWopiHandler.
 */
export async function issueWopiTokenFromClerk(sessionToken, {
  // Clerk
  secretKey,
  jwtKey,
  authorizedParties,
  issuer,
  audience,
  verifyToken,             // injected
  fetchUserProfile = true, // fetch profile via Backend API when secretKey
  fetchImpl,
  apiUrl,
  // WOPI
  tokenSecret,
  wopiIssuer,
  wopiAudience,
  fileId,
  tenantId,                // override; default Clerk org_id || sub
  permissions = DEFAULT_WOPI_PERMS,
  ttlSeconds = 15 * 60,
  friendlyName,
} = {}) {
  if (!tokenSecret) throw new ClerkAuthError('WOPI_TOKEN_SECRET required', 'no-wopi-secret');
  if (!fileId) throw new ClerkAuthError('fileId required');

  const claims = await verifyClerkSession(sessionToken, {
    secretKey, jwtKey, authorizedParties, issuer, audience, verifyToken, apiUrl,
  });

  let profile = {};
  if (fetchUserProfile && secretKey) {
    try {
      profile = await fetchClerkUserProfile(claims.sub, { secretKey, fetchImpl });
    } catch {
      // Authentication already succeeded; profile is best-effort.
    }
  }

  const identity = identityFromClerk(claims, profile, { tenantId });
  const { token, claims: wopiClaims } = issueFileToken({
    secret: tokenSecret,
    issuer: wopiIssuer,
    audience: wopiAudience,
    userId: identity.userId,
    tenantId: identity.tenantId,
    fileId,
    permissions,
    ttlSeconds,
    friendlyName: friendlyName || identity.name,
  });

  return { token, claims: wopiClaims, identity };
}

// --------------------------------------------------------------------------
// Clerk webhooks (Svix) — verify before applying user/organization sync.
// --------------------------------------------------------------------------

/**
 * Verify a Svix-signed webhook (Clerk webhook format).
 * `body` MUST be the raw request body string, before JSON parsing.
 */
export function verifySvixWebhook({
  headers, body, secret, now = Date.now(), toleranceMs = 5 * 60_000,
}) {
  if (!secret) throw new ClerkAuthError('CLERK_WEBHOOK_SECRET required', 'no-secret');
  const id = header(headers, 'svix-id');
  const timestamp = header(headers, 'svix-timestamp');
  const signatureHeader = header(headers, 'svix-signature');
  if (!id || !timestamp || !signatureHeader) throw new ClerkAuthError('missing Svix headers');

  const tsSec = Number(timestamp);
  if (!Number.isFinite(tsSec)) throw new ClerkAuthError('malformed Svix timestamp');
  if (Math.abs(now - tsSec * 1000) > toleranceMs) throw new ClerkAuthError('stale Svix timestamp');

  const secretRaw = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret;
  let key;
  try { key = Buffer.from(secretRaw, 'base64'); } catch { key = Buffer.from(secretRaw); }
  if (key.length === 0) throw new ClerkAuthError('malformed Svix secret');

  const signed = `${id}.${timestamp}.${body}`;
  const expected = crypto.createHmac('sha256', key).update(signed).digest();   // raw bytes
  const expectedB64 = expected.toString('base64');

  // Space-separated list: `v1,<sig> v1,<sig2>`. Svix also has `v1a,...`.
  const provided = signatureHeader.split(' ')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => p.split(','))
    .filter(([version]) => version === 'v1')
    .map(([, sig]) => sig)
    .filter(Boolean);

  for (const sig of provided) {
    if (timingSafeEqual(expectedB64, sig)) return { ok: true, id };
  }
  throw new ClerkAuthError('Svix signature verification failed', 'bad-signature');
}
