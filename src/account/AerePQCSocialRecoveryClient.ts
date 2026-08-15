// SPDX-License-Identifier: MIT
//
// AerePQCSocialRecoveryClient — orchestration client for AerePQCSocialRecoveryModule, the
// quantum-durable M-of-N recovery module for AereModularAccount (ERC-7579 executor / module type 2).
//
// Where SocialRecoveryClient recovers via ECDSA guardian ADDRESSES, this client recovers via
// POST-QUANTUM guardian KEYS: each guardian is a NIST PQC public key registered (with proof-of-
// possession) in AerePQCKeyRegistry, and a recovery is authorized by >= threshold DISTINCT
// guardians each PQC-signing a domain-separated challenge that binds (account, newOwner, round,
// chainid, module). This client derives that challenge byte-for-byte like the contract, produces
// each guardian's authorizing leg from their PQC secret key (reusing the audited pqc envelope path
// in ../pqc/schemes), encodes the leg array, and submits scheduleRecovery / executeRecovery /
// cancelRecovery. It never holds a key and never signs beyond the key material the caller supplies.
//
// The challenge derivation is cross-checked against the deployed contract in the repo's hardhat
// suite (test/AerePQCSocialRecoveryModule.test.js, "SDK challenge derivation matches the contract")
// so SDK<->contract parity is proven, not assumed.

import {
  Contract,
  AbiCoder,
  keccak256,
  toUtf8Bytes,
  getBytes,
  hexlify,
  type Signer,
  type Provider,
  type ContractTransactionResponse,
} from 'ethers';
import { signInternal, type SchemeId } from '../pqc/schemes.js';

const coder = AbiCoder.defaultAbiCoder();

/** Domain separator — MUST match AerePQCSocialRecoveryModule.RECOVERY_DOMAIN exactly. */
export const RECOVERY_DOMAIN = keccak256(toUtf8Bytes('AerePQCSocialRecoveryModule.v1.recovery'));

/** Default AERE chain id. */
export const AERE_CHAIN_ID = 2800n;

/** 48-hour recovery timelock (AerePQCSocialRecoveryModule.RECOVERY_DELAY). */
export const RECOVERY_DELAY_SECONDS = 48 * 3600;

export const AERE_PQC_SOCIAL_RECOVERY_ABI = [
  'function registry() view returns (address)',
  'function RECOVERY_DELAY() view returns (uint256)',
  'function thresholdOf(address account) view returns (uint256)',
  'function recoveryNonce(address account) view returns (uint256)',
  'function isGuardianKey(address account, uint256 keyId) view returns (bool)',
  'function guardianKeysOf(address account) view returns (uint256[])',
  'function guardianCount(address account) view returns (uint256)',
  'function committee(address account) view returns (uint256 threshold, uint256 size, uint256 round, bool pending)',
  'function activeRecovery(address account) view returns (address newOwner, uint64 executeAfter, uint256 round, bool active)',
  'function recoveryChallenge(address account, address newOwner, uint256 round) view returns (bytes32)',
  'function currentRecoveryChallenge(address account, address newOwner) view returns (bytes32)',
  'function isModuleType(uint256 moduleTypeId) pure returns (bool)',
  'function name() pure returns (string)',
  // guardian configuration — msg.sender MUST be the smart account being protected
  'function onInstall(bytes data)',
  'function onUninstall(bytes data)',
  'function addGuardianKey(uint256 keyId)',
  'function removeGuardianKey(uint256 keyId)',
  'function setThreshold(uint256 threshold)',
  // recovery flow
  'function scheduleRecovery(address account, address newOwner, tuple(uint8 guardianIndex, bytes signature)[] legs) returns (uint256 round)',
  'function executeRecovery(address account)',
  'function cancelRecovery(address account)',
] as const;

/** ERC-7579 module type id for an executor module (AerePQCSocialRecoveryModule is type 2). */
export const MODULE_TYPE_EXECUTOR = 2n;

/** One authorizing leg: which guardian (index into the account's guardian keyId array) and that
 *  guardian's PQC signature envelope over the recovery challenge. */
export interface Leg {
  guardianIndex: number;
  signature: string; // 0x-hex envelope in the guardian scheme's on-chain encoding
}

/** A guardian's signing material for producing a leg off-chain. `guardianIndex` is the position of
 *  this guardian's keyId in the account's guardian array; `scheme` must match the registered key. */
export interface GuardianKey {
  guardianIndex: number;
  scheme: SchemeId;
  secretKey: Uint8Array;
}

/** A pending recovery, as read from activeRecovery(account). */
export interface PendingRecovery {
  newOwner: string;
  executeAfter: number; // unix seconds; earliest time executeRecovery succeeds
  round: bigint;
  active: boolean;
}

// ── pure challenge derivation (mirrors the contract) ─────────────────────────

/** The exact 32-byte challenge each guardian must PQC-sign to authorize replacing `account`'s root
 *  owner with `newOwner` at `round`. Mirrors AerePQCSocialRecoveryModule.recoveryChallenge:
 *  keccak256(abi.encode(RECOVERY_DOMAIN, chainId, module, account, newOwner, round)). */
export function recoveryChallenge(
  module: string,
  account: string,
  newOwner: string,
  round: bigint,
  chainId: bigint = AERE_CHAIN_ID,
): string {
  return keccak256(
    coder.encode(
      ['bytes32', 'uint256', 'address', 'address', 'address', 'uint256'],
      [RECOVERY_DOMAIN, chainId, module, account, newOwner, round],
    ),
  );
}

// ── guardian committee install data ──────────────────────────────────────────

/** ABI-encode the ERC-7579 `onInstall` initData for AerePQCSocialRecoveryModule:
 *  abi.encode(uint256[] guardianKeyIds, uint256 threshold). Each keyId must be a distinct,
 *  currently ACTIVE AerePQCKeyRegistry key NOT owned by the account itself. This is the exact
 *  `data` the account passes to the module's onInstall (directly, or as the initData of an
 *  ERC-7579 installModule(2, module, initData)). */
export function encodeGuardianInstallData(guardianKeyIds: Array<bigint | number>, threshold: bigint | number): string {
  return coder.encode(['uint256[]', 'uint256'], [guardianKeyIds.map((k) => BigInt(k)), BigInt(threshold)]);
}

// ── leg production + encoding ────────────────────────────────────────────────

/** Produce one guardian's authorizing leg by PQC-signing `challenge` with their secret key. The
 *  envelope is exactly what the on-chain registry precompile verifies (via the audited pqc path). */
export function signRecoveryLeg(guardian: GuardianKey, challenge: string): Leg {
  const sig = signInternal(guardian.scheme, getBytes(challenge), guardian.secretKey);
  return { guardianIndex: guardian.guardianIndex, signature: hexlify(sig) };
}

/** ABI-encode the leg tuple array for scheduleRecovery. */
export function encodeLegs(legs: Leg[]): Array<[number, string]> {
  return legs.map((l) => [l.guardianIndex, l.signature]);
}

// ── client ───────────────────────────────────────────────────────────────────

export class AerePQCSocialRecoveryClient {
  readonly contract: Contract;
  readonly moduleAddress: string;
  private readonly chainId: bigint;

  constructor(moduleAddress: string, runner: Signer | Provider, chainId: bigint = AERE_CHAIN_ID) {
    this.moduleAddress = moduleAddress;
    this.contract = new Contract(moduleAddress, AERE_PQC_SOCIAL_RECOVERY_ABI, runner);
    this.chainId = chainId;
  }

  // ---- reads ----------------------------------------------------------------

  async committee(account: string): Promise<{ threshold: bigint; size: bigint; round: bigint; pending: boolean }> {
    const [threshold, size, round, pending] = await this.contract.committee(account);
    return { threshold, size, round, pending };
  }

  async recoveryNonce(account: string): Promise<bigint> {
    return this.contract.recoveryNonce(account);
  }

  async guardianKeysOf(account: string): Promise<bigint[]> {
    return this.contract.guardianKeysOf(account);
  }

  async thresholdOf(account: string): Promise<bigint> {
    return this.contract.thresholdOf(account);
  }

  async guardianCount(account: string): Promise<bigint> {
    return this.contract.guardianCount(account);
  }

  async isGuardianKey(account: string, keyId: bigint | number): Promise<boolean> {
    return this.contract.isGuardianKey(account, keyId);
  }

  /** The AerePQCKeyRegistry this module verifies guardian keys against. */
  async registry(): Promise<string> {
    return this.contract.registry();
  }

  // ---- guardian committee configuration (calldata; msg.sender must be the account) ----

  /** Calldata for the account to INSTALL its guardian committee in one call:
   *  onInstall(abi.encode(guardianKeyIds, threshold)). The account sends this to the module
   *  (msg.sender == the protected account), typically via its own execute() / installModule(). */
  encodeOnInstall(guardianKeyIds: Array<bigint | number>, threshold: bigint | number): string {
    return this.contract.interface.encodeFunctionData('onInstall', [encodeGuardianInstallData(guardianKeyIds, threshold)]);
  }

  /** Calldata for the account to add one more guardian key to its committee. */
  encodeAddGuardianKey(keyId: bigint | number): string {
    return this.contract.interface.encodeFunctionData('addGuardianKey', [BigInt(keyId)]);
  }

  /** Calldata for the account to drop a guardian key from its committee. */
  encodeRemoveGuardianKey(keyId: bigint | number): string {
    return this.contract.interface.encodeFunctionData('removeGuardianKey', [BigInt(keyId)]);
  }

  /** Calldata for the account to change its M-of-N threshold. */
  encodeSetThreshold(threshold: bigint | number): string {
    return this.contract.interface.encodeFunctionData('setThreshold', [BigInt(threshold)]);
  }

  /** Calldata for scheduleRecovery (any relayer may broadcast; the PQC legs are the authorization). */
  encodeScheduleRecovery(account: string, newOwner: string, legs: Leg[]): string {
    return this.contract.interface.encodeFunctionData('scheduleRecovery', [account, newOwner, encodeLegs(legs)]);
  }

  /** Calldata for executeRecovery once the 48h timelock elapses (permissionless). */
  encodeExecuteRecovery(account: string): string {
    return this.contract.interface.encodeFunctionData('executeRecovery', [account]);
  }

  /** Calldata for cancelRecovery (current root owner or the account itself only). */
  encodeCancelRecovery(account: string): string {
    return this.contract.interface.encodeFunctionData('cancelRecovery', [account]);
  }

  async getActiveRecovery(account: string): Promise<PendingRecovery> {
    const [newOwner, executeAfter, round, active] = await this.contract.activeRecovery(account);
    return { newOwner, executeAfter: Number(executeAfter), round, active };
  }

  /** Locally derive the recovery challenge for `newOwner` at the account's CURRENT round. */
  async currentChallenge(account: string, newOwner: string): Promise<{ round: bigint; challenge: string }> {
    const round = await this.recoveryNonce(account);
    return { round, challenge: recoveryChallenge(this.moduleAddress, account, newOwner, round, this.chainId) };
  }

  // ---- leg building ---------------------------------------------------------

  /** Build the authorizing legs for `newOwner` from the supplied guardian keys, signing the
   *  challenge for the account's current round (or an explicit `round`). */
  async buildLegs(
    account: string,
    newOwner: string,
    guardians: GuardianKey[],
    round?: bigint,
  ): Promise<Leg[]> {
    const r = round ?? (await this.recoveryNonce(account));
    const challenge = recoveryChallenge(this.moduleAddress, account, newOwner, r, this.chainId);
    return guardians.map((g) => signRecoveryLeg(g, challenge));
  }

  // ---- writes ---------------------------------------------------------------

  /** High-level: derive the current-round challenge, sign a leg with each supplied guardian key,
   *  and submit scheduleRecovery. Permissionless — any relayer can send this; the PQC legs are the
   *  authorization. Arms the owner swap for RECOVERY_DELAY seconds later. */
  async authorizeAndSchedule(
    account: string,
    newOwner: string,
    guardians: GuardianKey[],
  ): Promise<ContractTransactionResponse> {
    const legs = await this.buildLegs(account, newOwner, guardians);
    return this.contract.scheduleRecovery(account, newOwner, encodeLegs(legs));
  }

  /** Submit a pre-built leg array (e.g. legs collected from guardians out of band). */
  async scheduleRecovery(
    account: string,
    newOwner: string,
    legs: Leg[],
  ): Promise<ContractTransactionResponse> {
    return this.contract.scheduleRecovery(account, newOwner, encodeLegs(legs));
  }

  /** Execute a scheduled recovery once the 48h timelock elapses (permissionless). */
  async executeRecovery(account: string): Promise<ContractTransactionResponse> {
    return this.contract.executeRecovery(account);
  }

  /** Cancel a pending recovery (current root owner or the account itself only). */
  async cancelRecovery(account: string): Promise<ContractTransactionResponse> {
    return this.contract.cancelRecovery(account);
  }
}
