// SPDX-License-Identifier: MIT
//
// Feldman Verifiable Secret Sharing (VSS) Distributed Key Generation for t-of-n
// threshold secp256k1. This is the GENUINE, non-custodial part of the stack:
//
//   * Every party i acts as a dealer: it samples a random degree-(t-1) polynomial
//     f_i with constant term a_i0 (its secret contribution), publishes Feldman
//     commitments C_i,k = a_i,k * G, and privately sends f_i(j) to every party j.
//   * Each party j verifies each received share against the dealer's commitments:
//         f_i(j) * G  ==  sum_k C_i,k * j^k
//     A cheating dealer is caught here (the check fails).
//   * The group secret is x = sum_i a_i0 (the sum of all constant terms). NO party
//     ever learns x: each party only sums the shares it received into x_j = sum_i f_i(j),
//     which is that party's Shamir share of x on a degree-(t-1) polynomial.
//   * The group public key is X = x*G = sum_i C_i,0, computable from PUBLIC commitments
//     alone, so everyone agrees on X without anyone holding x.
//
// This module SIMULATES all n parties in one process to produce a reproducible demo
// and test vectors. In a real deployment each party runs its own dealer step and only
// its own share leaves the process; the math is identical. The security boundary of
// this reference lib is the SIGNING step (see sign.ts), not the DKG.

import { N, Point, type PointT, modN, invModN, randScalar, pointToPubKey64, pointToAddress } from "./secp.js";

export interface DkgConfig {
  n: number; // total members
  t: number; // threshold (>=t signers required to sign)
}

export interface PartyShare {
  index: number; // participant index i, 1..n (evaluation point, never 0)
  share: bigint; // x_i = f(i), the party's Shamir share of the group secret
}

export interface DkgResult {
  n: number;
  t: number;
  groupPoint: PointT; // X = x*G
  groupPubKey64: Uint8Array; // 64-byte x||y
  groupAddress: string; // ecrecover target used by AereThresholdRegistry
  verificationCommitments: PointT[]; // aggregate commitments C_k = sum_i a_i,k * G, k=0..t-1
  shares: PartyShare[]; // one Shamir share per party (kept private in real life)
}

/** Evaluate polynomial (given coeffs a0..a_{t-1}) at x, mod N. */
function evalPoly(coeffs: bigint[], x: bigint): bigint {
  let acc = 0n;
  let xp = 1n;
  for (const a of coeffs) {
    acc = modN(acc + a * xp);
    xp = modN(xp * x);
  }
  return acc;
}

/** Verify a Shamir share against Feldman commitments C_k: share*G == sum_k C_k * i^k. */
export function verifyShareAgainstCommitments(index: number, share: bigint, commitments: PointT[]): boolean {
  const s = modN(share);
  const lhs = s === 0n ? Point.ZERO : Point.BASE.multiply(s); // share*G
  // rhs = sum_k C_k * i^k  (i in 1..n, so i^k mod N is always in 1..N-1)
  let rhs: PointT = Point.ZERO;
  let ip = 1n;
  const i = BigInt(index);
  for (const Ck of commitments) {
    rhs = rhs.add(Ck.multiply(ip)); // ip is never 0 for our indices
    ip = modN(ip * i);
  }
  return lhs.equals(rhs);
}

/**
 * Run a full t-of-n Feldman VSS DKG simulating all n parties.
 * Returns the group key plus each party's private Shamir share, and verifies every
 * dealt share against its dealer's commitments (throws if any dealer cheated).
 */
export function runDkg(cfg: DkgConfig): DkgResult {
  const { n, t } = cfg;
  if (!(t >= 1 && t <= n && n >= 1 && n <= 255)) throw new Error("require 1<=t<=n<=255");

  // Each party i (0..n-1) samples a degree-(t-1) polynomial: t coefficients.
  const polys: bigint[][] = [];
  const commitmentsPerParty: PointT[][] = [];
  for (let i = 0; i < n; i++) {
    const coeffs: bigint[] = [];
    for (let k = 0; k < t; k++) coeffs.push(randScalar());
    polys.push(coeffs);
    commitmentsPerParty.push(coeffs.map((a) => Point.BASE.multiply(a)));
  }

  // Deal + verify: party j receives f_i(j) from every dealer i and checks it.
  for (let dealer = 0; dealer < n; dealer++) {
    for (let j = 1; j <= n; j++) {
      const sh = evalPoly(polys[dealer], BigInt(j));
      if (!verifyShareAgainstCommitments(j, sh, commitmentsPerParty[dealer])) {
        throw new Error(`Feldman VSS check failed: dealer ${dealer} share to party ${j}`);
      }
    }
  }

  // Aggregate: party j's group share x_j = sum_i f_i(j).
  const shares: PartyShare[] = [];
  for (let j = 1; j <= n; j++) {
    let xj = 0n;
    for (let dealer = 0; dealer < n; dealer++) xj = modN(xj + evalPoly(polys[dealer], BigInt(j)));
    shares.push({ index: j, share: xj });
  }

  // Aggregate commitments C_k = sum_i C_i,k. Group key X = C_0.
  const aggCommit: PointT[] = [];
  for (let k = 0; k < t; k++) {
    let acc: PointT | null = null;
    for (let i = 0; i < n; i++) acc = acc === null ? commitmentsPerParty[i][k] : acc.add(commitmentsPerParty[i][k]);
    aggCommit.push(acc!);
  }
  const groupPoint = aggCommit[0];

  // Sanity: every aggregate share must verify against the AGGREGATE commitments too.
  for (const s of shares) {
    if (!verifyShareAgainstCommitments(s.index, s.share, aggCommit)) {
      throw new Error(`aggregate share ${s.index} fails aggregate commitments`);
    }
  }

  return {
    n,
    t,
    groupPoint,
    groupPubKey64: pointToPubKey64(groupPoint),
    groupAddress: pointToAddress(groupPoint),
    verificationCommitments: aggCommit,
    shares,
  };
}

/** Lagrange coefficient l_i(0) for participant set `indices`, evaluated at x=0, mod N. */
export function lagrangeAtZero(indices: number[], i: number): bigint {
  let num = 1n;
  let den = 1n;
  const xi = BigInt(i);
  for (const jNum of indices) {
    if (jNum === i) continue;
    const xj = BigInt(jNum);
    num = modN(num * xj);
    den = modN(den * modN(xj - xi));
  }
  // num/den mod N
  return modN(num * invModN(den));
}
