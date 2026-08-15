// Tests for AereAgentDIDClient (0xce64…22C5) on chain 2800.
//
//  - OFFLINE: domain constants, locally-derived session challenge + action digest
//    == frozen KATs captured live from the contract views (keccak cross-check), the
//    Falcon issuance PoP construction path (precompile-valid), and the secp256k1
//    session-key authorization (recovers to the session address).
//  - LIVE: sessionCount / keyRegistry / agentExists + local vs on-chain challenge
//    & digest cross-checks. LIVE asserts SKIP if RPC is down.
//
// A live issueSession / authorize transaction is NOT attempted: issueSession needs a
// created agent rooted in a live Falcon key, and both mutate chain state. The
// construction paths (the exact bytes each write would submit) are unit-tested here;
// the live write path is deferred to a funded signer + a registered Falcon root key.
//
// Run: npm run build && node --test dist/test/*.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonRpcProvider, getAddress, keccak256, toUtf8Bytes, computeAddress, recoverAddress } from 'ethers';
import {
  AereAgentDIDClient, SESSION_DOMAIN, ACTION_DOMAIN, type SessionParams,
} from '../pqc/AereAgentDIDClient.js';
import { SCHEME, keygen, verifyLocal } from '../pqc/index.js';

const RPC = 'https://rpc.aere.network';
const provider = new JsonRpcProvider(RPC, undefined, { staticNetwork: true });
const did = new AereAgentDIDClient(provider);

// ── Frozen KAT samples (captured live from the AereAgentDID views) ──
const KAT_SESSION: SessionParams = {
  rootKeyId: 0n,
  sessionAddr: getAddress('0x0243A4f47D44b40b65D33f20329dE20D00c6f3C3'),
  scopeHash: '0x' + '22'.repeat(32),
  spendCap: 1000000n,
  expiry: 2000000000n,
};
const KAT_SESSION_NONCE = 5n;
const KAT_SESSION_CHALLENGE = '0x764d44f606e5db855e134854f464599a2381df648ef68f4e6ebd20c39bff6fe5';

const KAT_ACTION = {
  sessionId: 0n,
  scope: '0x' + '22'.repeat(32),
  actionHash: '0x' + '33'.repeat(32),
  amount: 42n,
  actionNonce: 7n,
};
const KAT_ACTION_DIGEST = '0x9f7e02d766a826a1ec7a428673925053df423b2c58e90a079347d7513b252106';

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

test('OFFLINE: SESSION_DOMAIN / ACTION_DOMAIN match their keccak256 preimages', () => {
  assert.equal(SESSION_DOMAIN, '0x4f931e62100bdfb0fc216124bfd281c0dc571560a1846b227ca3a384c5f75323');
  assert.equal(SESSION_DOMAIN, keccak256(toUtf8Bytes('AereAgentDID.v1.issueSession')));
  assert.equal(ACTION_DOMAIN, '0x107d0ecfddfd1223692cd8385f7be7d203565c50d5679fe4b1397cec4e0960a2');
  assert.equal(ACTION_DOMAIN, keccak256(toUtf8Bytes('AereAgentDID.v1.action')));
});

test('OFFLINE: deriveSessionChallenge matches the frozen on-chain KAT', () => {
  const local = did.deriveSessionChallenge(KAT_SESSION, KAT_SESSION_NONCE);
  assert.equal(local, KAT_SESSION_CHALLENGE);
});

test('OFFLINE: deriveActionDigest matches the frozen on-chain KAT', () => {
  const local = did.deriveActionDigest(
    KAT_ACTION.sessionId, KAT_ACTION.scope, KAT_ACTION.actionHash, KAT_ACTION.amount, KAT_ACTION.actionNonce,
  );
  assert.equal(local, KAT_ACTION_DIGEST);
});

test('OFFLINE: buildIssueSessionPoP produces a Falcon PoP the precompile logic accepts', () => {
  const { publicKey, secretKey } = keygen(SCHEME.FALCON512);
  const pop = did.buildIssueSessionPoP(KAT_SESSION, secretKey, SCHEME.FALCON512, KAT_SESSION_NONCE);
  assert.equal(pop.challenge, KAT_SESSION_CHALLENGE, 'PoP is over the issuance challenge');

  const ok = verifyLocal(SCHEME.FALCON512, Buffer.from(pop.challenge.slice(2), 'hex'), pop.popSig, publicKey);
  assert.equal(ok, true, 'the Falcon PoP must verify against the issuance challenge');

  // Non-Falcon roots are rejected (an agent DID root is always Falcon).
  assert.throws(() => did.buildIssueSessionPoP(KAT_SESSION, secretKey, SCHEME.MLDSA44, 0n), /must be a Falcon scheme/);
});

test('OFFLINE: buildAuthorization signs the action digest and recovers to the session address', () => {
  const sessionPriv = '0x' + '11'.repeat(32);
  const sessionAddr = computeAddress(sessionPriv);

  const auth = did.buildAuthorization(
    KAT_ACTION.sessionId, KAT_ACTION.scope, KAT_ACTION.actionHash, KAT_ACTION.amount, KAT_ACTION.actionNonce, sessionPriv,
  );
  assert.equal(auth.digest, KAT_ACTION_DIGEST, 'authorization is over the action digest');

  // The contract recovers the raw digest with ecrecover (no personal-message prefix).
  const recovered = recoverAddress(auth.digest, auth.signature);
  assert.equal(getAddress(recovered), getAddress(sessionAddr), 'signature must recover to the session key');

  // 65-byte sig, v in {27,28}.
  assert.equal((auth.signature.length - 2) / 2, 65);
  const v = parseInt(auth.signature.slice(-2), 16);
  assert.ok(v === 27 || v === 28, 'v must be 27 or 28 for the contract _recover guard');
});

// ──────────────────────────────── LIVE ─────────────────────────────────

test('LIVE: sessionCount readable, keyRegistry() wired, agentExists(random) false', async (t) => {
  const out = await onChain(t, async () => ({
    count: await did.sessionCount(),
    registry: await did.keyRegistry(),
    exists: await did.agentExists(123456789),
  }));
  if (out === undefined) return;
  assert.equal(typeof out.count, 'bigint');
  assert.equal(getAddress(out.registry), getAddress('0x1eCa3c5ADcBD0b22636D8672b00faC6D89363691'));
  assert.equal(out.exists, false);
});

test('LIVE: local session challenge & action digest == the on-chain views', async (t) => {
  const out = await onChain(t, async () => ({
    sc: await did.sessionChallenge(KAT_SESSION, KAT_SESSION_NONCE),
    ad: await did.actionDigest(KAT_ACTION.sessionId, KAT_ACTION.scope, KAT_ACTION.actionHash, KAT_ACTION.amount, KAT_ACTION.actionNonce),
  }));
  if (out === undefined) return;
  assert.equal(did.deriveSessionChallenge(KAT_SESSION, KAT_SESSION_NONCE), out.sc);
  assert.equal(out.sc, KAT_SESSION_CHALLENGE);
  assert.equal(
    did.deriveActionDigest(KAT_ACTION.sessionId, KAT_ACTION.scope, KAT_ACTION.actionHash, KAT_ACTION.amount, KAT_ACTION.actionNonce),
    out.ad,
  );
  assert.equal(out.ad, KAT_ACTION_DIGEST);
});
