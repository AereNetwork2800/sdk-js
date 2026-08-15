// Deterministic, offline unit tests for the PQC envelope builders + challenge
// derivation. No network. Run: npm run build && node --test dist/test/*.js
//
// Covers:
//  - Falcon envelope byte layout (esig header 0x29 / 0x2A at offset 40) + round-trip.
//  - ML-DSA-44 / SLH-DSA-128s fixed-length envelope assertions (2420 / 7856).
//  - assertPubKey length + Falcon header checks.
//  - JS challenge derivation == the on-chain attestChallenge view (frozen KAT
//    captured live from AerePQCAttestation on chain 2800).
//  - sign -> verifyLocal round-trip for all four schemes (real crypto, offline).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonRpcProvider } from 'ethers';
import {
  SCHEME, keygen, signInternal, verifyLocal,
  falconDetachedToEnvelope, falconEnvelopeToDetached, falconEsigHeader, falconDetachedHeader,
  mldsaEnvelope, slhdsaEnvelope, assertPubKey, FALCON_NONCE_LEN, LENGTHS,
  AerePQCClient, CHALLENGE_DOMAIN,
} from '../pqc/index.js';

function seq(n: number, start = 0): Uint8Array {
  const a = new Uint8Array(n);
  for (let i = 0; i < n; i++) a[i] = (start + i) & 0xff;
  return a;
}

test('CHALLENGE_DOMAIN matches keccak256("AerePQCAttestation.v1.challenge")', () => {
  assert.equal(CHALLENGE_DOMAIN, '0x5b61a780c63cb4dd4519ba570ac6b1fa5c18cb9ceb6280042cce0d953d6b5856');
});

test('Falcon-512 envelope: nonce(40) || 0x29 || compressed, offset-40 header, round-trip', () => {
  const nonce = seq(FALCON_NONCE_LEN, 1);
  const compressed = seq(120, 200);
  const detached = new Uint8Array(1 + nonce.length + compressed.length);
  detached[0] = falconDetachedHeader(SCHEME.FALCON512); // 0x39
  detached.set(nonce, 1);
  detached.set(compressed, 1 + nonce.length);

  const env = falconDetachedToEnvelope(detached, SCHEME.FALCON512);
  assert.equal(env.length, FALCON_NONCE_LEN + 1 + compressed.length);
  assert.deepEqual(env.subarray(0, FALCON_NONCE_LEN), nonce, 'nonce preserved at offset 0');
  assert.equal(env[FALCON_NONCE_LEN], 0x29, 'esig header 0x29 at offset 40');
  assert.equal(falconEsigHeader(SCHEME.FALCON512), 0x29);
  assert.deepEqual(env.subarray(FALCON_NONCE_LEN + 1), compressed, 'compressed body preserved');

  // round-trip back to noble detached form
  const back = falconEnvelopeToDetached(env, SCHEME.FALCON512);
  assert.deepEqual(back, detached);
});

test('Falcon-1024 envelope: esig header 0x2A at offset 40', () => {
  const nonce = seq(FALCON_NONCE_LEN, 9);
  const compressed = seq(300, 7);
  const detached = new Uint8Array(1 + nonce.length + compressed.length);
  detached[0] = falconDetachedHeader(SCHEME.FALCON1024); // 0x3A
  detached.set(nonce, 1);
  detached.set(compressed, 1 + nonce.length);

  const env = falconDetachedToEnvelope(detached, SCHEME.FALCON1024);
  assert.equal(env[FALCON_NONCE_LEN], 0x2a, 'esig header 0x2A at offset 40');
  assert.equal(falconEsigHeader(SCHEME.FALCON1024), 0x2a);
  assert.deepEqual(falconEnvelopeToDetached(env, SCHEME.FALCON1024), detached);
});

test('Falcon envelope rejects a wrong detached header byte', () => {
  const bad = new Uint8Array(1 + FALCON_NONCE_LEN + 10);
  bad[0] = 0x00; // not 0x39
  assert.throws(() => falconDetachedToEnvelope(bad, SCHEME.FALCON512), /detached header/);
});

test('ML-DSA-44 envelope asserts exactly 2420 bytes', () => {
  assert.equal(mldsaEnvelope(seq(2420)).length, 2420);
  assert.throws(() => mldsaEnvelope(seq(2419)), /2420 bytes/);
  assert.throws(() => mldsaEnvelope(seq(2421)), /2420 bytes/);
});

test('SLH-DSA-128s envelope asserts exactly 7856 bytes', () => {
  assert.equal(slhdsaEnvelope(seq(7856)).length, 7856);
  assert.throws(() => slhdsaEnvelope(seq(7855)), /7856 bytes/);
});

test('assertPubKey enforces per-scheme length + Falcon header', () => {
  const f512 = new Uint8Array(LENGTHS.falcon512.pubKey);
  f512[0] = 0x09;
  assert.doesNotThrow(() => assertPubKey(SCHEME.FALCON512, f512));
  f512[0] = 0x00;
  assert.throws(() => assertPubKey(SCHEME.FALCON512, f512), /header/);

  const f1024 = new Uint8Array(LENGTHS.falcon1024.pubKey);
  f1024[0] = 0x0a;
  assert.doesNotThrow(() => assertPubKey(SCHEME.FALCON1024, f1024));

  assert.doesNotThrow(() => assertPubKey(SCHEME.MLDSA44, new Uint8Array(1312)));
  assert.throws(() => assertPubKey(SCHEME.MLDSA44, new Uint8Array(1311)), /1312 bytes/);
  assert.doesNotThrow(() => assertPubKey(SCHEME.SLHDSA128S, new Uint8Array(32)));
  assert.throws(() => assertPubKey(SCHEME.SLHDSA128S, new Uint8Array(31)), /32 bytes/);
});

test('deriveChallenge matches the on-chain attestChallenge KAT (frozen from chain 2800)', () => {
  // KAT captured live from AerePQCAttestation.attestChallenge(5, 9, 0x11..11).
  const client = new AerePQCClient(new JsonRpcProvider('https://rpc.aere.network')); // constructed, never called
  const messageHash = '0x' + '11'.repeat(32);
  const challenge = client.deriveChallenge(5, 9, messageHash);
  assert.equal(challenge, '0xd5c63545430ca962420f8fa3ba4167131dd9cc2fcef28040ff5d505556f281a2');
});

test('sign -> verifyLocal round-trips offline for all four schemes', () => {
  const message = seq(32, 42);
  for (const scheme of [SCHEME.FALCON512, SCHEME.FALCON1024, SCHEME.MLDSA44, SCHEME.SLHDSA128S] as const) {
    const { publicKey, secretKey } = keygen(scheme);
    const env = signInternal(scheme, message, secretKey);
    assert.equal(verifyLocal(scheme, message, env, publicKey), true, `verifyLocal true for scheme ${scheme}`);
    // tamper the message -> must fail
    const bad = seq(32, 43);
    assert.equal(verifyLocal(scheme, bad, env, publicKey), false, `verifyLocal false on wrong msg, scheme ${scheme}`);
  }
});
