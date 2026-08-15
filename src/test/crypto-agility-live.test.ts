// LIVE-CHAIN read tests for AereCryptoRegistry (0xaE6f…baa5) on chain 2800.
// Read-only: every call is an eth_call. No transactions are sent.
//
// Run: npm run build && node --test dist/test/*.js
//
// If rpc.aere.network is unreachable (offline CI), the network-dependent asserts
// SKIP with a clear notice rather than passing silently.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonRpcProvider, getAddress } from 'ethers';
import { AereCryptoRegistryClient, CryptoStatus } from '../crypto-agility/index.js';

const RPC = 'https://rpc.aere.network';
const provider = new JsonRpcProvider(RPC, undefined, { staticNetwork: true });
const registry = new AereCryptoRegistryClient(provider);

// address(0x0AE1) — the live Falcon-512 precompile.
const PRECOMPILE_FALCON512 = getAddress('0x0000000000000000000000000000000000000ae1');

function isNetworkError(e: unknown): boolean {
  const code = (e as { code?: string })?.code;
  if (code && ['NETWORK_ERROR', 'SERVER_ERROR', 'TIMEOUT', 'UNKNOWN_ERROR'].includes(code)) return true;
  const msg = String((e as Error)?.message ?? e).toLowerCase();
  return /econn|enotfound|etimedout|fetch failed|network|timeout|socket|getaddrinfo/.test(msg);
}

/** Run an on-chain call; skip the test on a connectivity failure, rethrow real errors. */
async function onChain<T>(t: { skip: (m?: string) => void }, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    if (isNetworkError(e)) {
      const notice = `SKIPPED: rpc.aere.network unreachable (${String((e as Error).message).slice(0, 80)})`;
      console.log(notice);
      t.skip(notice);
      return undefined;
    }
    throw e;
  }
}

test('LIVE: algorithmCount() == 5 (the seeded live schemes)', async (t) => {
  const n = await onChain(t, () => registry.algorithmCount());
  if (n === undefined) return;
  assert.equal(n, 5n, 'AereCryptoRegistry seeded exactly 5 live schemes');
});

test('LIVE: getAlgorithm rows match the seeded live precompile table', async (t) => {
  const rows = await onChain(t, () => Promise.all([1, 2, 3, 4, 5].map((i) => registry.getAlgorithm(i))));
  if (rows === undefined) return;

  const [f512, f1024, mldsa, slhdsa, shake] = rows;

  assert.equal(f512.name, 'Falcon-512');
  assert.equal(f512.scheme, 1);
  assert.equal(getAddress(f512.verifier), PRECOMPILE_FALCON512);
  assert.equal(f512.pubKeyLen, 897);
  assert.equal(f512.esigHeader, 0x29);
  assert.equal(f512.isSignature, true);
  assert.equal(f512.status, CryptoStatus.ACTIVE);

  assert.equal(f1024.name, 'Falcon-1024');
  assert.equal(f1024.pubKeyLen, 1793);
  assert.equal(f1024.esigHeader, 0x2a);

  assert.equal(mldsa.name, 'ML-DSA-44');
  assert.equal(mldsa.sigLen, 2420);
  assert.equal(mldsa.esigHeader, 0);

  assert.equal(slhdsa.name, 'SLH-DSA-128s');
  assert.equal(slhdsa.sigLen, 7856);

  // SHAKE256 is a HASH entry, not a signature scheme.
  assert.equal(shake.name, 'SHAKE256');
  assert.equal(shake.isSignature, false);
});

test('LIVE: isActive / isUsable / statusOf behave (signature vs hash-only)', async (t) => {
  const out = await onChain(t, async () => ({
    active1: await registry.isActive(1),
    usable1: await registry.isUsable(1),
    status1: await registry.statusOf(1),
    // SHAKE256 (id 5) is ACTIVE but hash-only, so NOT usable as a signature scheme.
    active5: await registry.isActive(5),
    usable5: await registry.isUsable(5),
    // an unregistered id is UNKNOWN / not active / not usable.
    active99: await registry.isActive(99),
    usable99: await registry.isUsable(99),
    status99: await registry.statusOf(99),
  }));
  if (out === undefined) return;

  assert.equal(out.active1, true);
  assert.equal(out.usable1, true);
  assert.equal(out.status1, CryptoStatus.ACTIVE);

  assert.equal(out.active5, true, 'SHAKE256 row is ACTIVE');
  assert.equal(out.usable5, false, 'SHAKE256 is hash-only, never usable as a signature scheme');

  assert.equal(out.active99, false);
  assert.equal(out.usable99, false);
  assert.equal(out.status99, CryptoStatus.UNKNOWN);
});

test('LIVE: resolveActive(1) == 1 and precompileFor(1) == 0x..0ae1', async (t) => {
  const out = await onChain(t, async () => ({
    resolved: await registry.resolveActive(1),
    precompile: await registry.precompileFor(1),
    seeded: await registry.seeded(),
  }));
  if (out === undefined) return;
  assert.equal(out.resolved, 1n, 'an ACTIVE row resolves to itself');
  assert.equal(getAddress(out.precompile), PRECOMPILE_FALCON512);
  assert.equal(out.seeded, true);
});

test('LIVE: verify() is FAIL-CLOSED for garbage / unknown / hash-only inputs', async (t) => {
  const msg = '0x' + '11'.repeat(32);
  const out = await onChain(t, async () => ({
    // unknown algorithmId -> false
    unknownId: await registry.verify(999, '0x00', msg, '0xdead'),
    // hash-only entry (SHAKE256) -> refuses to route -> false
    hashOnly: await registry.verify(5, '0x', msg, '0x'),
    // valid signature id but wrong-length pubKey + garbage sig -> false
    garbage: await registry.verify(1, '0x1234', msg, '0xdeadbeef'),
  }));
  if (out === undefined) return;
  assert.equal(out.unknownId, false, 'verify(unknown id) must be false');
  assert.equal(out.hashOnly, false, 'verify(hash-only id) must be false');
  assert.equal(out.garbage, false, 'verify(garbage) must be false');
});
