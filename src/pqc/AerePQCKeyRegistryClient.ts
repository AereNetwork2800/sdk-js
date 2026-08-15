// AerePQCKeyRegistryClient — ethers v6 wrapper over AerePQCKeyRegistry (chain 2800).
//
// AerePQCKeyRegistry (0x1eCa3c5ADcBD0b22636D8672b00faC6D89363691) is the
// permissionless registry a wallet / agent / app uses to PUBLISH its post-quantum
// public keys and prove, on-chain, that it holds the matching private key.
// registerKey(scheme, pubKey, signature) stores a key only if `signature` is a
// valid PQC signature by `pubKey` over a contract-bound PROOF-OF-POSSESSION
// challenge, verified in full by AERE's live native precompile.
//
// The PoP challenge preimage is (read straight from the contract):
//   keccak256(abi.encode(
//     POP_DOMAIN, block.chainid, address(this), owner, scheme, keccak256(pubKey), nonce))
//   POP_DOMAIN = keccak256("AerePQCKeyRegistry.v1.pop")
//
// This client wraps the views + writes and adds registerKeyWithPoP(): it reads the
// on-chain identity nonce, derives the challenge locally (cross-checked against the
// contract's popChallenge view), signs it with the src/pqc signer (schemes.signInternal
// + envelope.ts), and submits registerKey. The pqc signing/envelope code is REUSED,
// never reimplemented.

import {
  Contract, keccak256, toUtf8Bytes, AbiCoder, getBytes, hexlify,
  type ContractRunner, type Signer, type BytesLike, type ContractTransactionResponse,
} from 'ethers';
import { AERE_MAINNET } from '../addresses.js';
import { type SchemeId, signInternal } from './schemes.js';
import { assertPubKey } from './envelope.js';

/** Minimal inline ABI — only the AerePQCKeyRegistry surface this client uses. */
export const AERE_PQC_KEY_REGISTRY_ABI = [
  // writes
  'function registerKey(uint8 scheme, bytes pubKey, bytes signature) returns (uint256 keyId)',
  'function rotateKey(uint256 oldKeyId, uint8 newScheme, bytes newPubKey, bytes signature) returns (uint256 newKeyId)',
  'function revokeKey(uint256 keyId)',
  // verification views
  'function verify(uint8 scheme, bytes pubKey, bytes32 message, bytes signature) view returns (bool)',
  'function verifyWithKey(uint256 keyId, bytes32 message, bytes signature) view returns (bool)',
  // challenge views
  'function popChallenge(address owner, uint8 scheme, bytes pubKey, uint64 nonce) view returns (bytes32)',
  'function currentPopChallenge(address owner, uint8 scheme, bytes pubKey) view returns (bytes32)',
  'function identityNonce(address owner) view returns (uint64)',
  // key views
  'function getKey(uint256 keyId) view returns (address owner, uint8 scheme, uint8 status, uint64 registeredBlock, uint256 rotatedFromId, uint256 rotatedToId, bytes pubKey)',
  'function keyCount() view returns (uint256)',
  'function statusOf(uint256 keyId) view returns (uint8)',
  'function isActiveKey(uint256 keyId) view returns (bool)',
  'function schemeOf(uint256 keyId) view returns (uint8)',
  'function ownerOf(uint256 keyId) view returns (address)',
  'function keysOf(address owner) view returns (uint256[])',
  'function precompileFor(uint8 scheme) view returns (address)',
  // events
  'event KeyRegistered(uint256 indexed keyId, address indexed owner, uint8 indexed scheme, uint64 popNonce)',
  'event KeyRotated(uint256 indexed oldKeyId, uint256 indexed newKeyId, address indexed owner)',
  'event KeyRevoked(uint256 indexed keyId, address indexed owner)',
] as const;

/** keccak256("AerePQCKeyRegistry.v1.pop") — the proof-of-possession domain separator. */
export const POP_DOMAIN = keccak256(toUtf8Bytes('AerePQCKeyRegistry.v1.pop'));

/**
 * Key lifecycle status (mirrors AerePQCKeyRegistry STATUS_*).
 * NONE=0 (never registered), ACTIVE=1, ROTATED=2 (superseded), REVOKED=3 (terminal).
 * ACTIVE and ROTATED keys still verify cryptographically; REVOKED never does.
 */
export enum KeyStatus {
  NONE = 0,
  ACTIVE = 1,
  ROTATED = 2,
  REVOKED = 3,
}

export interface AerePQCKeyRegistryClientOptions {
  /** AerePQCKeyRegistry address. Default: AERE_MAINNET mainnet deployment. */
  address?: string;
  /** Chain id used in the local PoP challenge derivation. Default: 2800. */
  chainId?: number;
}

export interface KeyRecord {
  owner: string;
  scheme: number;
  status: KeyStatus;
  registeredBlock: bigint;
  rotatedFromId: bigint;
  rotatedToId: bigint;
  pubKey: Uint8Array;
}

export interface RegisterKeyPoP {
  /** The 32-byte proof-of-possession challenge that was signed. */
  challenge: string;
  /** The identity nonce used to derive the challenge. */
  nonce: bigint;
  /** The PQC proof-of-possession envelope (pass as `signature` to registerKey). */
  signature: Uint8Array;
}

export interface RegisterKeyResult extends RegisterKeyPoP {
  tx: ContractTransactionResponse;
}

function toBytes(v: BytesLike): Uint8Array {
  return v instanceof Uint8Array ? v : getBytes(v);
}

export class AerePQCKeyRegistryClient {
  readonly address: string;
  readonly chainId: number;
  readonly contract: Contract;

  constructor(runner: ContractRunner, opts: AerePQCKeyRegistryClientOptions = {}) {
    this.address = opts.address ?? AERE_MAINNET.AerePQCKeyRegistry;
    this.chainId = opts.chainId ?? AERE_MAINNET.chainId;
    this.contract = new Contract(this.address, AERE_PQC_KEY_REGISTRY_ABI, runner);
  }

  // ---- PoP challenge derivation ---------------------------------------------

  /**
   * Local mirror of AerePQCKeyRegistry._popChallenge:
   *   keccak256(abi.encode(POP_DOMAIN, chainid, address(this), owner, scheme, keccak256(pubKey), nonce))
   * Proven byte-identical to the on-chain popChallenge view (see the live/offline
   * tests). Use {@link popChallenge} to cross-check on-chain.
   */
  derivePopChallenge(owner: string, scheme: SchemeId, pubKey: BytesLike, nonce: bigint | number): string {
    const pubKeyHash = keccak256(hexlify(toBytes(pubKey)));
    const enc = AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'uint256', 'address', 'address', 'uint8', 'bytes32', 'uint64'],
      [POP_DOMAIN, this.chainId, this.address, owner, scheme, pubKeyHash, nonce],
    );
    return keccak256(enc);
  }

  /** On-chain PoP challenge for (owner, scheme, pubKey) at an explicit nonce. */
  async popChallenge(owner: string, scheme: SchemeId, pubKey: BytesLike, nonce: bigint | number): Promise<string> {
    return this.contract.popChallenge(owner, scheme, hexlify(toBytes(pubKey)), nonce);
  }

  /** On-chain PoP challenge for `owner` to register `pubKey` right now (current nonce). */
  async currentPopChallenge(owner: string, scheme: SchemeId, pubKey: BytesLike): Promise<string> {
    return this.contract.currentPopChallenge(owner, scheme, hexlify(toBytes(pubKey)));
  }

  /** The current per-identity registration nonce (advances on each register/rotate). */
  async identityNonce(owner: string): Promise<bigint> {
    return this.contract.identityNonce(owner);
  }

  // ---- verification views ----------------------------------------------------

  /** Stateless PQC verification over a raw 32-byte message. Fail-closed (never reverts). */
  async verify(scheme: SchemeId, pubKey: BytesLike, message: BytesLike, signature: BytesLike): Promise<boolean> {
    return this.contract.verify(scheme, hexlify(toBytes(pubKey)), hexlify(toBytes(message)), hexlify(toBytes(signature)));
  }

  /** Verify a signature with a REGISTERED key. Fail-closed; REVOKED keys never verify. */
  async verifyWithKey(keyId: bigint | number, message: BytesLike, signature: BytesLike): Promise<boolean> {
    return this.contract.verifyWithKey(keyId, hexlify(toBytes(message)), hexlify(toBytes(signature)));
  }

  // ---- key views -------------------------------------------------------------

  /** Number of registered keys (keyIds run 0..keyCount-1). */
  async keyCount(): Promise<bigint> {
    return this.contract.keyCount();
  }

  /** Read a registered key. Reverts (UnknownKey) on an out-of-range keyId. */
  async getKey(keyId: bigint | number): Promise<KeyRecord> {
    const [owner, scheme, status, registeredBlock, rotatedFromId, rotatedToId, pubKey] =
      await this.contract.getKey(keyId);
    return {
      owner,
      scheme: Number(scheme),
      status: Number(status) as KeyStatus,
      registeredBlock,
      rotatedFromId,
      rotatedToId,
      pubKey: getBytes(pubKey),
    };
  }

  /** Lifecycle status of a key (NONE for a never-registered id). */
  async statusOf(keyId: bigint | number): Promise<KeyStatus> {
    return Number(await this.contract.statusOf(keyId)) as KeyStatus;
  }

  /** True iff the key exists and is ACTIVE (current, not rotated/revoked). */
  async isActiveKey(keyId: bigint | number): Promise<boolean> {
    return this.contract.isActiveKey(keyId);
  }

  /** All keyIds ever registered by `owner` (append-only, includes retired). */
  async keysOf(owner: string): Promise<bigint[]> {
    return this.contract.keysOf(owner);
  }

  /** The live precompile address for a scheme. */
  async precompileFor(scheme: SchemeId): Promise<string> {
    return this.contract.precompileFor(scheme);
  }

  // ---- construction path (no tx) --------------------------------------------

  /**
   * Build the proof-of-possession for a registerKey at an explicit nonce, WITHOUT
   * sending a transaction. Asserts the public key's length/header for the scheme,
   * derives the PoP challenge locally, and signs it with the src/pqc signer.
   * Returns the challenge + envelope so a caller can relay registerKey itself, or
   * unit-test the exact bytes registerKey would submit.
   */
  buildRegisterKeyPoP(owner: string, scheme: SchemeId, secretKey: Uint8Array, pubKey: Uint8Array, nonce: bigint | number): RegisterKeyPoP {
    assertPubKey(scheme, pubKey);
    const challenge = this.derivePopChallenge(owner, scheme, pubKey, nonce);
    const signature = signInternal(scheme, getBytes(challenge), secretKey);
    return { challenge, nonce: BigInt(nonce), signature };
  }

  // ---- writes (require a Signer runner) --------------------------------------

  /** Register a pre-signed PQC public key. `signature` must be a valid PoP envelope. */
  async registerKey(scheme: SchemeId, pubKey: BytesLike, signature: BytesLike): Promise<ContractTransactionResponse> {
    return this.contract.registerKey(scheme, hexlify(toBytes(pubKey)), hexlify(toBytes(signature)));
  }

  /** Rotate `oldKeyId` to a fresh successor key (owner only), proving possession of the NEW key. */
  async rotateKey(oldKeyId: bigint | number, newScheme: SchemeId, newPubKey: BytesLike, signature: BytesLike): Promise<ContractTransactionResponse> {
    return this.contract.rotateKey(oldKeyId, newScheme, hexlify(toBytes(newPubKey)), hexlify(toBytes(signature)));
  }

  /** Permanently revoke a key you own (terminal). */
  async revokeKey(keyId: bigint | number): Promise<ContractTransactionResponse> {
    return this.contract.revokeKey(keyId);
  }

  /**
   * High-level: read the signer's current identity nonce on-chain, derive the PoP
   * challenge locally (and cross-check it against the contract's popChallenge view),
   * sign it with the scheme's internal interface (src/pqc), and submit registerKey.
   *
   * `signer` is BOTH the tx sender AND the identity the key binds to — the PoP
   * challenge commits to msg.sender, so the account that pays gas is the owner.
   * `secretKey` never leaves this process.
   *
   * @param verifyChallengeOnChain when true (default) reads popChallenge from the
   *        contract and asserts it equals the locally-derived value before signing,
   *        so a client/contract encoding drift fails fast instead of on-chain.
   */
  async registerKeyWithPoP(
    signer: Signer,
    scheme: SchemeId,
    secretKey: Uint8Array,
    pubKey: Uint8Array,
    verifyChallengeOnChain = true,
  ): Promise<RegisterKeyResult> {
    assertPubKey(scheme, pubKey);
    const owner = await signer.getAddress();
    const nonce = await this.identityNonce(owner);
    const challenge = this.derivePopChallenge(owner, scheme, pubKey, nonce);

    if (verifyChallengeOnChain) {
      const onChain = await this.popChallenge(owner, scheme, pubKey, nonce);
      if (onChain.toLowerCase() !== challenge.toLowerCase()) {
        throw new Error(
          `AerePQCKeyRegistryClient: local PoP challenge ${challenge} != on-chain ${onChain}`,
        );
      }
    }

    const signature = signInternal(scheme, getBytes(challenge), secretKey);
    const c = this.contract.connect(signer) as Contract;
    const tx: ContractTransactionResponse = await c.registerKey(scheme, hexlify(pubKey), hexlify(signature));
    return { tx, challenge, nonce, signature };
  }
}
