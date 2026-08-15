// SPDX-License-Identifier: MIT
//
// AERE MPC/TSS reference: t-of-n threshold ECDSA (Feldman VSS DKG + demonstrator signer)
// producing signatures verifiable by contracts/mpc/AereThresholdRegistry.sol.
//
// Honest scope, in one line: the DKG is genuinely non-custodial; the SIGNER in this
// reference reconstructs the secret at a combiner (demonstrator/test-vector generator).
// Production non-reconstructing signing (GG20/DKLs) must come from an audited library.
// Threshold PQC (ML-DSA/Falcon) is NOT here and is research-stage. See docs/THRESHOLD_PQC.md.

export * from "./secp.js";
export * from "./dkg.js";
export * from "./sign.js";
// Non-custodial post-quantum t-of-n ERC-4337 account orchestration (contracts/mpc/AereThresholdAccount.sol).
export * from "./AereThresholdAccountClient.js";
