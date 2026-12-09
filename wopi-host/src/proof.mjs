// WOPI proof-key verification.
//
// Byte-exact reimplementation of upstream `wsd/ProofKey.cpp`. The payload that
// coolwsd signs is NOT a plain concatenation:
//
//   int32_be(len(access_token)) || access_token_bytes
//   int32_be(len(uri_upper))    || uri_upper_bytes
//   int32_be(8)                 || int64_be(dotnet_ticks)
//
// `uri_upper` is the full request URI, ASCII-uppercased (scheme, host, path,
// query). `dotnet_ticks` = .NET ticks since 0001-01-01Z (100 ns units); from a
// Unix epoch in ms: ticks = ms * 10000 + 621355968000000000.
//
// Signature = RSA-SHA256, PKCS#1 v1.5, base64. Headers: `X-WOPI-Proof`,
// `X-WOPI-ProofOld`, `X-WOPI-TimeStamp`. Try each supplied signature against
// the current AND old public key (WOPI rotation).

import crypto from 'node:crypto';

export const DOTNET_EPOCH_OFFSET_TICKS = 621355968000000000n;
export const TICKS_PER_MS = 10000n;

/** .NET ticks for a JS Date (ms since Unix epoch). */
export function dotNetTicks(date = new Date()) {
  return BigInt(date.getTime()) * TICKS_PER_MS + DOTNET_EPOCH_OFFSET_TICKS;
}

/** Unix epoch ms for a .NET ticks value. */
export function ticksToUnixMs(ticks) {
  const t = BigInt(ticks);
  if (t < DOTNET_EPOCH_OFFSET_TICKS) return -Number((DOTNET_EPOCH_OFFSET_TICKS - t) / TICKS_PER_MS);
  return Number((t - DOTNET_EPOCH_OFFSET_TICKS) / TICKS_PER_MS);
}

function int32be(value) {
  const buf = Buffer.alloc(4);
  buf.writeInt32BE(value, 0);
  return buf;
}

function int64be(value) {
  const buf = Buffer.alloc(8);
  buf.writeBigInt64BE(BigInt(value), 0);
  return buf;
}

/**
 * Uppercase ASCII letters only. Upstream scans UTF-8 bytes, lowercasing only
 * bytes in the range 'a'..'z' (0x61..0x7A); high bytes are untouched.
 */
export function asciiUpper(bytes) {
  const src = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const out = Buffer.alloc(src.length);
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    out[i] = c >= 0x61 && c <= 0x7a ? c - 32 : c;
  }
  return out;
}

/** Build the exact byte string that is signed. `accessToken` is NOT URI-decoded. */
export function proofPayload(accessToken, uri, ticks) {
  const token = Buffer.from(String(accessToken), 'utf8');
  const upper = asciiUpper(Buffer.from(String(uri), 'utf8'));
  const ticksBytes = int64be(BigInt(ticks));
  return Buffer.concat([
    int32be(token.length), token,
    int32be(upper.length), upper,
    int32be(8), ticksBytes,
  ]);
}

function base64UrlToBase64(value) {
  return Buffer.from(value, 'base64url').toString('base64');
}

function base64ToBase64Url(value) {
  return Buffer.from(value, 'base64').toString('base64url');
}

/**
 * Construct an RSA public key from WOPI discovery `modulus`/`exponent`
 * (base64, big-endian integers).
 */
export function publicKeyFromDiscovery(modulusB64, exponentB64) {
  const n = base64ToBase64Url(modulusB64);
  const e = base64ToBase64Url(exponentB64);
  return crypto.createPublicKey({ key: { kty: 'RSA', n, e }, format: 'jwk' });
}

function verifyRsaSha256(publicKey, payload, signatureB64) {
  let signature;
  try {
    signature = Buffer.from(signatureB64, 'base64');
  } catch {
    return false;
  }
  if (signature.length === 0) return false;
  try {
    return crypto.verify('sha256', payload, publicKey, signature);
  } catch {
    return false;
  }
}

export class ProofError extends Error {
  constructor(message, reason = 'invalid') {
    super(message);
    this.name = 'ProofError';
    this.reason = reason;
  }
}

/**
 * Verify `X-WOPI-Proof` / `X-WOPI-ProofOld` for `X-WOPI-TimeStamp`.
 *
 * @param {object} opts
 * @param {object} opts.proofKeys `{modulus, exponent, oldmodulus, oldexponent}` (base64)
 * @param {string} opts.accessToken raw `access_token`, NOT URI-encoded
 * @param {string} opts.uri full request URI exactly as received, including query
 * @param {string|number|bigint} opts.timestamp `X-WOPI-TimeStamp` (.NET ticks)
 * @param {string} opts.proof `X-WOPI-Proof`
 * @param {string} [opts.proofOld] `X-WOPI-ProofOld`
 * @param {number} [opts.maxAgeMs=300000] reject timestamps further than this from `now`
 * @param {number} [opts.now=Date.now()] current Unix epoch ms
 * @returns {{ok: true, which: string}} or throws `ProofError`.
 */
export function verifyProof({
  proofKeys,
  accessToken,
  uri,
  timestamp,
  proof,
  proofOld,
  maxAgeMs = 5 * 60_000,
  now = Date.now(),
}) {
  if (!proofKeys) throw new ProofError('no proof keys configured', 'no-keys');
  if (typeof accessToken !== 'string') throw new ProofError('missing access_token');
  if (typeof uri !== 'string') throw new ProofError('missing uri');
  if (timestamp === undefined || timestamp === null || timestamp === '') {
    throw new ProofError('missing X-WOPI-TimeStamp', 'no-timestamp');
  }
  if (typeof proof !== 'string' || proof.length === 0) {
    throw new ProofError('missing X-WOPI-Proof', 'no-proof');
  }

  let ticks;
  try {
    ticks = BigInt(String(timestamp).trim());
  } catch {
    throw new ProofError('malformed X-WOPI-TimeStamp', 'bad-timestamp');
  }

  const stampMs = ticksToUnixMs(ticks);
  if (!Number.isFinite(stampMs)) throw new ProofError('malformed X-WOPI-TimeStamp', 'bad-timestamp');
  const age = Math.abs(stampMs - now);
  if (age > maxAgeMs) {
    throw new ProofError(`timestamp skew ${age}ms exceeds ${maxAgeMs}ms`, 'stale-timestamp');
  }

  const payload = proofPayload(accessToken, uri, ticks);

  const keys = [];
  if (proofKeys.modulus && proofKeys.exponent) {
    keys.push(['current', publicKeyFromDiscovery(proofKeys.modulus, proofKeys.exponent)]);
  }
  if (proofKeys.oldmodulus && proofKeys.oldexponent) {
    keys.push(['old', publicKeyFromDiscovery(proofKeys.oldmodulus, proofKeys.oldexponent)]);
  }
  if (keys.length === 0) throw new ProofError('no usable public keys', 'no-keys');

  const signatures = [['X-WOPI-Proof', proof]];
  if (typeof proofOld === 'string' && proofOld.length > 0) {
    signatures.push(['X-WOPI-ProofOld', proofOld]);
  }

  for (const [sigName, signature] of signatures) {
    for (const [keyName, publicKey] of keys) {
      if (verifyRsaSha256(publicKey, payload, signature)) {
        return { ok: true, which: `${sigName}+${keyName}` };
      }
    }
  }

  throw new ProofError('signature verification failed', 'bad-signature');
}

/**
 * Extract `<proof-key ...>` attributes from a coolwsd discovery XML document.
 * Only the fields we need; values in this element are base64 (no XML entities).
 */
export function proofKeysFromDiscoveryXml(xml) {
  const match = xml.match(/<proof-key\b[^>]*\/?>/i);
  if (!match) return null;
  const attrs = {};
  const attrRe = /([A-Za-z_][\w.-]*)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = attrRe.exec(match[0])) !== null) attrs[m[1]] = m[2];
  return {
    value: attrs.value,
    modulus: attrs.modulus,
    exponent: attrs.exponent,
    oldvalue: attrs.oldvalue,
    oldmodulus: attrs.oldmodulus,
    oldexponent: attrs.oldexponent,
  };
}

/**
 * Sign `payload` for tests / reimplementation of a WOPI client.
 * `privateKey` is a Node KeyObject (RSA). Returns base64.
 */
export function signProof(privateKey, accessToken, uri, ticks) {
  const payload = proofPayload(accessToken, uri, ticks);
  return crypto.sign('sha256', payload, privateKey).toString('base64');
}
