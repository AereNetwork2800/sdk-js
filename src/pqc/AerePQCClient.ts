// AerePQCClient — ethers v6 wrapper over AerePQCAttestation (chain 2800).
//
// AerePQCAttestation (0x465d9E3b476BF98Aa1393079e240Db5D2a9bEA6A) turns AERE's
// LIVE native post-quantum precompiles (0x0AE1 Falcon-512 / 0x0AE2 Falcon-1024 /
// 0x0AE3 ML-DSA-44 / 0x0AE4 SLH-DSA-128s) into a usable primitive: register a
// NIST PQC public key, then record attestations whose validity rests on a real
// post-quantum signature verified on-chain by the matching precompile.
//
// This client is the missing SIGNING surface: keygen + internal-interface signing
// (schemes.ts) + envelope building (envelope.ts) wired to the contract's methods,
// including a one-call signAndAttest() that reads the per-key nonce, derives the
// challenge, signs it, and submits attest().

import {
  Contract, keccak256, toUtf8Bytes, AbiCoder, getBytes, hexlify,
  type ContractRunner, type Signer, type BytesLike, type ContractTransactionResponse,
} from 'ethers';
import { AERE_MAINNET } from '../addresses.js';
import { SCHEME, type SchemeId, keygen, signInternal, verifyLocal } from './schemes.js';

/** Minimal inline ABI — only the AerePQCAttestation surface this client uses. */
export const AERE_PQC_ATTESTATION_ABI = [
  'function registerKey(uint8 scheme, bytes pubKey) returns (uint256 keyId)',
  'function attest(uint256 keyId, bytes32 messageHash, bytes signature)',
  'function verifySignature(uint8 scheme, bytes pubKey, bytes32 messageHash, bytes signature) view returns (bool)',
  'function attestChallenge(uint256 keyId, uint64 nonce, bytes32 messageHash) view returns (bytes32)',
  'function attestationId(uint256 keyId, uint64 nonce) pure returns (bytes32)',
  'function nonceOf(uint256 keyId) view returns (uint64)',
  'function keyCount() view returns (uint256)',
  'function getKey(uint256 keyId) view returns (address owner, uint8 scheme, uint64 nonce, bytes pubKey)',
  'function getAttestation(uint256 keyId, uint64 nonce) view returns (bool exists, bytes32 messageHash, bytes32 challenge, uint256 blockNumber)',
  'function isValidAttestation(uint256 keyId, uint64 nonce, bytes32 messageHash) view returns (bool)',
  'function precompileFor(uint8 scheme) pure returns (address)',
  'function attestationCount() view returns (uint256)',
  'event KeyRegistered(uint256 indexed keyId, address indexed owner, uint8 indexed scheme, uint256 pubKeyLen)',
  'event Attested(uint256 indexed keyId, uint8 indexed scheme, uint64 indexed nonce, bytes32 messageHash, bytes32 challenge, uint256 blockNumber)',
] as const;

/** keccak256("AerePQCAttestation.v1.challenge") — the challenge domain separator. */
export const CHALLENGE_DOMAIN = keccak256(toUtf8Bytes('AerePQCAttestation.v1.challenge'));

export interface AerePQCClientOptions {
  /** AerePQCAttestation address. Default: AERE_MAINNET mainnet deployment. */
  address?: string;
  /** Chain id used in the challenge derivation. Default: 2800. */
  chainId?: number;
}

export interface RegisteredKey {
  owner: string;
  scheme: number;
  nonce: bigint;
  pubKey: Uint8Array;
}

export interface AttestationRecord {
  exists: boolean;
  messageHash: string;
  challenge: string;
  blockNumber: bigint;
}

export interface SignAndAttestResult {
  tx: ContractTransactionResponse;
  keyId: bigint;
  nonce: bigint;
  messageHash: string;
  challenge: string;
  signature: Uint8Array;
}

function toBytes(v: BytesLike): Uint8Array {
  return v instanceof Uint8Array ? v : getBytes(v);
}

function bytes32(v: BytesLike): string {
  const b = toBytes(v);
  if (b.length !== 32) throw new Error(`AerePQCClient: expected 32-byte value, got ${b.length}`);
  return hexlify(b);
}

export class AerePQCClient {
  readonly address: string;
  readonly chainId: number;
  readonly contract: Contract;
  private readonly runner: ContractRunner;

  constructor(runner: ContractRunner, opts: AerePQCClientOptions = {}) {
    this.runner = runner;
    this.address = opts.address ?? AERE_MAINNET.AerePQCAttestation;
    this.chainId = opts.chainId ?? AERE_MAINNET.chainId;
    this.contract = new Contract(this.address, AERE_PQC_ATTESTATION_ABI, runner);
  }

  // ---- keygen / signing helpers (re-exported for convenience) ----------------

  /** Generate a keypair for a scheme (1=Falcon-512, 2=Falcon-1024, 3=ML-DSA-44, 4=SLH-DSA-128s). */
  static keygen(scheme: SchemeId, seed?: Uint8Array) {
    return keygen(scheme, seed);
  }
  /** Sign a 32-byte message with the scheme's internal interface; returns the contract envelope. */
  static sign(scheme: SchemeId, message: BytesLike, secretKey: Uint8Array): Uint8Array {
    return signInternal(scheme, toBytes(message), secretKey);
  }
  /** Off-chain mirror of the precompile check. */
  static verifyLocal(scheme: SchemeId, message: BytesLike, signature: Uint8Array, publicKey: Uint8Array): boolean {
    return verifyLocal(scheme, toBytes(message), signature, publicKey);
  }

  // ---- challenge derivation --------------------------------------------------

  /**
   * Local mirror of AerePQCAttestation.attestChallenge:
   *   keccak256(abi.encode(CHALLENGE_DOMAIN, chainid, address(this), keyId, nonce, messageHash))
   * Proven byte-identical to the on-chain view. Use `attestChallenge` to cross-check on-chain.
   */
  deriveChallenge(keyId: bigint | number, nonce: bigint | number, messageHash: BytesLike): string {
    const enc = AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'uint256', 'address', 'uint256', 'uint64', 'bytes32'],
      [CHALLENGE_DOMAIN, this.chainId, this.address, keyId, nonce, bytes32(messageHash)],
    );
    return keccak256(enc);
  }

  // ---- views -----------------------------------------------------------------

  /** Free PQC verify via the live precompile. Returns true iff the precompile accepts. */
  async verifySignature(scheme: SchemeId, pubKey: BytesLike, messageHash: BytesLike, signature: BytesLike): Promise<boolean> {
    return this.contract.verifySignature(scheme, hexlify(toBytes(pubKey)), bytes32(messageHash), hexlify(toBytes(signature)));
  }

  /**
   * Verify a Falcon-512 signature over an ARBITRARY-length message directly via the
   * live AereFalcon512Verifier (0x4E8e...D8fFC). Unlike the attestation path (which
   * takes a bytes32 messageHash), this accepts messages longer than 32 bytes, so it
   * mirrors the AerePQCAccount domain-separated spend check (message = domain||hash,
   * 64 bytes). Read-only.
   */
  async verifyFalconRaw(pubKey: BytesLike, message: BytesLike, nonce: BytesLike, compSig: BytesLike): Promise<boolean> {
    const verifier = new Contract(
      AERE_MAINNET.AereFalcon512Verifier,
      ['function verify(bytes pk, bytes message, bytes nonce, bytes compSig) view returns (bool)'],
      this.runner,
    );
    return verifier.verify(
      hexlify(toBytes(pubKey)),
      hexlify(toBytes(message)),
      hexlify(toBytes(nonce)),
      hexlify(toBytes(compSig)),
    );
  }

  /** On-chain challenge for (keyId, nonce, messageHash). */
  async attestChallenge(keyId: bigint | number, nonce: bigint | number, messageHash: BytesLike): Promise<string> {
    return this.contract.attestChallenge(keyId, nonce, bytes32(messageHash));
  }

  /** Deterministic id for the attestation recorded by (keyId, nonce). */
  async attestationId(keyId: bigint | number, nonce: bigint | number): Promise<string> {
    return this.contract.attestationId(keyId, nonce);
  }

  /** Current (next unused) per-key nonce. */
  async nonceOf(keyId: bigint | number): Promise<bigint> {
    return this.contract.nonceOf(keyId);
  }

  /** Number of registered keys (keyIds run 0..keyCount-1). */
  async keyCount(): Promise<bigint> {
    return this.contract.keyCount();
  }

  /** Total attestations recorded across all keys. */
  async attestationCount(): Promise<bigint> {
    return this.contract.attestationCount();
  }

  /** Read a registered key. */
  async getKey(keyId: bigint | number): Promise<RegisteredKey> {
    const [owner, scheme, nonce, pubKey] = await this.contract.getKey(keyId);
    return { owner, scheme: Number(scheme), nonce, pubKey: getBytes(pubKey) };
  }

  /** Read a recorded attestation by (keyId, nonce). */
  async getAttestation(keyId: bigint | number, nonce: bigint | number): Promise<AttestationRecord> {
    const [exists, messageHash, challenge, blockNumber] = await this.contract.getAttestation(keyId, nonce);
    return { exists, messageHash, challenge, blockNumber };
  }

  /** True iff the attestation at (keyId, nonce) exists and committed to `messageHash`. */
  async isValidAttestation(keyId: bigint | number, nonce: bigint | number, messageHash: BytesLike): Promise<boolean> {
    return this.contract.isValidAttestation(keyId, nonce, bytes32(messageHash));
  }

  /** The live precompile address for a scheme. */
  async precompileFor(scheme: SchemeId): Promise<string> {
    return this.contract.precompileFor(scheme);
  }

  // ---- writes (require a Signer runner) --------------------------------------

  /** Register a PQC public key; returns the sent transaction (keyId is emitted / equals prior keyCount). */
  async registerKey(scheme: SchemeId, pubKey: BytesLike): Promise<ContractTransactionResponse> {
    return this.contract.registerKey(scheme, hexlify(toBytes(pubKey)));
  }

  /** Record an attestation with a pre-built signature envelope over the current challenge. */
  async attest(keyId: bigint | number, messageHash: BytesLike, signature: BytesLike): Promise<ContractTransactionResponse> {
    return this.contract.attest(keyId, bytes32(messageHash), hexlify(toBytes(signature)));
  }

  /**
   * High-level: read the key's current nonce, derive the challenge, sign it with
   * the scheme's internal interface, build the envelope, and submit attest().
   *
   * `signer` funds the gas (any account may relay; authorship is the PQC signature
   * alone). `secretKey` never leaves this process.
   */
  async signAndAttest(
    signer: Signer,
    keyId: bigint | number,
    messageHash: BytesLike,
    secretKey: Uint8Array,
    scheme: SchemeId,
  ): Promise<SignAndAttestResult> {
    const msg = bytes32(messageHash);
    const nonce = await this.nonceOf(keyId);
    const challenge = this.deriveChallenge(keyId, nonce, msg);
    const signature = signInternal(scheme, getBytes(challenge), secretKey);
    const withSigner = this.contract.connect(signer) as Contract;
    const tx: ContractTransactionResponse = await withSigner.attest(keyId, msg, hexlify(signature));
    return { tx, keyId: BigInt(keyId), nonce, messageHash: msg, challenge, signature };
  }
}
