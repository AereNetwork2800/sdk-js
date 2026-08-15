// PQC scheme helpers for AERE's live native verification precompiles (chain 2800).
//
// keygen + internal-interface signing + local verification for each NIST scheme
// AerePQCAttestation supports. Signing is pure JS via @noble/post-quantum 0.6.x
// (audited). Every helper below has been proven, key-and-signature, against the
// LIVE on-chain precompiles: verifySignature(scheme, pubKey, msg, envelope) on
// AerePQCAttestation returns true for a signature produced here (see
// test/pqc-interop.test.ts).
//
// CRITICAL INTEROP NOTES (why this matches the precompiles byte-for-byte):
//  - ML-DSA-44 uses the FIPS-204 INTERNAL interface (ml_dsa44.internal.sign): the
//    32-byte message is fed directly as M', with NO 0x00||len(ctx)||ctx external
//    prefix. The default ml_dsa44.sign (external) would prepend that and NOT match.
//  - SLH-DSA-128s is SLH-DSA-SHA2-128s (SPHINCS+-SHA2-128s-simple), INTERNAL
//    interface (slh_dsa_sha2_128s.internal.sign). The SHAKE variant is rejected by
//    the live precompile (confirmed), so we bind to SHA2 explicitly.
//  - Falcon-512/1024: noble emits the exact compressed-signature body the
//    precompile's BouncyCastle verifier accepts; the only transform is the 1-byte
//    header (0x30|logn detached -> 0x20|logn esig), handled in envelope.ts.

import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { falcon512, falcon1024 } from '@noble/post-quantum/falcon.js';
import {
  SCHEME, type SchemeId, LENGTHS,
  falconDetachedToEnvelope, falconEnvelopeToDetached,
  mldsaEnvelope, slhdsaEnvelope,
} from './envelope.js';

export { SCHEME, LENGTHS, type SchemeId } from './envelope.js';

/** Human-readable NIST name for a scheme id. */
export const SCHEME_NAME: Record<SchemeId, string> = {
  [SCHEME.FALCON512]: 'Falcon-512',
  [SCHEME.FALCON1024]: 'Falcon-1024',
  [SCHEME.MLDSA44]: 'ML-DSA-44',
  [SCHEME.SLHDSA128S]: 'SLH-DSA-SHA2-128s',
};

/** True iff every scheme id below has full pure-JS signing in this SDK. */
export const JS_SIGNABLE: Record<SchemeId, boolean> = {
  [SCHEME.FALCON512]: true,
  [SCHEME.FALCON1024]: true,
  [SCHEME.MLDSA44]: true,
  [SCHEME.SLHDSA128S]: true,
};

export interface PqcKeyPair {
  /** Raw NIST public key for the scheme (pass to registerKey / verifySignature). */
  publicKey: Uint8Array;
  /** Raw NIST secret key (keep private; used only by signInternal). */
  secretKey: Uint8Array;
}

function ensure32(message: Uint8Array): Uint8Array {
  if (message.length !== 32) {
    throw new Error(`pqc: signed message must be exactly 32 bytes, got ${message.length}`);
  }
  return message;
}

/** Generate a fresh keypair for `scheme`. Optionally deterministic from a seed. */
export function keygen(scheme: SchemeId, seed?: Uint8Array): PqcKeyPair {
  switch (scheme) {
    case SCHEME.FALCON512:
      return falcon512.keygen(seed);
    case SCHEME.FALCON1024:
      return falcon1024.keygen(seed);
    case SCHEME.MLDSA44:
      return ml_dsa44.keygen(seed);
    case SCHEME.SLHDSA128S:
      return slh_dsa_sha2_128s.keygen(seed);
    default:
      throw new Error(`pqc: unknown scheme ${scheme}`);
  }
}

/**
 * Sign a 32-byte message with `secretKey` using the scheme's INTERNAL interface
 * and return the exact `signature` envelope AerePQCAttestation.attest() /
 * verifySignature() expect (NOT the raw scheme bytes for Falcon — the envelope).
 *
 * The message is used verbatim as the signed 32 bytes: for verifySignature() this
 * is the messageHash; for attest() this is the per-key challenge (build it with
 * AerePQCClient.deriveChallenge / attestChallenge, then pass it here).
 */
export function signInternal(scheme: SchemeId, message: Uint8Array, secretKey: Uint8Array): Uint8Array {
  const m = ensure32(message);
  switch (scheme) {
    case SCHEME.FALCON512:
      return falconDetachedToEnvelope(falcon512.sign(m, secretKey), SCHEME.FALCON512);
    case SCHEME.FALCON1024:
      return falconDetachedToEnvelope(falcon1024.sign(m, secretKey), SCHEME.FALCON1024);
    case SCHEME.MLDSA44:
      return mldsaEnvelope(ml_dsa44.internal.sign(m, secretKey));
    case SCHEME.SLHDSA128S:
      return slhdsaEnvelope(slh_dsa_sha2_128s.internal.sign(m, secretKey));
    default:
      throw new Error(`pqc: unknown scheme ${scheme}`);
  }
}

/**
 * Verify an envelope locally (off-chain), mirroring what the live precompile does.
 * Useful as a fast pre-check before spending gas on attest(). `signature` is the
 * envelope produced by {@link signInternal}.
 */
export function verifyLocal(
  scheme: SchemeId,
  message: Uint8Array,
  signature: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  const m = ensure32(message);
  try {
    switch (scheme) {
      case SCHEME.FALCON512:
        return falcon512.verify(falconEnvelopeToDetached(signature, SCHEME.FALCON512), m, publicKey);
      case SCHEME.FALCON1024:
        return falcon1024.verify(falconEnvelopeToDetached(signature, SCHEME.FALCON1024), m, publicKey);
      case SCHEME.MLDSA44:
        return ml_dsa44.internal.verify(signature, m, publicKey);
      case SCHEME.SLHDSA128S:
        return slh_dsa_sha2_128s.internal.verify(signature, m, publicKey);
      default:
        throw new Error(`pqc: unknown scheme ${scheme}`);
    }
  } catch {
    return false;
  }
}
