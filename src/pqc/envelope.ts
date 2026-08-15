// Envelope builders for AerePQCAttestation (chain 2800).
//
// Pure, dependency-free byte assembly. These functions convert a scheme-native
// signature into the exact `signature` bytes that AerePQCAttestation.attest() /
// verifySignature() expect, and back. They contain NO crypto — signing lives in
// schemes.ts. Every builder asserts the lengths/headers the live contract (and
// the native precompiles behind it) require, so a malformed envelope fails here
// rather than silently on-chain.
//
// Envelope shapes the contract expects (from the AerePQCAttestation NatSpec):
//   Falcon-512  (1): signature = nonce(40) || esig,  esig = 0x29 || compressedSig
//   Falcon-1024 (2): signature = nonce(40) || esig,  esig = 0x2A || compressedSig
//   ML-DSA-44   (3): signature = sig, exactly 2420 bytes (raw FIPS-204 sig)
//   SLH-DSA-128s(4): signature = sig, exactly 7856 bytes (raw FIPS-205 sig)
//
// The precompiles behind Falcon use the exact same compressed-signature body
// that @noble/post-quantum emits; the only transform is the 1-byte header. The
// noble DETACHED Falcon signature is `0x30|logn || nonce(40) || compressedSig`,
// so we swap the leading `0x30|logn` header for the contract's `0x20|logn` esig
// header and drop it behind the nonce.

/** Numeric scheme ids used by AerePQCAttestation. */
export const SCHEME = {
  FALCON512: 1,
  FALCON1024: 2,
  MLDSA44: 3,
  SLHDSA128S: 4,
} as const;

export type SchemeId = (typeof SCHEME)[keyof typeof SCHEME];

/** Fixed byte lengths per scheme (public key + raw signature). */
export const LENGTHS = {
  falcon512: { pubKey: 897, pkHeader: 0x09, logn: 9 },
  falcon1024: { pubKey: 1793, pkHeader: 0x0a, logn: 10 },
  mldsa44: { pubKey: 1312, signature: 2420 },
  slhdsa128s: { pubKey: 32, signature: 7856 },
} as const;

/** Falcon randomized-hash nonce (salt) length, always 40 bytes. */
export const FALCON_NONCE_LEN = 40;

/** noble detached Falcon header byte: 0x30 | logn (0x39 for 512, 0x3A for 1024). */
export function falconDetachedHeader(scheme: SchemeId): number {
  if (scheme === SCHEME.FALCON512) return 0x30 | LENGTHS.falcon512.logn;
  if (scheme === SCHEME.FALCON1024) return 0x30 | LENGTHS.falcon1024.logn;
  throw new Error(`envelope: not a Falcon scheme: ${scheme}`);
}

/** Contract esig header byte: 0x20 | logn (0x29 for 512, 0x2A for 1024). */
export function falconEsigHeader(scheme: SchemeId): number {
  if (scheme === SCHEME.FALCON512) return 0x20 | LENGTHS.falcon512.logn;
  if (scheme === SCHEME.FALCON1024) return 0x20 | LENGTHS.falcon1024.logn;
  throw new Error(`envelope: not a Falcon scheme: ${scheme}`);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/**
 * Convert a noble DETACHED Falcon signature into the contract signature envelope.
 *   detached  = (0x30|logn) || nonce(40) || compressedSig
 *   envelope  = nonce(40)   || (0x20|logn) || compressedSig
 */
export function falconDetachedToEnvelope(detached: Uint8Array, scheme: SchemeId): Uint8Array {
  const hdr = falconDetachedHeader(scheme);
  if (detached.length <= 1 + FALCON_NONCE_LEN) {
    throw new Error(`envelope: falcon detached signature too short (${detached.length})`);
  }
  if (detached[0] !== hdr) {
    throw new Error(
      `envelope: falcon detached header 0x${detached[0].toString(16)} != expected 0x${hdr.toString(16)}`,
    );
  }
  const nonce = detached.subarray(1, 1 + FALCON_NONCE_LEN);
  const compressed = detached.subarray(1 + FALCON_NONCE_LEN);
  const esig = concat(Uint8Array.of(falconEsigHeader(scheme)), compressed);
  return concat(nonce, esig);
}

/**
 * Inverse of {@link falconDetachedToEnvelope}: recover the noble detached
 * signature from a contract envelope (for local verification).
 *   envelope = nonce(40) || (0x20|logn) || compressedSig
 *   detached = (0x30|logn) || nonce(40) || compressedSig
 */
export function falconEnvelopeToDetached(envelope: Uint8Array, scheme: SchemeId): Uint8Array {
  const esigHdr = falconEsigHeader(scheme);
  if (envelope.length <= FALCON_NONCE_LEN + 1) {
    throw new Error(`envelope: falcon envelope too short (${envelope.length})`);
  }
  if (envelope[FALCON_NONCE_LEN] !== esigHdr) {
    throw new Error(
      `envelope: falcon esig header 0x${envelope[FALCON_NONCE_LEN].toString(16)} != expected 0x${esigHdr.toString(16)}`,
    );
  }
  const nonce = envelope.subarray(0, FALCON_NONCE_LEN);
  const compressed = envelope.subarray(FALCON_NONCE_LEN + 1);
  return concat(Uint8Array.of(falconDetachedHeader(scheme)), nonce, compressed);
}

/** ML-DSA-44 envelope is the raw 2420-byte FIPS-204 signature. Asserts length. */
export function mldsaEnvelope(sig: Uint8Array): Uint8Array {
  if (sig.length !== LENGTHS.mldsa44.signature) {
    throw new Error(`envelope: ML-DSA-44 signature must be ${LENGTHS.mldsa44.signature} bytes, got ${sig.length}`);
  }
  return sig;
}

/** SLH-DSA-128s envelope is the raw 7856-byte FIPS-205 signature. Asserts length. */
export function slhdsaEnvelope(sig: Uint8Array): Uint8Array {
  if (sig.length !== LENGTHS.slhdsa128s.signature) {
    throw new Error(`envelope: SLH-DSA-128s signature must be ${LENGTHS.slhdsa128s.signature} bytes, got ${sig.length}`);
  }
  return sig;
}

/** Assert a public key has the length (and, for Falcon, the header byte) its scheme requires. */
export function assertPubKey(scheme: SchemeId, pubKey: Uint8Array): void {
  switch (scheme) {
    case SCHEME.FALCON512:
      if (pubKey.length !== LENGTHS.falcon512.pubKey || pubKey[0] !== LENGTHS.falcon512.pkHeader) {
        throw new Error(`envelope: Falcon-512 pubKey must be ${LENGTHS.falcon512.pubKey} bytes with header 0x09`);
      }
      return;
    case SCHEME.FALCON1024:
      if (pubKey.length !== LENGTHS.falcon1024.pubKey || pubKey[0] !== LENGTHS.falcon1024.pkHeader) {
        throw new Error(`envelope: Falcon-1024 pubKey must be ${LENGTHS.falcon1024.pubKey} bytes with header 0x0A`);
      }
      return;
    case SCHEME.MLDSA44:
      if (pubKey.length !== LENGTHS.mldsa44.pubKey) {
        throw new Error(`envelope: ML-DSA-44 pubKey must be ${LENGTHS.mldsa44.pubKey} bytes, got ${pubKey.length}`);
      }
      return;
    case SCHEME.SLHDSA128S:
      if (pubKey.length !== LENGTHS.slhdsa128s.pubKey) {
        throw new Error(`envelope: SLH-DSA-128s pubKey must be ${LENGTHS.slhdsa128s.pubKey} bytes, got ${pubKey.length}`);
      }
      return;
    default:
      throw new Error(`envelope: unknown scheme ${scheme}`);
  }
}
