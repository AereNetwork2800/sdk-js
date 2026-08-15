// SPDX-License-Identifier: MIT
//
// Runnable demo:  node sdk-js/src/mpc/demo.ts
//
// 1. Runs a real 2-of-3 Feldman VSS DKG (verifies every dealt share).
// 2. Signs a message with a 2-of-3 threshold signature and recovers the signer
//    address locally to prove it equals the DKG group address.
// 3. Shows that a below-threshold (1 share) combine recovers to the WRONG address.
// 4. Prints the production-signer honesty status.

import { runDkg, verifyShareAgainstCommitments } from "./dkg.js";
import { combineByReconstruction, productionSignerStatus } from "./sign.js";
import { addressFromPubKey64, bytesToBigInt, ecdsaSignDigest, hex } from "./secp.js";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";

function recoverAddr(digest: Uint8Array, sig: Uint8Array): string {
  const r = sig.slice(0, 32);
  const s = sig.slice(32, 64);
  const v = sig[64];
  const recovery = v - 27;
  const rs = new Uint8Array(64);
  rs.set(r, 0);
  rs.set(s, 32);
  const sigObj = secp256k1.Signature.fromCompact(rs).addRecoveryBit(recovery);
  const pub = sigObj.recoverPublicKey(digest).toRawBytes(false).slice(1);
  return addressFromPubKey64(pub);
}

function line(s = "") {
  console.log(s);
}

const N_MEMBERS = 3;
const T = 2;

line("=== AERE threshold-ECDSA reference demo (Feldman VSS DKG + demonstrator signer) ===");
line(`config: t-of-n = ${T}-of-${N_MEMBERS}`);
line("");

// 1) DKG
const dkg = runDkg({ n: N_MEMBERS, t: T });
line("[1] DKG complete. Every dealt share verified against Feldman commitments.");
line(`    group pubkey (64B): ${hex(dkg.groupPubKey64)}`);
line(`    group address     : ${dkg.groupAddress}`);
line(`    shares held by parties (private in real life):`);
for (const sh of dkg.shares) line(`      party ${sh.index}: share=0x${sh.share.toString(16)}`);
// independent re-verification of each share against the AGGREGATE commitments
const allVerify = dkg.shares.every((s) => verifyShareAgainstCommitments(s.index, s.share, dkg.verificationCommitments));
line(`    re-verify all shares vs aggregate commitments: ${allVerify ? "OK" : "FAIL"}`);
line("");

// 2) Threshold sign with parties {1,2}
const msg = "AERE B28 vault withdrawal: 12.5 AERE -> 0xVault, nonce 7";
const digest = keccak_256(new TextEncoder().encode(msg));
line(`[2] Threshold sign with parties {1,2} (t=${T}).`);
line(`    message: "${msg}"`);
line(`    digest : ${hex(digest)}`);
const signers = [dkg.shares[0], dkg.shares[1]];
const { signature } = combineByReconstruction(digest, signers, T);
line(`    signature (r||s||v): ${hex(signature)}`);
const rec = recoverAddr(digest, signature);
line(`    ecrecover -> ${rec}`);
line(`    matches group address: ${rec.toLowerCase() === dkg.groupAddress.toLowerCase() ? "YES (verifies on-chain)" : "NO"}`);
line("");

// 2b) A different valid quorum {1,3} must recover to the SAME group address.
const signers2 = [dkg.shares[0], dkg.shares[2]];
const sig2 = combineByReconstruction(digest, signers2, T).signature;
const rec2 = recoverAddr(digest, sig2);
line(`[2b] Different quorum {1,3} -> ${rec2}  (same group key: ${rec2.toLowerCase() === dkg.groupAddress.toLowerCase() ? "YES" : "NO"})`);
line("");

// 3) Below threshold: 1 share only -> WRONG key -> fails to match group address
line(`[3] Below-threshold attempt with only party {1} (need t=${T}).`);
const bad = combineByReconstruction(digest, [dkg.shares[0]], T);
const badAddr = recoverAddr(digest, bad.signature);
line(`    ecrecover -> ${badAddr}`);
line(`    matches group address: ${badAddr.toLowerCase() === dkg.groupAddress.toLowerCase() ? "YES (BUG!)" : "NO (correctly rejected on-chain)"}`);
line("");

// 4) honest production status
const st = productionSignerStatus();
line("[4] Production non-reconstructing signer (GG20/DKLs) implemented here: " + st.implementedHere);
line("    reason: " + st.reason);
for (const o of st.auditedOptions) line(`      - ${o.name} (${o.language}): ${o.note}`);
line("");
line("=== demo done ===");
