// Short-lived, file-scoped access tokens (HS256 JWT, no external deps).
//
// Claims (see `wopi/WOPI.md` §4):
//   iss, aud, sub, tenant, file, perms, jti, iat, exp, name
//
// Validation on EVERY WOPI call: signature, aud/iss, exp/nbf, `file` matches
// the fileId in the path, `tenant` still owns the file, user still has access.

import crypto from 'node:crypto';

export class TokenError extends Error {
  constructor(message, reason = 'invalid') {
    super(message);
    this.name = 'TokenError';
    this.reason = reason;
  }
}

function base64urlEncode(buf) {
  return Buffer.from(buf).toString('base64url');
}

function base64urlDecode(value) {
  return Buffer.from(value, 'base64url');
}

function hmacSha256(secret, data) {
  return crypto.createHmac('sha256', secret).update(data).digest();
}

function timingSafeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function signJwt(payload, secret, { alg = 'HS256' } = {}) {
  if (alg !== 'HS256') throw new Error('only HS256 supported');
  const header = base64urlEncode(JSON.stringify({ alg, typ: 'JWT' }));
  const body = base64urlEncode(JSON.stringify(payload));
  const signingInput = `${header}.${body}`;
  const signature = base64urlEncode(hmacSha256(secret, signingInput));
  return `${signingInput}.${signature}`;
}

export function verifyJwt(token, secret, {
  issuer,
  audience,
  now = Date.now(),
  leewayMs = 10_000,
} = {}) {
  if (typeof token !== 'string' || token.length === 0) throw new TokenError('missing token');
  const parts = token.split('.');
  if (parts.length !== 3) throw new TokenError('malformed token');

  const [headerB64, payloadB64, signatureB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(base64urlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64urlDecode(payloadB64).toString('utf8'));
  } catch {
    throw new TokenError('malformed token');
  }

  if (header.alg !== 'HS256') throw new TokenError(`unsupported alg: ${header.alg}`);

  const expected = base64urlEncode(hmacSha256(secret, `${headerB64}.${payloadB64}`));
  if (!timingSafeEqual(expected, signatureB64)) throw new TokenError('bad signature', 'bad-signature');

  const nowSec = Math.floor(now / 1000);
  if (typeof payload.exp === 'number' && nowSec > payload.exp + Math.floor(leewayMs / 1000)) {
    throw new TokenError('token expired', 'expired');
  }
  if (typeof payload.nbf === 'number' && nowSec + Math.floor(leewayMs / 1000) < payload.nbf) {
    throw new TokenError('token not yet valid', 'not-yet-valid');
  }
  if (payload.iat === undefined) throw new TokenError('missing iat');
  if (issuer !== undefined && payload.iss !== issuer) throw new TokenError('wrong issuer', 'issuer');
  if (audience !== undefined) {
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(audience)) throw new TokenError('wrong audience', 'audience');
  }
  return payload;
}

/**
 * Issue a file-scoped access token.
 */
export function issueFileToken({
  secret,
  issuer,
  audience,
  userId,
  tenantId,
  fileId,
  permissions = ['read'],
  ttlSeconds = 15 * 60,
  friendlyName = '',
  now = Date.now(),
}) {
  if (!secret) throw new Error('token secret required');
  if (!userId || !tenantId || !fileId) throw new Error('userId, tenantId, fileId required');
  const iat = Math.floor(now / 1000);
  const payload = {
    iss: issuer,
    aud: audience,
    sub: userId,
    tenant: tenantId,
    file: fileId,
    perms: permissions,
    jti: crypto.randomUUID(),
    iat,
    exp: iat + ttlSeconds,
    name: friendlyName,
  };
  return { token: signJwt(payload, secret), claims: payload };
}

export function tokenAccessTtlMs(claims, now = Date.now()) {
  if (typeof claims?.exp === 'number') return claims.exp * 1000; // WOPI access_token_ttl is Unix epoch MS
  return now + 15 * 60_000;
}
