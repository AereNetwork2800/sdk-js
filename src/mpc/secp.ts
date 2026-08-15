// SPDX-License-Identifier: MIT
//
// Low-level secp256k1 helpers shared by the threshold-ECDSA DKG and signer.
// Thin, dependency-light wrapper over @noble/curves (audited, maintained) so the
// threshold logic reads clearly. Nothing here is AERE-specific; it is standard
// secp256k1 + Ethereum address derivation.

import { secp256k1 } from "@noble/curves/secp256k1";
import { mod, invert } from "@noble/curves/abstract/modular";
import { keccak_256 } from "@noble/hashes/sha3";

export const N: bigint = secp256k1.CURVE.n; // group order
export const N_HALF: bigint = N >> 1n;
export const Point = secp256k1.ProjectivePoint;
export type PointT = InstanceType<typeof Point>;

/** A uniformly random non-zero scalar in [1, N-1]. */
export function randScalar(): bigint {
  // randomPrivateKey() already returns a valid, in-range secp256k1 scalar.
  return bytesToBigInt(secp256k1.utils.randomPrivateKey());
}

export function modN(x: bigint): bigint {
  return mod(x, N);
}

export function invModN(x: bigint): bigint {
  return invert(mod(x, N), N);
}

export function bytesToBigInt(b: Uint8Array): bigint {
  let x = 0n;
  for (const byte of b) x = (x << 8n) | BigInt(byte);
  return x;
}

export function bigIntTo32(x: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let v = mod(x, 1n << 256n);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function hex(b: Uint8Array): string {
  return "0x" + Buffer.from(b).toString("hex");
}

export function fromHex(s: string): Uint8Array {
  return Uint8Array.from(Buffer.from(s.replace(/^0x/, ""), "hex"));
}

/** 64-byte uncompressed public key (x||y, no 0x04 prefix) for a point. */
export function pointToPubKey64(P: PointT): Uint8Array {
  return P.toRawBytes(false).slice(1); // drop 0x04
}

/** Ethereum address (0x + 40 hex) from a point's group public key. */
export function pointToAddress(P: PointT): string {
  const h = keccak_256(pointToPubKey64(P));
  return "0x" + Buffer.from(h.slice(12)).toString("hex");
}

export function addressFromPubKey64(pub64: Uint8Array): string {
  const h = keccak_256(pub64);
  return "0x" + Buffer.from(h.slice(12)).toString("hex");
}

/**
 * Deterministic-free ECDSA sign of a 32-byte digest by a scalar private key,
 * returned as an Ethereum (r,s,v) 65-byte signature with s in the LOWER half and
 * v in {27,28}. This is an ordinary ECDSA signature; a threshold signature has the
 * exact same shape (see the threshold signer for how the same (r,s,v) is produced
 * collaboratively). `k` may be supplied to make signing deterministic in tests.
 */
export function ecdsaSignDigest(digest: Uint8Array, priv: bigint, k?: bigint): Uint8Array {
  const z = mod(bytesToBigInt(digest), N);
  for (let attempt = 0; attempt < 64; attempt++) {
    const kk = k ?? randScalar();
    const R = Point.BASE.multiply(kk);
    const Raff = R.toAffine();
    const r = mod(Raff.x, N);
    if (r === 0n) {
      if (k) throw new Error("bad supplied k (r=0)");
      continue;
    }
    let s = modN(invModN(kk) * modN(z + r * modN(priv)));
    if (s === 0n) {
      if (k) throw new Error("bad supplied k (s=0)");
      continue;
    }
    // recovery id parity from R.y; flip when we normalize s to low-half.
    let recovery = (Number(Raff.y & 1n) & 1) | (r !== Raff.x ? 2 : 0);
    if (s > N_HALF) {
      s = N - s;
      recovery ^= 1;
    }
    const sig = new Uint8Array(65);
    sig.set(bigIntTo32(r), 0);
    sig.set(bigIntTo32(s), 32);
    sig[64] = 27 + (recovery & 1);
    return sig;
  }
  throw new Error("ecdsa sign failed to find r,s");
}
