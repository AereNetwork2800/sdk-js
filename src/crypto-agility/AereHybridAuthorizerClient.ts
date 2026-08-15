// AereHybridAuthorizerClient — ethers v6 wrapper over AereHybridAuthorizer (chain 2800).
//
// AereHybridAuthorizer is the CONSUMER that gives AereCryptoRegistry its value: instead
// of pinning a scheme, an account/app authorizes against "whatever scheme is currently
// ACTIVE". Every check first calls registry.resolveActive(id) to follow the successor
// chain to the live ACTIVE row, then verifies through the registry's routed verifier.
//
// The payoff is a ZERO-REDEPLOY migration: when the Foundation retires a scheme on the
// REGISTRY (addAlgorithm(new) -> setSuccessor(old,new) -> setStatus(old, DEPRECATED|
// REVOKED)), every consumer routing through this authorizer starts accepting the NEW
// scheme and rejecting the OLD one on the next block — no code change, no redeploy.
//
// HONEST SCOPE: application-layer authorization only. It does NOT change AERE consensus
// (blocks are still Besu QBFT / classical ECDSA). All PQC verification is delegated to the
// same live native precompiles the registry routes to. Holds no funds.
//
// This client exposes the fail-closed view surface (checkAuthorized / checkAuthorizedFor /
// algorithmFor / resolvedAlgorithmFor / preferredAlgorithmOf / isProofAuthorized), the
// self-service preference write (setPreferredAlgorithm), the owner-only governance writes
// (setDefaultAlgorithm / migrate), and the state-changing authorize / authorizeWithPreferred.

import {
  Contract, getBytes, hexlify,
  type ContractRunner, type Signer, type BytesLike, type ContractTransactionResponse,
} from 'ethers';

/** Minimal inline ABI — only the AereHybridAuthorizer surface this client uses. */
export const AERE_HYBRID_AUTHORIZER_ABI = [
  // immutable / config views
  'function registry() view returns (address)',
  'function owner() view returns (address)',
  'function defaultAlgorithmId() view returns (uint256)',
  // preference views
  'function preferredAlgorithmOf(address account) view returns (uint256)',
  'function algorithmFor(address account) view returns (uint256)',
  'function resolvedAlgorithmFor(address account) view returns (uint256)',
  // authorization views (fail-closed)
  'function checkAuthorized(uint256 algorithmId, bytes pubKey, bytes32 messageHash, bytes signature) view returns (bool)',
  'function checkAuthorizedFor(address account, bytes pubKey, bytes32 messageHash, bytes signature) view returns (bool)',
  'function isProofAuthorized(bytes pubKey, bytes32 messageHash) view returns (bool)',
  // ledger views
  'function authorizationCount() view returns (uint256)',
  'function lastResolvedId() view returns (uint256)',
  'function lastMessageHash() view returns (bytes32)',
  // self-service write
  'function setPreferredAlgorithm(uint256 id)',
  // owner writes
  'function setDefaultAlgorithm(uint256 id)',
  'function migrate(uint256 oldId) returns (uint256 newId)',
  // state-changing authorize
  'function authorize(uint256 algorithmId, bytes pubKey, bytes32 messageHash, bytes signature) returns (uint256 resolvedId)',
  'function authorizeWithPreferred(bytes pubKey, bytes32 messageHash, bytes signature) returns (uint256 resolvedId)',
  // events
  'event DefaultAlgorithmSet(uint256 indexed id)',
  'event DefaultMigrated(uint256 indexed oldId, uint256 indexed newId)',
  'event PreferredAlgorithmSet(address indexed account, uint256 indexed id)',
  'event Authorized(address indexed caller, uint256 indexed requestedId, uint256 indexed resolvedId, bytes32 messageHash)',
] as const;

export interface AereHybridAuthorizerClientOptions {
  /** AereHybridAuthorizer address. Required (no canonical deployment is pinned yet). */
  address: string;
}

function toBytes(v: BytesLike): Uint8Array {
  return v instanceof Uint8Array ? v : getBytes(v);
}

export class AereHybridAuthorizerClient {
  readonly address: string;
  readonly contract: Contract;

  constructor(runner: ContractRunner, opts: AereHybridAuthorizerClientOptions) {
    if (!opts?.address) throw new Error('AereHybridAuthorizerClient: options.address is required');
    this.address = opts.address;
    this.contract = new Contract(this.address, AERE_HYBRID_AUTHORIZER_ABI, runner);
  }

  // ---- config views ----------------------------------------------------------

  /** The AereCryptoRegistry this authorizer routes through. */
  async registry(): Promise<string> {
    return this.contract.registry();
  }

  /** The current owner (deployer now; Timelock later, founder-signed). */
  async owner(): Promise<string> {
    return this.contract.owner();
  }

  /** The app-wide default algorithm id (stable reference; re-resolved on every check). */
  async defaultAlgorithmId(): Promise<bigint> {
    return this.contract.defaultAlgorithmId();
  }

  // ---- preference views ------------------------------------------------------

  /** The raw stored preference for `account` (0 == none / use the app default). */
  async preferredAlgorithmOf(account: string): Promise<bigint> {
    return this.contract.preferredAlgorithmOf(account);
  }

  /** The effective (pre-resolution) algorithm id for `account`: preference if set, else default. */
  async algorithmFor(account: string): Promise<bigint> {
    return this.contract.algorithmFor(account);
  }

  /**
   * The ACTIVE algorithm id `account` currently authorizes under, after walking the
   * successor chain. Reverts (NoActiveSuccessor / SuccessorCycle / UnknownAlgorithm) if
   * the chain has no ACTIVE row — those are genuine registry conditions, not net errors.
   */
  async resolvedAlgorithmFor(account: string): Promise<bigint> {
    return this.contract.resolvedAlgorithmFor(account);
  }

  // ---- authorization views (fail-closed) -------------------------------------

  /**
   * Fail-closed check: is `signature` valid over `messageHash` by `pubKey` under the
   * currently-ACTIVE scheme reachable from `algorithmId`? Returns false (never throws)
   * for an unknown id, a dead-end/cyclic successor chain, a malformed input, or a failed
   * verification. Only an ACTIVE scheme is ever accepted (a REVOKED id is never used).
   */
  async checkAuthorized(
    algorithmId: bigint | number,
    pubKey: BytesLike,
    messageHash: BytesLike,
    signature: BytesLike,
  ): Promise<boolean> {
    return this.contract.checkAuthorized(
      algorithmId, hexlify(toBytes(pubKey)), hexlify(toBytes(messageHash)), hexlify(toBytes(signature)),
    );
  }

  /** Fail-closed check under `account`'s effective algorithm (its preference, else default). */
  async checkAuthorizedFor(
    account: string,
    pubKey: BytesLike,
    messageHash: BytesLike,
    signature: BytesLike,
  ): Promise<boolean> {
    return this.contract.checkAuthorizedFor(
      account, hexlify(toBytes(pubKey)), hexlify(toBytes(messageHash)), hexlify(toBytes(signature)),
    );
  }

  /** Whether (pubKey, messageHash) was ever recorded by a successful authorize(). */
  async isProofAuthorized(pubKey: BytesLike, messageHash: BytesLike): Promise<boolean> {
    return this.contract.isProofAuthorized(hexlify(toBytes(pubKey)), hexlify(toBytes(messageHash)));
  }

  // ---- ledger views ----------------------------------------------------------

  /** Number of successful authorize() calls recorded. */
  async authorizationCount(): Promise<bigint> {
    return this.contract.authorizationCount();
  }

  /** The ACTIVE algorithm id used by the most recent successful authorization. */
  async lastResolvedId(): Promise<bigint> {
    return this.contract.lastResolvedId();
  }

  /** The message hash of the most recent successful authorization. */
  async lastMessageHash(): Promise<string> {
    return this.contract.lastMessageHash();
  }

  // ---- self-service write ----------------------------------------------------

  /**
   * Choose a personal preferred algorithm id for the signer. Pass 0 to clear the
   * preference and fall back to the app default. A non-zero id must resolve to a usable
   * ACTIVE signature scheme. Permissionless (any account, not owner-gated).
   */
  async setPreferredAlgorithm(signer: Signer, id: bigint | number): Promise<ContractTransactionResponse> {
    const c = this.contract.connect(signer) as Contract;
    return c.setPreferredAlgorithm(id);
  }

  // ---- owner writes ----------------------------------------------------------

  /** Set the app-wide default algorithm id (owner only). Must resolve to a usable ACTIVE scheme. */
  async setDefaultAlgorithm(signer: Signer, id: bigint | number): Promise<ContractTransactionResponse> {
    const c = this.contract.connect(signer) as Contract;
    return c.setDefaultAlgorithm(id);
  }

  /**
   * Owner helper: crystallize the app default onto the ACTIVE successor of `oldId` after a
   * registry swap. `oldId` must equal the current default. A no-op if the id is still
   * ACTIVE. Reverts if the chain has no ACTIVE successor.
   */
  async migrate(signer: Signer, oldId: bigint | number): Promise<ContractTransactionResponse> {
    const c = this.contract.connect(signer) as Contract;
    return c.migrate(oldId);
  }

  // ---- state-changing authorize ----------------------------------------------

  /**
   * State-changing authorization under the ACTIVE scheme reachable from `algorithmId`.
   * Reverts if the successor chain has no ACTIVE row (surfacing the registry reason) or
   * AuthorizationFailed if the routed verifier returns false. Records the proof on success.
   */
  async authorize(
    signer: Signer,
    algorithmId: bigint | number,
    pubKey: BytesLike,
    messageHash: BytesLike,
    signature: BytesLike,
  ): Promise<ContractTransactionResponse> {
    const c = this.contract.connect(signer) as Contract;
    return c.authorize(
      algorithmId, hexlify(toBytes(pubKey)), hexlify(toBytes(messageHash)), hexlify(toBytes(signature)),
    );
  }

  /** State-changing authorization under the signer's effective algorithm (preference, else default). */
  async authorizeWithPreferred(
    signer: Signer,
    pubKey: BytesLike,
    messageHash: BytesLike,
    signature: BytesLike,
  ): Promise<ContractTransactionResponse> {
    const c = this.contract.connect(signer) as Contract;
    return c.authorizeWithPreferred(
      hexlify(toBytes(pubKey)), hexlify(toBytes(messageHash)), hexlify(toBytes(signature)),
    );
  }
}
