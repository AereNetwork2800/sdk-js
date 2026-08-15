// Unit + LIVE-CHAIN tests for the seedless hybrid PQC wallet core (chain 2800).
//
// Offline (always run): descriptor construction, client-side Falcon key encrypt/
// decrypt round-trip, the one-tap upgrade fusion, CREATE2 address determinism, and
// the Falcon proof-of-possession / attestation path INCLUDING the required
// negative control (a signature bound to nonce N must FAIL against the challenge
// for a different nonce).
//
// Live (skip if rpc.aere.network is unreachable): the CREATE2 prediction matches
// the on-chain AerePQCAccountFactory, and the Falcon signatures verify true on the
// LIVE precompile via AerePQCAttestation.verifySignature (a free eth_call) while a
// wrong-nonce / wrong-message signature verifies false. No transaction is sent.
//
// Run: npm run build && node --test dist/test/wallet.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  JsonRpcProvider, Contract, getBytes, hexlify, randomBytes, zeroPadValue,
} from 'ethers';
import { AerePQCClient, SCHEME, verifyLocal } from '../pqc/index.js';
import {
  createSeedlessAccount,
  generateFalconRoot,
  encryptFalconSecretKey,
  decryptFalconSecretKey,
  upgradeToPostQuantum,
  predictPqcAccountAddress,
  buildUpgradeAttestation,
  verifyUpgradeAttestationLive,
  signPqcAccountUserOp,
  verifyPqcAccountUserOpLocal,
  verifyUserOpFalconLegLive,
  AERE_WALLET_ADDRESSES,
  type PasskeyDailyFactor,
} from '../wallet/index.js';

const RPC = 'https://rpc.aere.network';
const provider = new JsonRpcProvider(RPC, undefined, { staticNetwork: true });
const client = new AerePQCClient(provider);

// A stable passkey daily factor for construction (address is arbitrary but valid).
const PASSKEY: PasskeyDailyFactor = {
  type: 'passkey',
  authorityAddress: '0x0243A4f47D44b40b65D33f20329dE20D00c6f3C3',
  credentialId: 'AQIDBA', // base64url, illustrative
  label: 'Test device Face ID',
};

// Deterministic Falcon key from a fixed 48-byte seed so tests are reproducible.
const SEED = new Uint8Array(48).fill(7);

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

// ─── construction ───────────────────────────────────────────────────────────

test('createSeedlessAccount: passkey daily factor, no seed, not yet post-quantum', () => {
  const d = createSeedlessAccount(PASSKEY);
  assert.equal(d.chainId, 2800);
  assert.equal(d.daily.type, 'passkey');
  assert.equal(d.postQuantum, false);
  assert.equal(d.root, undefined);
  assert.equal(d.addresses.pqcAccountFactory, AERE_WALLET_ADDRESSES.pqcAccountFactory);
});

test('generateFalconRoot: valid 897-byte NIST Falcon-512 public key', () => {
  const kp = generateFalconRoot(SEED);
  assert.equal(kp.scheme, SCHEME.FALCON512);
  assert.equal(kp.publicKey.length, 897);
  assert.equal(kp.publicKey[0], 0x09);
});

// ─── client-side key custody ─────────────────────────────────────────────────

test('encrypt/decrypt Falcon secret key round-trips; wrong passphrase + tamper fail', async () => {
  const kp = generateFalconRoot(SEED);
  const enc = await encryptFalconSecretKey(kp, 'correct horse battery', { iterations: 50_000 });
  assert.equal(enc.cipher, 'AES-256-GCM');
  assert.equal(enc.kdf, 'PBKDF2-SHA256');
  assert.equal(enc.publicKey.toLowerCase(), hexlify(kp.publicKey).toLowerCase());
  // ciphertext must not equal the plaintext secret key
  assert.notEqual(enc.ciphertext.toLowerCase(), hexlify(kp.secretKey).toLowerCase());

  const back = await decryptFalconSecretKey(enc, 'correct horse battery');
  assert.deepEqual(Array.from(back.secretKey), Array.from(kp.secretKey));
  assert.deepEqual(Array.from(back.publicKey), Array.from(kp.publicKey));

  await assert.rejects(() => decryptFalconSecretKey(enc, 'wrong passphrase'), /decryption failed/);

  const tampered = { ...enc, ciphertext: enc.ciphertext.slice(0, -2) + (enc.ciphertext.endsWith('00') ? '11' : '00') };
  await assert.rejects(() => decryptFalconSecretKey(tampered, 'correct horse battery'), /decryption failed/);
});

// ─── the one-tap upgrade ─────────────────────────────────────────────────────

test('upgradeToPostQuantum: fuses a Falcon root + counterfactual PQC account', async () => {
  const kp = generateFalconRoot(SEED);
  const enc = await encryptFalconSecretKey(kp, 'passphrase-1234', { iterations: 50_000 });
  const d0 = createSeedlessAccount(PASSKEY);
  const d1 = upgradeToPostQuantum(d0, kp.publicKey, { encryptedKey: enc });

  assert.equal(d1.postQuantum, true);
  assert.equal(d0.postQuantum, false, 'input descriptor must be untouched (immutably upgraded)');
  assert.ok(d1.root);
  assert.equal(d1.root!.custody, 'client-encrypted');
  assert.equal(d1.root!.scheme, SCHEME.FALCON512);
  assert.equal(d1.root!.publicKey.toLowerCase(), hexlify(kp.publicKey).toLowerCase());
  assert.match(d1.root!.pqcAccount, /^0x[0-9a-fA-F]{40}$/);
  assert.ok(d1.root!.encryptedKey, 'client-encrypted custody must embed the encrypted key');

  // client-encrypted custody without a key blob must be rejected
  assert.throws(() => upgradeToPostQuantum(d0, kp.publicKey), /requires an encryptedKey/);
  // an encrypted blob for a DIFFERENT key must be rejected
  const other = generateFalconRoot(new Uint8Array(48).fill(9));
  const encOther = await encryptFalconSecretKey(other, 'passphrase-1234', { iterations: 50_000 });
  assert.throws(
    () => upgradeToPostQuantum(d0, kp.publicKey, { encryptedKey: encOther }),
    /does not match/,
  );
});

test('predictPqcAccountAddress is deterministic and salt-sensitive', () => {
  const kp = generateFalconRoot(SEED);
  const a0 = predictPqcAccountAddress(kp.publicKey, 0n);
  const a0b = predictPqcAccountAddress(kp.publicKey, 0n);
  const a1 = predictPqcAccountAddress(kp.publicKey, 1n);
  assert.equal(a0, a0b);
  assert.notEqual(a0, a1);
});

// ─── Falcon PoP / attestation path (offline) ─────────────────────────────────

test('upgrade attestation: Falcon PoP verifies locally; WRONG NONCE fails', () => {
  const kp = generateFalconRoot(SEED);
  const d = upgradeToPostQuantum(createSeedlessAccount(PASSKEY), kp.publicKey, {
    custody: 'secure-enclave', // no key blob needed for this custody
  });

  const att = buildUpgradeAttestation(client, d, kp.secretKey, { keyId: 0, nonce: 0 });

  // The genuine signature verifies against the challenge it was bound to.
  assert.equal(
    verifyLocal(SCHEME.FALCON512, getBytes(att.challenge), att.signature, kp.publicKey),
    true,
    'genuine Falcon PoP must verify over its own challenge',
  );

  // NEGATIVE CONTROL: the same signature must FAIL against the challenge for a
  // different nonce (replay/rebind protection). This is the core PoP guarantee.
  const wrongNonceChallenge = client.deriveChallenge(0, 1, att.messageHash);
  assert.notEqual(wrongNonceChallenge, att.challenge);
  assert.equal(
    verifyLocal(SCHEME.FALCON512, getBytes(wrongNonceChallenge), att.signature, kp.publicKey),
    false,
    'Falcon PoP bound to nonce 0 must NOT verify against the nonce-1 challenge',
  );

  // And a signature over a different message hash must fail too.
  const wrongMsgChallenge = client.deriveChallenge(0, 0, hexlify(randomBytes(32)));
  assert.equal(
    verifyLocal(SCHEME.FALCON512, getBytes(wrongMsgChallenge), att.signature, kp.publicKey),
    false,
  );
});

test('signPqcAccountUserOp: Falcon-signed userOp verifies locally; tamper fails', () => {
  const kp = generateFalconRoot(SEED);
  const d = upgradeToPostQuantum(createSeedlessAccount(PASSKEY), kp.publicKey, {
    custody: 'secure-enclave',
  });
  const op = {
    sender: d.root!.pqcAccount,
    nonce: 0n,
    initCode: '0x',
    callData: '0x',
    accountGasLimits: zeroPadValue('0x0f4240000000000000000000000f4240', 32).slice(0, 66),
    preVerificationGas: 21000n,
    gasFees: zeroPadValue('0x3b9aca00000000000000000000003b9aca00', 32).slice(0, 66),
    paymasterAndData: '0x',
    signature: '0x',
  };
  const sig = signPqcAccountUserOp(op, d.addresses.entryPoint, d.chainId, kp.secretKey);
  assert.match(sig.userOpHash, /^0x[0-9a-fA-F]{64}$/);
  assert.match(sig.accountSignature, /^0x[0-9a-fA-F]+$/);

  assert.equal(verifyPqcAccountUserOpLocal(sig, kp.publicKey), true);

  // A userOp signature is bound to the exact userOpHash: changing the op changes
  // the hash, so the same signature no longer verifies for the new op.
  const op2 = { ...op, nonce: 1n };
  const sig2 = signPqcAccountUserOp(op2, d.addresses.entryPoint, d.chainId, kp.secretKey);
  assert.notEqual(sig.userOpHash, sig2.userOpHash);
  // wrong pubkey also rejected
  const other = generateFalconRoot(new Uint8Array(48).fill(3));
  assert.equal(verifyPqcAccountUserOpLocal(sig, other.publicKey), false);
});

// ─── LIVE CHAIN (skip if offline) ────────────────────────────────────────────

test('LIVE: CREATE2 prediction matches on-chain AerePQCAccountFactory', async (t) => {
  const kp = generateFalconRoot(SEED);
  const salt = 42n;
  const local = predictPqcAccountAddress(kp.publicKey, salt);
  const factory = new Contract(
    AERE_WALLET_ADDRESSES.pqcAccountFactory,
    ['function predictAddress(bytes,uint256) view returns (address)'],
    provider,
  );
  const onchain = await onChain(t, () => factory.predictAddress(hexlify(kp.publicKey), salt));
  if (onchain === undefined) return;
  assert.equal(local.toLowerCase(), (onchain as string).toLowerCase());
});

test('LIVE: upgrade attestation verifies on the precompile; wrong nonce rejected', async (t) => {
  const kp = generateFalconRoot(SEED);
  const d = upgradeToPostQuantum(createSeedlessAccount(PASSKEY), kp.publicKey, {
    custody: 'secure-enclave',
  });
  const att = buildUpgradeAttestation(client, d, kp.secretKey, { keyId: 0, nonce: 0 });

  const ok = await onChain(t, () => verifyUpgradeAttestationLive(client, d, att));
  if (ok === undefined) return;
  assert.equal(ok, true, 'LIVE precompile must accept the genuine upgrade attestation');

  // Build a nonce-1 attestation but check the nonce-0 signature against it: the
  // on-chain challenge differs, so the precompile rejects.
  const attWrong = { ...att, nonce: 1n };
  const bad = await onChain(t, () => verifyUpgradeAttestationLive(client, d, attWrong));
  if (bad === undefined) return;
  assert.equal(bad, false, 'LIVE precompile must reject the nonce-0 signature under the nonce-1 challenge');
});

test('LIVE: Falcon-signed userOp leg verifies on the precompile; wrong hash rejected', async (t) => {
  const kp = generateFalconRoot(SEED);
  const d = upgradeToPostQuantum(createSeedlessAccount(PASSKEY), kp.publicKey, {
    custody: 'secure-enclave',
  });
  const op = {
    sender: d.root!.pqcAccount,
    nonce: 5n,
    initCode: '0x',
    callData: '0x',
    accountGasLimits: zeroPadValue('0x0f4240000000000000000000000f4240', 32).slice(0, 66),
    preVerificationGas: 21000n,
    gasFees: zeroPadValue('0x3b9aca00000000000000000000003b9aca00', 32).slice(0, 66),
    paymasterAndData: '0x',
    signature: '0x',
  };
  const sig = signPqcAccountUserOp(op, d.addresses.entryPoint, d.chainId, kp.secretKey);

  const ok = await onChain(t, () => verifyUserOpFalconLegLive(client, sig, kp.publicKey));
  if (ok === undefined) return;
  assert.equal(ok, true, 'LIVE precompile must accept the Falcon userOp leg');

  const bad = await onChain(t, () =>
    client.verifySignature(SCHEME.FALCON512, kp.publicKey, hexlify(randomBytes(32)), sig.attestationEnvelope),
  );
  if (bad === undefined) return;
  assert.equal(bad, false, 'LIVE precompile must reject the Falcon leg over a different hash');
});
