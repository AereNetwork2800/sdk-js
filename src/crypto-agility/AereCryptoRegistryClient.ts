// AereCryptoRegistryClient — ethers v6 wrapper over AereCryptoRegistry (chain 2800).
//
// AereCryptoRegistry (0xaE6fC596bb3eCcbf5c5D02D67B0Ef065b3Afbaa5) is AERE's
// cryptographic-agility registry over the five live native precompiles
// (Falcon-512/1024, ML-DSA-44, SLH-DSA-128s, SHAKE256). It maps a governed
// algorithmId -> { verifier, wire-format, status, gas, successor } so a consumer
// integrates against ONE stable surface and follows scheme deprecations /
// successors WITHOUT redeploying, by routing through resolveActive.
//
// This client exposes the fail-closed view surface (verify / resolveActive /
// getAlgorithm / status queries / precompileFor) plus the owner-only write
// methods (addAlgorithm / setStatus / setSuccessor / seedLiveSchemes), which
// take a Signer.

import {
  Contract, getBytes, hexlify,
  type ContractRunner, type Signer, type BytesLike, type ContractTransactionResponse,
} from 'ethers';
import { AERE_MAINNET } from '../addresses.js';

/** Minimal inline ABI — only the AereCryptoRegistry surface this client uses. */
export const AERE_CRYPTO_REGISTRY_ABI = [
  // views
  'function verify(uint256 algorithmId, bytes pubKey, bytes32 messageHash, bytes signature) view returns (bool)',
  'function resolveActive(uint256 algorithmId) view returns (uint256)',
  'function getAlgorithm(uint256 id) view returns (tuple(string name, uint8 scheme, address verifier, uint16 pubKeyLen, uint32 sigLen, uint8 esigHeader, uint8 status, uint256 gasEstimate, uint256 successorId, uint64 addedBlock, bool isSignature))',
  'function algorithmCount() view returns (uint256)',
  'function statusOf(uint256 id) view returns (uint8)',
  'function isActive(uint256 id) view returns (bool)',
  'function isUsable(uint256 id) view returns (bool)',
  'function precompileFor(uint8 scheme) view returns (address)',
  'function seeded() view returns (bool)',
  'function owner() view returns (address)',
  // owner writes
  'function addAlgorithm(string name, uint8 scheme, address verifier, uint16 pubKeyLen, uint32 sigLen, uint8 esigHeader, uint256 gasEstimate, bool isSignature) returns (uint256 id)',
  'function setStatus(uint256 id, uint8 newStatus)',
  'function setSuccessor(uint256 id, uint256 successorId)',
  'function seedLiveSchemes()',
  // events
  'event AlgorithmAdded(uint256 indexed id, uint8 indexed scheme, address indexed verifier, string name, bool isSignature)',
  'event StatusChanged(uint256 indexed id, uint8 oldStatus, uint8 newStatus)',
  'event SuccessorSet(uint256 indexed id, uint256 indexed successorId)',
] as const;

/**
 * Lifecycle status of a registered algorithm (mirrors AereCryptoRegistry.Status).
 * UNKNOWN=0 (never registered), ACTIVE=1 (recommended, verify runs),
 * DEPRECATED=2 (still verifies legacy sigs but not usable for new work),
 * REVOKED=3 (verify always false; terminal).
 */
export enum CryptoStatus {
  UNKNOWN = 0,
  ACTIVE = 1,
  DEPRECATED = 2,
  REVOKED = 3,
}

/** A decoded algorithm row. */
export interface AlgorithmRow {
  name: string;
  scheme: number;
  verifier: string;
  pubKeyLen: number;
  sigLen: number;
  esigHeader: number;
  status: CryptoStatus;
  gasEstimate: bigint;
  successorId: bigint;
  addedBlock: bigint;
  isSignature: boolean;
}

export interface AereCryptoRegistryClientOptions {
  /** AereCryptoRegistry address. Default: AERE_MAINNET mainnet deployment. */
  address?: string;
}

function toBytes(v: BytesLike): Uint8Array {
  return v instanceof Uint8Array ? v : getBytes(v);
}

export class AereCryptoRegistryClient {
  readonly address: string;
  readonly contract: Contract;

  constructor(runner: ContractRunner, opts: AereCryptoRegistryClientOptions = {}) {
    this.address = opts.address ?? AERE_MAINNET.AereCryptoRegistry;
    this.contract = new Contract(this.address, AERE_CRYPTO_REGISTRY_ABI, runner);
  }

  // ---- views -----------------------------------------------------------------

  /**
   * Verify a signature under `algorithmId` via the routed verifier. FAIL-CLOSED:
   * returns false (never throws) for an unknown id, a hash-only row, an
   * UNKNOWN/REVOKED status, or malformed lengths. A DEPRECATED row still verifies
   * (legacy) — check {@link isUsable} before adopting a scheme for new work.
   */
  async verify(
    algorithmId: bigint | number,
    pubKey: BytesLike,
    messageHash: BytesLike,
    signature: BytesLike,
  ): Promise<boolean> {
    return this.contract.verify(
      algorithmId,
      hexlify(toBytes(pubKey)),
      hexlify(toBytes(messageHash)),
      hexlify(toBytes(signature)),
    );
  }

  /**
   * Follow the successor chain from `algorithmId` to the first ACTIVE row and
   * return its id. Reverts on a dead-end (NoActiveSuccessor) or a cycle
   * (SuccessorCycle) — those are genuine registry conditions, not network errors.
   */
  async resolveActive(algorithmId: bigint | number): Promise<bigint> {
    return this.contract.resolveActive(algorithmId);
  }

  /** Read a full algorithm row. Reverts (UnknownAlgorithm) on an unregistered id. */
  async getAlgorithm(id: bigint | number): Promise<AlgorithmRow> {
    const r = await this.contract.getAlgorithm(id);
    return {
      name: r.name,
      scheme: Number(r.scheme),
      verifier: r.verifier,
      pubKeyLen: Number(r.pubKeyLen),
      sigLen: Number(r.sigLen),
      esigHeader: Number(r.esigHeader),
      status: Number(r.status) as CryptoStatus,
      gasEstimate: r.gasEstimate,
      successorId: r.successorId,
      addedBlock: r.addedBlock,
      isSignature: r.isSignature,
    };
  }

  /** Number of registered algorithms. Ids run 1..algorithmCount(). */
  async algorithmCount(): Promise<bigint> {
    return this.contract.algorithmCount();
  }

  /** Lifecycle status of `id` (UNKNOWN for a never-registered id). */
  async statusOf(id: bigint | number): Promise<CryptoStatus> {
    return Number(await this.contract.statusOf(id)) as CryptoStatus;
  }

  /** True iff `id` exists and is ACTIVE. */
  async isActive(id: bigint | number): Promise<boolean> {
    return this.contract.isActive(id);
  }

  /** True iff `id` is a signature scheme that is safe to adopt for NEW work (ACTIVE). */
  async isUsable(id: bigint | number): Promise<boolean> {
    return this.contract.isUsable(id);
  }

  /**
   * The verifier currently routing an ACTIVE algorithm for `scheme`
   * (1=Falcon-512, 2=Falcon-1024, 3=ML-DSA-44, 4=SLH-DSA-128s, 5=SHAKE256).
   * Reverts (UnknownScheme) if no ACTIVE row serves that scheme.
   */
  async precompileFor(scheme: number): Promise<string> {
    return this.contract.precompileFor(scheme);
  }

  /** Whether the one-shot seedLiveSchemes() has already run. */
  async seeded(): Promise<boolean> {
    return this.contract.seeded();
  }

  /** The current owner (deployer now; Timelock later, founder-signed). */
  async owner(): Promise<string> {
    return this.contract.owner();
  }

  // ---- writes (require a Signer runner, owner-gated on-chain) -----------------

  /** Register a new algorithm row (owner only). The row is created ACTIVE. */
  async addAlgorithm(
    signer: Signer,
    args: {
      name: string;
      scheme: number;
      verifier: string;
      pubKeyLen: number;
      sigLen: number;
      esigHeader: number;
      gasEstimate: bigint | number;
      isSignature: boolean;
    },
  ): Promise<ContractTransactionResponse> {
    const c = this.contract.connect(signer) as Contract;
    return c.addAlgorithm(
      args.name, args.scheme, args.verifier, args.pubKeyLen, args.sigLen,
      args.esigHeader, args.gasEstimate, args.isSignature,
    );
  }

  /** Change an algorithm's lifecycle status (owner only). REVOKED is terminal. */
  async setStatus(signer: Signer, id: bigint | number, newStatus: CryptoStatus): Promise<ContractTransactionResponse> {
    const c = this.contract.connect(signer) as Contract;
    return c.setStatus(id, newStatus);
  }

  /** Point `id`'s successor at `successorId` (owner only). */
  async setSuccessor(signer: Signer, id: bigint | number, successorId: bigint | number): Promise<ContractTransactionResponse> {
    const c = this.contract.connect(signer) as Contract;
    return c.setSuccessor(id, successorId);
  }

  /** Seed the five live chain-2800 schemes (owner only, one-shot). */
  async seedLiveSchemes(signer: Signer): Promise<ContractTransactionResponse> {
    const c = this.contract.connect(signer) as Contract;
    return c.seedLiveSchemes();
  }
}
