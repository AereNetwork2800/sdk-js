// Tests for AereAgentActionReceiptClient — PQC-anchored AI provenance.
//
// OFFLINE only: AereAgentActionReceipt is not yet in the mainnet address book, so there
// is no live deployment to read. These tests pin the client's local digest derivation to
// a KAT captured directly from the Solidity contract's receiptDigest() view (deployed on
// the hardhat network at a deterministic address / chainId), and check that a session-key
// signature over that digest recovers to the session address exactly as the contract's
// ecrecover would. Because the Solidity side independently asserts receiptDigest ==
// keccak256(abi.encode(...)) (see contracts test/AereAgentActionReceipt.test.js
// "digest preimage"), matching this KAT proves the SDK encoding agrees with the contract.
//
// Run: npm run build && node --test dist/test/*.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getAddress, keccak256, toUtf8Bytes, computeAddress, recoverAddress } from 'ethers';
import {
  AereAgentActionReceiptClient, RECEIPT_DOMAIN,
} from '../pqc/AereAgentActionReceiptClient.js';

// ── Frozen KAT captured live from the AereAgentActionReceipt.receiptDigest view ──
// (hardhat network: first-deployment address 0x5FbD…0aa3, chainId 31337).
const KAT = {
  address: getAddress('0x5FbDB2315678afecb367f032d93F642f64180aa3'),
  chainId: 31337,
  agentId: 3n,
  sessionId: 5n,
  outputHash: '0x504366b090b0e2cbbb1a975cbe2558c789b418620876d3589df989a5dc6628af',
  scope: '0xd7a36943e51c07dfcfbaad7cf952d78d3d3ea8aede2622c66f0736c7a6fdae94',
  nonce: 7n,
  digest: '0x74f799f1d9d48b67aa4f0f87deb4795cf27ca9806b70a12dd54bcae8517be6eb',
};

function client() {
  // A ContractRunner is only needed for on-chain calls; digest derivation is local.
  return new AereAgentActionReceiptClient({} as never, { address: KAT.address, chainId: KAT.chainId });
}

test('OFFLINE: RECEIPT_DOMAIN matches its keccak256 preimage', () => {
  assert.equal(RECEIPT_DOMAIN, '0x600b1d777068fcfab8cf4103f2893f284e53c2bfb7ea423be179f47fcfd46c4a');
  assert.equal(RECEIPT_DOMAIN, keccak256(toUtf8Bytes('AereAgentActionReceipt.v1.receipt')));
});

test('OFFLINE: deriveReceiptDigest matches the frozen on-chain KAT', () => {
  const c = client();
  const local = c.deriveReceiptDigest(KAT.agentId, KAT.sessionId, KAT.outputHash, KAT.scope, KAT.nonce);
  assert.equal(local, KAT.digest);
});

test('OFFLINE: static bondKeyOf mirrors bytes32(rootKeyId)', () => {
  assert.equal(
    AereAgentActionReceiptClient.bondKeyOf(7),
    '0x0000000000000000000000000000000000000000000000000000000000000007',
  );
  assert.equal(
    AereAgentActionReceiptClient.bondKeyOf(0),
    '0x0000000000000000000000000000000000000000000000000000000000000000',
  );
});

test('OFFLINE: buildReceiptSignature signs the receipt digest and recovers to the session address', () => {
  const c = client();
  const sessionPriv = '0x' + '11'.repeat(32);
  const sessionAddr = computeAddress(sessionPriv);

  const built = c.buildReceiptSignature(
    KAT.agentId, KAT.sessionId, KAT.outputHash, KAT.scope, KAT.nonce, sessionPriv,
  );
  assert.equal(built.digest, KAT.digest, 'signature is over the receipt digest');
  assert.equal(built.nonce, KAT.nonce);

  // The contract recovers the raw digest with ecrecover (no personal-message prefix).
  const recovered = recoverAddress(built.digest, built.signature);
  assert.equal(getAddress(recovered), getAddress(sessionAddr), 'signature must recover to the session key');

  // 65-byte sig, v in {27,28} for the contract _recover guard.
  assert.equal((built.signature.length - 2) / 2, 65);
  const v = parseInt(built.signature.slice(-2), 16);
  assert.ok(v === 27 || v === 28, 'v must be 27 or 28');
});

test('OFFLINE: a tampered output hash yields a different digest (tamper-evident)', () => {
  const c = client();
  const tamperedOutput = keccak256(toUtf8Bytes('a different output'));
  const digest2 = c.deriveReceiptDigest(KAT.agentId, KAT.sessionId, tamperedOutput, KAT.scope, KAT.nonce);
  assert.notEqual(digest2, KAT.digest, 'changing the output hash must change the signed digest');
});

test('OFFLINE: constructor requires an explicit address', () => {
  assert.throws(
    () => new AereAgentActionReceiptClient({} as never, { address: '' }),
    /explicit `address` is required/,
  );
});
