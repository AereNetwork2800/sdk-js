// Unit tests for the PQC order-builder (AerePQCOrderBuilder).
//
// Pure / offline: no chain. Proves the builder produces a signature that verifies
// LOCALLY over its own EIP-712 order digest (mirroring what the live precompile does),
// that tampering breaks it, and that the digest is deterministic and field-sensitive.
// The byte-for-byte agreement with the on-chain AerePQCOrderAuthorizer.orderDigest and
// the end-to-end fill through the real Falcon verifier are proven in the contracts suite
// (aerenew/contracts/test/pqc-intents.test.js).
//
// Run: npm run build && node --test dist/test/*.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getBytes, keccak256, toUtf8Bytes } from 'ethers';
import { verifyLocal, SCHEME } from '../pqc/index.js';
import {
  buildAndSignPQCOrder, buildPQCGaslessOrder, pqcOrderDigest, generateOrderKey,
  encodeAereV3OrderData, AERE_ORDER_DATA_TYPE, PQC_SCHEME,
} from '../intents/index.js';

const SETTLER = '0xCAB1DBA5f6F06198000C20a974d675f1B3181AbD';
const CHAIN = 2800n;
const USER = '0x000000000000000000000000000000000000d00d';
const TOKEN_IN = '0x0000000000000000000000000000000000000a11';
const TOKEN_OUT = '0x0000000000000000000000000000000000000b22';
const RECIPIENT = '0x0000000000000000000000000000000000000c33';

function seed48(tag: string): Uint8Array {
  return getBytes(keccak256(toUtf8Bytes(tag)) + keccak256(toUtf8Bytes(tag + '-2')).slice(2)).slice(0, 48);
}
function seed32(tag: string): Uint8Array {
  return getBytes(keccak256(toUtf8Bytes(tag))); // 32 bytes
}

function baseParams(overrides: Record<string, unknown> = {}) {
  return {
    user: USER,
    nonce: 0,
    originChainId: CHAIN,
    openDeadline: 2_000_000_000,
    fillDeadline: 2_000_003_600,
    algorithmId: 1,
    order: {
      inputToken: TOKEN_IN,
      inputAmount: 1_000_000n,
      outputToken: TOKEN_OUT,
      outputAmount: 999_000n,
      recipient: RECIPIENT,
      destinationChainId: 1n,
    },
    ...overrides,
  };
}

test('orderData uses the AereV3Order discriminator', () => {
  assert.equal(AERE_ORDER_DATA_TYPE, keccak256(toUtf8Bytes('AereV3Order')));
  const order = buildPQCGaslessOrder(baseParams());
  assert.equal(order.orderDataType, AERE_ORDER_DATA_TYPE);
  // orderData round-trips the same encoder.
  assert.equal(order.orderData, encodeAereV3OrderData(baseParams().order));
});

test('Falcon-512: a built+signed order verifies locally over its own digest', () => {
  const kp = generateOrderKey(PQC_SCHEME.FALCON512, seed48('order-falcon'));
  const signed = buildAndSignPQCOrder({
    settler: SETTLER, chainId: CHAIN, scheme: SCHEME.FALCON512,
    publicKey: kp.publicKey, secretKey: kp.secretKey, params: baseParams(),
  });
  assert.equal(signed.scheme, SCHEME.FALCON512);
  // The digest the builder signed equals a fresh recomputation.
  assert.equal(signed.digest, pqcOrderDigest(SETTLER, CHAIN, signed.order, signed.pubKey));
  // The signature verifies locally over that digest.
  assert.equal(verifyLocal(SCHEME.FALCON512, getBytes(signed.digest), getBytes(signed.signature), kp.publicKey), true);
});

test('ML-DSA-44: a built+signed order verifies locally over its own digest', () => {
  const kp = generateOrderKey(PQC_SCHEME.MLDSA44, seed32('order-mldsa'));
  const signed = buildAndSignPQCOrder({
    settler: SETTLER, chainId: CHAIN, scheme: SCHEME.MLDSA44,
    publicKey: kp.publicKey, secretKey: kp.secretKey, params: baseParams({ algorithmId: 3 }),
  });
  assert.equal(verifyLocal(SCHEME.MLDSA44, getBytes(signed.digest), getBytes(signed.signature), kp.publicKey), true);
});

test('a tampered signature fails local verification', () => {
  const kp = generateOrderKey(PQC_SCHEME.FALCON512, seed48('order-tamper'));
  const signed = buildAndSignPQCOrder({
    settler: SETTLER, chainId: CHAIN, scheme: SCHEME.FALCON512,
    publicKey: kp.publicKey, secretKey: kp.secretKey, params: baseParams(),
  });
  const tampered = getBytes(signed.signature);
  tampered[60] ^= 0x01; // flip a bit deep in the compressed body
  assert.equal(verifyLocal(SCHEME.FALCON512, getBytes(signed.digest), tampered, kp.publicKey), false);
});

test('the digest is deterministic and field-sensitive', () => {
  const kp = generateOrderKey(PQC_SCHEME.FALCON512, seed48('order-digest'));
  const a = buildPQCGaslessOrder(baseParams());
  const b = buildPQCGaslessOrder(baseParams());
  const dA = pqcOrderDigest(SETTLER, CHAIN, a, kp.publicKey);
  const dB = pqcOrderDigest(SETTLER, CHAIN, b, kp.publicKey);
  assert.equal(dA, dB); // deterministic

  // A different nonce changes the digest.
  const c = buildPQCGaslessOrder(baseParams({ nonce: 1 }));
  assert.notEqual(pqcOrderDigest(SETTLER, CHAIN, c, kp.publicKey), dA);
  // A different settler changes the digest (per-pool domain separation).
  assert.notEqual(pqcOrderDigest('0x000000000000000000000000000000000000dEaD', CHAIN, a, kp.publicKey), dA);
  // A different amount changes the digest (payload binding).
  const e = buildPQCGaslessOrder(baseParams({ order: { ...baseParams().order, inputAmount: 2_000_000n } }));
  assert.notEqual(pqcOrderDigest(SETTLER, CHAIN, e, kp.publicKey), dA);
});
