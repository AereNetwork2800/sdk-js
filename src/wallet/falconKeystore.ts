// Client-side Falcon-512 key generation + encryption for the seedless PQC wallet.
//
// The Falcon quantum-durable ROOT key is generated on the client (never on a
// server) and, in the RECOMMENDED 'client-encrypted' custody mode, persisted ONLY
// as an AES-256-GCM ciphertext unlocked by a user passphrase via PBKDF2-SHA256.
// This is what makes the quantum-lock co-owner PORTABLE without a seed phrase:
// the encrypted blob alone (plus the passphrase) restores the root on any device.
//
// Crypto is WebCrypto (globalThis.crypto.subtle) — zero extra dependencies,
// identical in modern Node (>=20) and browsers. Falcon keygen is the audited
// @noble/post-quantum implementation already used across the PQC SDK.

import { falcon512 } from '@noble/post-quantum/falcon.js';
import { hexlify, getBytes, type BytesLike } from 'ethers';
import { SCHEME } from '../pqc/index.js';
import { LENGTHS } from '../pqc/index.js';
import {
  WALLET_DESCRIPTOR_VERSION,
  type EncryptedFalconKey,
  type FalconKeypair,
} from './types.js';

/** Default PBKDF2 work factor. 600k SHA-256 iterations (OWASP 2023 floor). */
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;

function subtle(): SubtleCrypto {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c || !c.subtle) {
    throw new Error('falconKeystore: WebCrypto (globalThis.crypto.subtle) is unavailable in this runtime');
  }
  return c.subtle;
}

function randomBytes(n: number): Uint8Array {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (!c || !c.getRandomValues) throw new Error('falconKeystore: no CSPRNG (crypto.getRandomValues)');
  return c.getRandomValues(new Uint8Array(n));
}

/** Copy any Uint8Array into a fresh, plain-ArrayBuffer-backed buffer for WebCrypto. */
function toArrayBuffer(u: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(u.byteLength);
  new Uint8Array(ab).set(u);
  return ab;
}

/**
 * Generate a fresh Falcon-512 keypair for a wallet root. Optionally deterministic
 * from a 48-byte seed (test vectors only — production keys use the CSPRNG).
 */
export function generateFalconRoot(seed?: Uint8Array): FalconKeypair {
  const kp = falcon512.keygen(seed);
  if (kp.publicKey.length !== LENGTHS.falcon512.pubKey || kp.publicKey[0] !== LENGTHS.falcon512.pkHeader) {
    throw new Error('falconKeystore: generated Falcon-512 pubkey has an unexpected shape');
  }
  return { scheme: SCHEME.FALCON512, publicKey: kp.publicKey, secretKey: kp.secretKey };
}

async function deriveAesKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await subtle().importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return subtle().deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export interface EncryptOptions {
  iterations?: number;
}

/**
 * Client-side-encrypt a Falcon-512 secret key under `passphrase`. The public key
 * is stored in the clear (it is public); the secret key is only ever persisted as
 * the returned ciphertext. Reversible only by {@link decryptFalconSecretKey} with
 * the same passphrase.
 */
export async function encryptFalconSecretKey(
  keypair: FalconKeypair,
  passphrase: string,
  opts: EncryptOptions = {},
): Promise<EncryptedFalconKey> {
  if (!passphrase || passphrase.length < 8) {
    throw new Error('falconKeystore: passphrase must be at least 8 characters');
  }
  const iterations = opts.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveAesKey(passphrase, salt, iterations);
  const ct = new Uint8Array(
    await subtle().encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, key, toArrayBuffer(keypair.secretKey)),
  );
  return {
    version: WALLET_DESCRIPTOR_VERSION,
    scheme: keypair.scheme,
    publicKey: hexlify(keypair.publicKey),
    kdf: 'PBKDF2-SHA256',
    kdfSalt: hexlify(salt),
    kdfIterations: iterations,
    cipher: 'AES-256-GCM',
    iv: hexlify(iv),
    ciphertext: hexlify(ct),
  };
}

/**
 * Decrypt a {@link EncryptedFalconKey} back into a usable {@link FalconKeypair}.
 * Throws on a wrong passphrase or tampered ciphertext (GCM auth-tag failure).
 */
export async function decryptFalconSecretKey(
  enc: EncryptedFalconKey,
  passphrase: string,
): Promise<FalconKeypair> {
  if (enc.kdf !== 'PBKDF2-SHA256' || enc.cipher !== 'AES-256-GCM') {
    throw new Error(`falconKeystore: unsupported kdf/cipher (${enc.kdf}/${enc.cipher})`);
  }
  const salt = getBytes(enc.kdfSalt);
  const iv = getBytes(enc.iv);
  const key = await deriveAesKey(passphrase, salt, enc.kdfIterations);
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(
      await subtle().decrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, key, toArrayBuffer(getBytes(enc.ciphertext))),
    );
  } catch {
    throw new Error('falconKeystore: decryption failed (wrong passphrase or corrupted key blob)');
  }
  return { scheme: enc.scheme, publicKey: getBytes(enc.publicKey), secretKey: plain };
}

/** Convenience: hex the public key of a keypair for descriptors / on-chain calls. */
export function falconPubKeyHex(kp: FalconKeypair | { publicKey: BytesLike }): string {
  return hexlify(getBytes(kp.publicKey));
}
