// SPDX-License-Identifier: MIT
//
// Threshold-ECDSA SIGNING for the AERE reference stack.
//
// =========================== READ THIS, IT IS THE HONEST BOUNDARY ===========================
// The DKG (dkg.ts) is genuinely non-custodial: no party ever holds the group secret x.
// SIGNING standard ECDSA from Shamir shares WITHOUT reconstructing x is the hard part of
// threshold ECDSA, because s = k^{-1}(z + r*x) requires multiplying two independently shared
// secrets (k and x). Doing that securely needs a Multiplicative-to-Additive (MtA) sub-protocol
// with Paillier or OT plus range/consistency ZK proofs (GG18/GG20/CGGMP21) or an OT-based
// approach (DKLs18/DKLs23). Those are ~thousands of lines of audited protocol and are NOT
// reimplemented here.
//
// This reference offers TWO signing functions with DIFFERENT, clearly-stated trust models:
//
//   1. combineByReconstruction(...)  -- DEMONSTRATOR / TEST-VECTOR GENERATOR.
//      A designated combiner collects t shares, Lagrange-interpolates the group secret x at
//      the combiner, and signs a normal ECDSA signature. This TEMPORARILY reconstructs x at
//      ONE machine. It is perfect for: proving the DKG key is correct, generating signatures
//      the on-chain AereThresholdRegistry verifies, and demonstrating the t-of-n threshold
//      (t-1 shares interpolate to the WRONG x and the signature fails). It is NOT the
//      production non-custodial signing path -- do not run it in production custody.
//
//   2. productionSignerStatus()  -- returns the honest "not implemented here" status and the
//      pointer to audited production libraries (see docs/THRESHOLD_PQC.md and the MPC notes).
//
// On-chain, the output of (1) is byte-for-byte identical to a real GG20 threshold signature:
// both are (r,s,v) recovering to the group address. The registry cannot tell them apart, which
// is exactly why the "t participated" guarantee must come from the off-chain protocol, not the
// chain (documented on AereThresholdRegistry).
// ============================================================================================

import { N, N_HALF, Point, modN, invModN, bigIntTo32, bytesToBigInt, ecdsaSignDigest } from "./secp.js";
import { type PartyShare, lagrangeAtZero } from "./dkg.js";

/**
 * DEMONSTRATOR signer. Reconstruct the group secret from t shares (Lagrange at 0) and
 * produce a standard Ethereum ECDSA signature (r,s,v), low-s, over `digest`.
 *
 * @param digest 32-byte message digest (already domain-separated by the caller).
 * @param shares Exactly-or-more-than t PartyShare objects from the same DKG.
 * @param t      The committee threshold.
 * @param k      Optional fixed nonce for deterministic tests.
 * @returns { signature (65 bytes), reconstructedPriv } -- reconstructedPriv is exposed ONLY
 *          because this is a demonstrator; production signing never yields it.
 */
export function combineByReconstruction(
  digest: Uint8Array,
  shares: PartyShare[],
  t: number,
  k?: bigint,
): { signature: Uint8Array; reconstructedPriv: bigint } {
  // Interpolate over EXACTLY the shares provided. With >= t shares from the same DKG this
  // recovers the true group secret; with < t shares it recovers a DIFFERENT value (the
  // "below-threshold" negative case), whose signature will not recover to the group address.
  void t;
  const x = reconstructSecret(shares);
  const signature = ecdsaSignDigest(digest, x, k);
  return { signature, reconstructedPriv: x };
}

/**
 * Reconstruct the group secret from a chosen subset (any size). Used by tests to show that
 * an UNDER-threshold subset interpolates to a different secret than the true t-of-n key.
 */
export function reconstructSecret(shares: PartyShare[]): bigint {
  const indices = shares.map((s) => s.index);
  let x = 0n;
  for (const s of shares) {
    x = modN(x + modN(s.share * lagrangeAtZero(indices, s.index)));
  }
  return x;
}

export interface ProductionSignerStatus {
  implementedHere: false;
  reason: string;
  auditedOptions: { name: string; language: string; note: string }[];
}

export function productionSignerStatus(): ProductionSignerStatus {
  return {
    implementedHere: false,
    reason:
      "Non-reconstructing threshold-ECDSA signing (GG20/CGGMP21 MtA or DKLs23 OT) is a large, " +
      "security-critical protocol and is intentionally not reimplemented in this reference. " +
      "Use an audited library and have this contract verify its (r,s,v) output.",
    auditedOptions: [
      { name: "bnb-chain/tss-lib", language: "Go", note: "GG18/GG20 ECDSA + EdDSA, widely deployed." },
      { name: "ZenGo-X/multi-party-ecdsa", language: "Rust", note: "GG18/GG20; also DKLs in silence-labs forks." },
      { name: "silence-laboratories/dkls23", language: "Rust", note: "DKLs23 OT-based threshold ECDSA (2-round sign)." },
      { name: "taurusgroup/multi-party-sig", language: "Go", note: "CMP/CGGMP21 with identifiable abort." },
    ],
  };
}
