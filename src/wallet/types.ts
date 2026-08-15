// Types for the AERE seedless hybrid PQC wallet core (chain 2800).
//
// The wallet fuses two authorities under ONE seedless account descriptor:
//   1. a WebAuthn PASSKEY as the everyday / daily factor (hot secp256k1-routed
//      authority behind the AerePasskeyAccountFactoryV2Fixed / Universal-Login
//      stack) — fast, biometric, phishing-resistant, but CLASSICALLY secure; and
//   2. a NIST Falcon-512 CO-OWNER as the quantum-durable root (an AerePQCAccount,
//      verified end-to-end by the live on-chain AereFalcon512Verifier /
//      AerePQCAttestation precompile).
//
// There is NO seed phrase anywhere. The passkey never leaves the device's
// authenticator; the Falcon private key is protected by one of the CustodyMode
// options below. See docs/PQC-WALLET-DESIGN.md for the full design + the custody
// recommendation flagged for the founder.

import type { SchemeId } from '../pqc/index.js';

/** Envelope format version for descriptors + encrypted-key blobs. */
export const WALLET_DESCRIPTOR_VERSION = 1 as const;

/**
 * How the Falcon-512 quantum-durable ROOT private key is custodied.
 *
 *  - 'client-encrypted' — the Falcon secret key is generated on the client and
 *    stored ONLY as an AES-256-GCM ciphertext, unlocked by a user passphrase via
 *    PBKDF2. Portable across devices, recoverable from the encrypted blob alone,
 *    never touches a server in the clear. This is the RECOMMENDED default (see the
 *    design doc): it makes the quantum-lock co-owner portable without a seed.
 *
 *  - 'secure-enclave' — the Falcon key material is sealed to a device secure
 *    enclave / TPM / StrongBox and never leaves it. Strongest exfiltration
 *    resistance, but NOT portable and NOT recoverable if the device is lost, so it
 *    must be paired with the passkey daily factor + a recovery path.
 *
 *  - 'passkey-wrapped' — the Falcon key is wrapped by a symmetric key derived from
 *    a PRF/largeBlob extension of the passkey authenticator, so "unlock the Falcon
 *    key" == "present the passkey". One factor, best UX, but it collapses the
 *    quantum-durable root's independence into the passkey's availability.
 */
export type CustodyMode = 'client-encrypted' | 'secure-enclave' | 'passkey-wrapped';

/**
 * The everyday / daily authority: a WebAuthn passkey behind a Universal-Login
 * smart account. In production the on-device credential is a P-256 passkey; the
 * on-chain owner word this maps to is the secp256k1/passkey owner the
 * AerePasskeyAccount / Universal-Login account routes to. This descriptor keeps
 * only PUBLIC material — no private key, no seed.
 */
export interface PasskeyDailyFactor {
  type: 'passkey';
  /** WebAuthn credential id (base64url), if known. Public, non-secret. */
  credentialId?: string;
  /**
   * The on-chain owner authority address this passkey maps to (the hot
   * secp256k1 / passkey owner word the Universal-Login account authorizes with).
   */
  authorityAddress: string;
  /** Human label for the device / passkey (e.g. "iPhone Face ID"). */
  label?: string;
}

/** A generated Falcon-512 keypair (raw NIST bytes). Secret key is sensitive. */
export interface FalconKeypair {
  scheme: SchemeId; // always SCHEME.FALCON512 for the wallet root today
  publicKey: Uint8Array; // 897-byte NIST Falcon-512 pubkey (0x09 header)
  secretKey: Uint8Array; // raw NIST secret key — keep private
}

/**
 * A client-side-encrypted Falcon secret key. Fully serializable (all hex /
 * primitive fields), safe to persist or sync: it reveals nothing without the
 * passphrase. Decryptable ONLY by {@link decryptFalconSecretKey}.
 */
export interface EncryptedFalconKey {
  version: typeof WALLET_DESCRIPTOR_VERSION;
  scheme: SchemeId;
  /** 0x-hex of the 897-byte Falcon-512 public key (kept in clear; it is public). */
  publicKey: string;
  /** Key-derivation function; only PBKDF2-SHA256 today. */
  kdf: 'PBKDF2-SHA256';
  /** 0x-hex PBKDF2 salt. */
  kdfSalt: string;
  /** PBKDF2 iteration count. */
  kdfIterations: number;
  /** AEAD cipher; only AES-256-GCM today. */
  cipher: 'AES-256-GCM';
  /** 0x-hex 12-byte GCM IV / nonce. */
  iv: string;
  /** 0x-hex ciphertext (includes the GCM auth tag as produced by WebCrypto). */
  ciphertext: string;
}

/**
 * The Falcon-512 quantum-durable ROOT of an upgraded account: the public key,
 * the counterfactual AerePQCAccount address it owns, its custody mode, and
 * (optionally) the encrypted secret-key blob when custody is 'client-encrypted'.
 */
export interface FalconRoot {
  scheme: SchemeId;
  /** 0x-hex of the 897-byte Falcon-512 public key. */
  publicKey: string;
  /** CREATE2 counterfactual AerePQCAccount address owned solely by this key. */
  pqcAccount: string;
  /** Salt used in the AerePQCAccountFactory CREATE2 derivation. */
  salt: string; // uint256 as decimal string
  custody: CustodyMode;
  /** Present iff custody === 'client-encrypted'. */
  encryptedKey?: EncryptedFalconKey;
}

/** On-chain addresses the wallet binds to (chain 2800 defaults filled in). */
export interface WalletAddresses {
  entryPoint: string;
  passkeyFactory: string;
  pqcAccountFactory: string;
  falconVerifier: string;
  pqcAttestation: string;
  /** keccak256 of the AerePQCAccount creation bytecode (factory constant). */
  pqcAccountInitCodeHash: string;
}

/**
 * The single seedless account descriptor. Before "upgrade to post-quantum" it
 * carries only the passkey daily factor (`root` undefined); after the one-tap
 * upgrade it also carries the Falcon quantum-durable root. Entirely PUBLIC +
 * serializable except for `root.encryptedKey`, which is a ciphertext.
 */
export interface SeedlessAccountDescriptor {
  version: typeof WALLET_DESCRIPTOR_VERSION;
  chainId: number;
  /** Everyday authority — the passkey. Always present. */
  daily: PasskeyDailyFactor;
  /** Quantum-durable root — the Falcon-512 co-owner. Present once upgraded. */
  root?: FalconRoot;
  addresses: WalletAddresses;
  /** True once upgradeToPostQuantum has fused a Falcon root. */
  postQuantum: boolean;
}
