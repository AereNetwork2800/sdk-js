// LIVE-CHAIN interop tests: prove that a signature produced by this SDK is
// accepted by AERE's native PQC precompiles, via AerePQCAttestation.verifySignature
// (a free eth_call) on chain 2800. No transactions are sent; no chain state changes.
//
// Run: npm run build && node --test dist/test/*.js
//
// If rpc.aere.network is unreachable (offline CI), each test SKIPS with a clear
// notice rather than passing silently.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonRpcProvider, randomBytes, hexlify, getBytes } from 'ethers';
import { AerePQCClient, SCHEME, SCHEME_NAME, keygen, signInternal, type SchemeId } from '../pqc/index.js';

const RPC = 'https://rpc.aere.network';
const provider = new JsonRpcProvider(RPC, undefined, { staticNetwork: true });
const client = new AerePQCClient(provider);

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

for (const scheme of [SCHEME.FALCON512, SCHEME.FALCON1024, SCHEME.MLDSA44, SCHEME.SLHDSA128S] as const) {
  test(`${SCHEME_NAME[scheme]} (scheme ${scheme}): JS-signed sig accepted by LIVE precompile`, async (t) => {
    const { publicKey, secretKey } = keygen(scheme);
    const messageHash = hexlify(randomBytes(32));
    const envelope = signInternal(scheme, getBytes(messageHash), secretKey);

    const ok = await onChain(t, () => client.verifySignature(scheme as SchemeId, publicKey, messageHash, envelope));
    if (ok === undefined) return; // skipped
    assert.equal(ok, true, `LIVE verifySignature(${scheme}) must be true for a genuine SDK signature`);

    // Negative control: a signature over a different message must be rejected on-chain.
    const otherHash = hexlify(randomBytes(32));
    const bad = await onChain(t, () => client.verifySignature(scheme as SchemeId, publicKey, otherHash, envelope));
    if (bad === undefined) return;
    assert.equal(bad, false, 'LIVE verifySignature must reject a signature over a different message');
  });
}

test('signAndAttest path: sign the on-chain challenge, precompile accepts it (no tx sent)', async (t) => {
  // Exercises the exact bytes signAndAttest() would submit, but via the free view.
  const scheme = SCHEME.MLDSA44;
  const { publicKey, secretKey } = keygen(scheme);
  const keyId = 0n;
  const messageHash = hexlify(randomBytes(32));

  // Cross-check local vs on-chain challenge derivation.
  const nonce = 0n; // fresh key would have nonce 0; attestChallenge is pure over its args.
  const local = client.deriveChallenge(keyId, nonce, messageHash);
  const chain = await onChain(t, () => client.attestChallenge(keyId, nonce, messageHash));
  if (chain === undefined) return;
  assert.equal(local, chain, 'local deriveChallenge must equal on-chain attestChallenge');

  // Sign the challenge and verify the envelope the precompile would see in attest().
  const envelope = signInternal(scheme, getBytes(local), secretKey);
  const ok = await onChain(t, () => client.verifySignature(scheme, publicKey, local, envelope));
  if (ok === undefined) return;
  assert.equal(ok, true, 'precompile must accept a signature over the derived challenge');
});
