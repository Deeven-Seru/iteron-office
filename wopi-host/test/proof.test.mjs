// Proof-key tests, including Microsoft's known-good sample from
// `test/WopiProofTests.cpp::testExistingProof` in the upstream source.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  proofPayload,
  asciiUpper,
  verifyProof,
  publicKeyFromDiscovery,
  proofKeysFromDiscoveryXml,
  dotNetTicks,
  ticksToUnixMs,
  signProof,
} from '../src/proof.mjs';

test('asciiUpper only uppercases ASCII letters', () => {
  assert.equal(asciiUpper(Buffer.from('aZ09z-+/\xC3\xA9')).toString('hex'),
               Buffer.from('AZ09Z-+/\xC3\xA9').toString('hex'));
});

test('proofPayload length prefixes are int32 big-endian; ticks are int64 big-endian', () => {
  const token = Buffer.from('abc');
  const uri = Buffer.from('HTTPS://X/');
  const payload = proofPayload('abc', 'https://x/', 0);
  // token len=3, token, uri len, uri upper, 8, ticks
  let off = 0;
  assert.equal(payload.readInt32BE(off), 3); off += 4;
  assert.deepEqual(payload.subarray(off, off + 3), Buffer.from('abc')); off += 3;
  const uriLen = payload.readInt32BE(off); off += 4;
  assert.deepEqual(payload.subarray(off, off + uriLen), Buffer.from('HTTPS://X/')); off += uriLen;
  assert.equal(payload.readInt32BE(off), 8); off += 4;
  assert.equal(payload.readBigInt64BE(off), 0n); off += 8;
  assert.equal(off, payload.length);
  assert.ok(uri.length === 'https://x/'.length);
});

test('dotNetTicks epoch: Unix epoch = 621355968000000000', () => {
  assert.equal(dotNetTicks(new Date(0)), 621355968000000000n);
  assert.equal(dotNetTicks(new Date(1)), 621355968000000000n + 10000n);   // +1 ms
  assert.equal(dotNetTicks(new Date(1000)), 621355968000000000n + 10000000n); // +1 s
  assert.equal(ticksToUnixMs(621355968000000000n), 0);
  assert.equal(ticksToUnixMs(621355968000000000n + 10000n), 1);
});

test('Microsoft known-good proof sample verifies', () => {
  const access =
    'yZhdN1qgywcOQWhyEMVpB6NE3pvBksvcLXsrFKXNtBeDTPW%2fu62g2t%2fOCWSlb3jUGaz1zc%2fzOzbNgAredLdhQI1Q7sPPqUv2owO78olmN74DV%2fv52OZIkBG%2b8jqjwmUobcjXVIC1BG9g%2fynMN0itZklL2x27Z2imCF6xELcQUuGdkoXBj%2bI%2bTlKM';
  const uri =
    'https://contoso.com/wopi/files/vHxYyRGM8VfmSGwGYDBMIQPzuE+sSC6kw+zWZw2Nyg?access_token=' + access;
  const ticks = 635655897610773532n;
  const realModulus =
    '0HOWUPFFgmSYHbLZZzdWO/HUOr8YNfx5NAl7GUytooHZ7B9QxQKTJpj0NIJ4XEskQW8e4dLzRrPbNOOJ+KpWHttXz8HoQXkkZV/gYNxaNHJ8/pRXGMZzfVM5vchhx/2C7ULPTrpBsSpmfWQ6ShaVoQzfThFUd0MsBvIN7HVtqzPx9jbSV04wAqyNjcro7F3iu9w7AEsMejHbFlWoN+J05dP5ixryF7+2U5RVmjMt7/dYUdCoiXvCMt2CaVr0XEG6udHU4iDKVKZjmUBc7cTWRzhqEL7lZ1yQfylp38Nd2xxVJ0sSU7OkC1bBDlePcYGaF3JjJgsmp/H5BNnlW9gSxQ==';
  const exponent = 'AQAB';
  const msgProof =
    'IflL8OWCOCmws5qnDD5kYMraMGI3o+T+hojoDREbjZSkxbbx7XIS1Av85lohPKjyksocpeVwqEYm9nVWfnq05uhDNGp2MsNyhPO9unZ6w25Rjs1hDFM0dmvYx8wlQBNZ/CFPaz3inCMaaP4PtU85YepaDccAjNc1gikdy3kSMeG1XZuaDixHvMKzF/60DMfLMBIu5xP4Nt8i8Gi2oZs4REuxi6yxOv2vQJQ5+8Wu2Olm8qZvT4FEIQT9oZAXebn/CxyvyQv+RVpoU2gb4BreXAdfKthWF67GpJyhr+ibEVDoIIolUvviycyEtjsaEBpOf6Ne/OLRNu98un7WNDzMTQ==';

  // Sanity: key construction works.
  const key = publicKeyFromDiscovery(realModulus, exponent);
  assert.ok(key);

  // Timestamp skew check would reject this 2012 sample; verify only payload
  // signature correctness by reproducing upstream verifySignature() exactly.
  const payload = proofPayload(access, uri, ticks);
  const n = Buffer.from(realModulus, 'base64');
  const e = Buffer.from(exponent, 'base64');
  // Build JWK from raw big-endian integers.
  const jwk = {
    kty: 'RSA',
    n: n.toString('base64url'),
    e: e.toString('base64url'),
  };
  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = crypto.verify('sha256', payload, publicKey, Buffer.from(msgProof, 'base64'));
  assert.ok(ok, 'Microsoft known-good signature must verify');
});

test('verifyProof round trip with generated key + current/old key + proof/proofOld matrix', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const discovery = {
    modulus: Buffer.from(jwk.n, 'base64url').toString('base64'),
    exponent: Buffer.from(jwk.e, 'base64url').toString('base64'),
    oldmodulus: Buffer.from(jwk.n, 'base64url').toString('base64'),
    oldexponent: Buffer.from(jwk.e, 'base64url').toString('base64'),
  };

  const accessToken = 'secret-token +/%=';
  const uri = 'https://app.iteron.deeven.me/wopi/files/f_1?access_token=secret-token%20%2B%2F%25%3D';
  const ticks = dotNetTicks();
  const signature = signProof(privateKey, accessToken, uri, ticks);
  const signatureOld = signature;

  const result = verifyProof({
    proofKeys: discovery,
    accessToken,
    uri,
    timestamp: ticks.toString(),
    proof: signature,
    proofOld: signatureOld,
    // Ticks we generated are current; maxAge generous.
    maxAgeMs: 60_000,
    now: ticksToUnixMs(ticks),
  });
  assert.equal(result.ok, true);

  // Wrong token rejected.
  assert.throws(() =>
    verifyProof({
      proofKeys: discovery,
      accessToken: accessToken + 'x',
      uri, timestamp: ticks.toString(), proof: signature,
      maxAgeMs: 60_000, now: ticksToUnixMs(ticks),
    }), /signature verification failed/);

  // Wrong URI rejected — caller must pass exactly what coolwsd signed.
  // (Only ASCII case-insensitivity applies *within* proofPayload; changing
  // which URL we verify changes the signed bytes.)
  assert.throws(() =>
    verifyProof({
      proofKeys: discovery,
      accessToken, uri: uri.replace('f_1', 'f_2'),
      timestamp: ticks.toString(), proof: signature,
      maxAgeMs: 60_000, now: ticksToUnixMs(ticks),
    }), /signature verification failed/);

  // Case-only change in the incoming URL *does* still verify, because
  // proofPayload uppercases. This is intentional.
  const okCase = verifyProof({
    proofKeys: discovery,
    accessToken, uri: uri.replace('app.iteron', 'APP.ITERON'),
    timestamp: ticks.toString(), proof: signProof(privateKey, accessToken, uri.replace('app.iteron','APP.ITERON'), ticks),
    maxAgeMs: 60_000, now: ticksToUnixMs(ticks),
  });
  assert.equal(okCase.ok, true);

  // Stale timestamp rejected.
  assert.throws(() =>
    verifyProof({
      proofKeys: discovery,
      accessToken, uri, timestamp: ticks.toString(), proof: signature,
      maxAgeMs: 1000, now: ticksToUnixMs(ticks) + 60_000,
    }), /skew|exceeds/);

  // Malformed timestamp rejected.
  assert.throws(() =>
    verifyProof({
      proofKeys: discovery,
      accessToken, uri, timestamp: 'not-a-number', proof: signature,
      maxAgeMs: 60_000, now: ticksToUnixMs(ticks),
    }), /malformed/);
});

test('proofKeysFromDiscoveryXml extracts proof-key attributes', () => {
  const xml = `<wopi-discovery><proof-key value="V" modulus="M" exponent="E" oldvalue="OV" oldmodulus="OM" oldexponent="OE"/></wopi-discovery>`;
  const keys = proofKeysFromDiscoveryXml(xml);
  assert.deepEqual(keys, {
    value: 'V', modulus: 'M', exponent: 'E',
    oldvalue: 'OV', oldmodulus: 'OM', oldexponent: 'OE',
  });
  assert.equal(proofKeysFromDiscoveryXml('<nope/>'), null);
});
