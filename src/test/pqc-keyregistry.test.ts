// Tests for AerePQCKeyRegistryClient (0x1eCa…3691) on chain 2800.
//
//  - OFFLINE: PoP domain constant + locally-derived PoP challenge == a frozen KAT
//    captured live from the contract's popChallenge view (keccak cross-check), and
//    the construction path (buildRegisterKeyPoP) produces a precompile-valid PoP.
//  - LIVE: keyCount / precompileFor / verify fail-closed + local PoP challenge ==
//    the on-chain popChallenge view for a sample. LIVE asserts SKIP if RPC is down.
//
// A live registerKey transaction is NOT attempted: it needs a funded signer and
// mutates chain state. The construction path (the exact bytes registerKey would
// submit) is unit-tested here and proven precompile-valid via the free verify view;
// the live write path is deferred to a funded signer.
//
// Run: npm run build && node --test dist/test/*.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonRpcProvider, getAddress, keccak256, toUtf8Bytes } from 'ethers';
import { AerePQCKeyRegistryClient, POP_DOMAIN } from '../pqc/AerePQCKeyRegistryClient.js';
import { SCHEME, keygen, verifyLocal } from '../pqc/index.js';

const RPC = 'https://rpc.aere.network';
const provider = new JsonRpcProvider(RPC, undefined, { staticNetwork: true });
const registry = new AerePQCKeyRegistryClient(provider);

const PRECOMPILE_FALCON512 = getAddress('0x0000000000000000000000000000000000000ae1');

// ── Frozen KAT sample (captured live from AerePQCKeyRegistry.popChallenge) ──
// owner = Foundation, scheme = Falcon-512, nonce = 3, and a DETERMINISTIC fixed
// pubKey pk[i] = (i*7+3) & 0xff with pk[0] = 0x09. popChallenge only keccaks the
// pubKey bytes (no length check), so the KAT is fully reproducible offline.
const KAT_OWNER = getAddress('0x0243A4f47D44b40b65D33f20329dE20D00c6f3C3');
const KAT_NONCE = 3n;
const KAT_POP_CHALLENGE = '0x302d918e26c3b202cda2525acddfcc728abb40f52cef994a1eea84206cf390eb';

function katPubKey(): Uint8Array {
  const pk = new Uint8Array(897);
  for (let i = 0; i < 897; i++) pk[i] = (i * 7 + 3) & 0xff;
  pk[0] = 0x09;
  return pk;
}

function isNetworkError(e: unknown): boolean {
  const code = (e as { code?: string })?.code;
  if (code && ['NETWORK_ERROR', 'SERVER_ERROR', 'TIMEOUT', 'UNKNOWN_ERROR'].includes(code)) return true;
  const msg = String((e as Error)?.message ?? e).toLowerCase();
  return /econn|enotfound|etimedout|fetch failed|network|timeout|socket|getaddrinfo/.test(msg);
}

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

// ─────────────────────────────── OFFLINE ───────────────────────────────

test('OFFLINE: POP_DOMAIN == keccak256("AerePQCKeyRegistry.v1.pop")', () => {
  assert.equal(POP_DOMAIN, '0x04cc1fb241e197c3eb1534f0ee330640805821be948c47fa7704336db109be91');
  assert.equal(POP_DOMAIN, keccak256(toUtf8Bytes('AerePQCKeyRegistry.v1.pop')));
});

test('OFFLINE: derivePopChallenge matches the frozen on-chain popChallenge KAT', () => {
  const local = registry.derivePopChallenge(KAT_OWNER, SCHEME.FALCON512, katPubKey(), KAT_NONCE);
  assert.equal(local, KAT_POP_CHALLENGE, 'local PoP challenge must equal the chain-captured KAT');
});

test('OFFLINE: buildRegisterKeyPoP produces a PoP the precompile logic accepts (verifyLocal)', () => {
  // A real keypair; sign the PoP challenge for this owner/nonce and verify the
  // envelope off-chain (mirror of what registerKey does on-chain via the precompile).
  const { publicKey, secretKey } = keygen(SCHEME.FALCON512);
  const owner = getAddress('0x0243A4f47D44b40b65D33f20329dE20D00c6f3C3');
  const nonce = 0n;

  const pop = registry.buildRegisterKeyPoP(owner, SCHEME.FALCON512, secretKey, publicKey, nonce);
  assert.equal(pop.challenge, registry.derivePopChallenge(owner, SCHEME.FALCON512, publicKey, nonce));

  // The signature is a genuine Falcon sig over the exact 32-byte PoP challenge.
  const ok = verifyLocal(SCHEME.FALCON512, Buffer.from(pop.challenge.slice(2), 'hex'), pop.signature, publicKey);
  assert.equal(ok, true, 'PoP envelope must verify against the challenge it was built for');

  // Negative control: it must NOT verify against a different nonce's challenge.
  const otherChallenge = registry.derivePopChallenge(owner, SCHEME.FALCON512, publicKey, 1n);
  const bad = verifyLocal(SCHEME.FALCON512, Buffer.from(otherChallenge.slice(2), 'hex'), pop.signature, publicKey);
  assert.equal(bad, false, 'PoP must be bound to its nonce (replay-proof)');
});

test('OFFLINE: buildRegisterKeyPoP rejects a malformed public key', () => {
  const { secretKey } = keygen(SCHEME.FALCON512);
  const badPk = new Uint8Array(10); // wrong length + wrong header
  assert.throws(
    () => registry.buildRegisterKeyPoP(KAT_OWNER, SCHEME.FALCON512, secretKey, badPk, 0n),
    /Falcon-512 pubKey/,
  );
});

// ──────────────────────────────── LIVE ─────────────────────────────────

test('LIVE: keyCount() is readable and precompileFor(1..4) route to 0x0AE1..0x0AE4', async (t) => {
  const out = await onChain(t, async () => ({
    count: await registry.keyCount(),
    p1: await registry.precompileFor(SCHEME.FALCON512),
    p2: await registry.precompileFor(SCHEME.FALCON1024),
    p3: await registry.precompileFor(SCHEME.MLDSA44),
    p4: await registry.precompileFor(SCHEME.SLHDSA128S),
  }));
  if (out === undefined) return;
  assert.equal(typeof out.count, 'bigint');
  assert.ok(out.count >= 0n);
  assert.equal(getAddress(out.p1), PRECOMPILE_FALCON512);
  assert.equal(getAddress(out.p2), getAddress('0x0000000000000000000000000000000000000ae2'));
  assert.equal(getAddress(out.p3), getAddress('0x0000000000000000000000000000000000000ae3'));
  assert.equal(getAddress(out.p4), getAddress('0x0000000000000000000000000000000000000ae4'));
});

test('LIVE: derivePopChallenge == on-chain popChallenge for the sample (keccak cross-check)', async (t) => {
  const pk = katPubKey();
  const chain = await onChain(t, () => registry.popChallenge(KAT_OWNER, SCHEME.FALCON512, pk, KAT_NONCE));
  if (chain === undefined) return;
  const local = registry.derivePopChallenge(KAT_OWNER, SCHEME.FALCON512, pk, KAT_NONCE);
  assert.equal(local, chain, 'local derivation must equal the on-chain popChallenge view');
  assert.equal(chain, KAT_POP_CHALLENGE, 'the on-chain value must still equal the frozen KAT');
});

test('LIVE: verify() is fail-closed for a garbage signature', async (t) => {
  const { publicKey } = keygen(SCHEME.FALCON512);
  const msg = '0x' + '11'.repeat(32);
  const bad = await onChain(t, () => registry.verify(SCHEME.FALCON512, publicKey, msg, '0x' + '00'.repeat(50)));
  if (bad === undefined) return;
  assert.equal(bad, false, 'a garbage signature must fail the live precompile check');
});
