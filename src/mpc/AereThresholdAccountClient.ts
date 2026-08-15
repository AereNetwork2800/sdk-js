// SPDX-License-Identifier: MIT
//
// AereThresholdAccountClient — orchestration client for the on-chain AereThresholdAccount, a
// non-custodial ERC-4337 account owned by a t-of-n POST-QUANTUM committee. This client makes the
// account USABLE: it derives the exact domain-separated challenge the members must PQC-sign
// (mirroring the contract byte-for-byte), produces each member's authorizing leg from their PQC
// key (reusing the audited pqc envelope path), encodes the leg array, and submits either the
// direct self-relay `executeThreshold` call or an ERC-4337 signature blob. It never holds a key
// and never signs on a member's behalf beyond the key material the caller supplies.
//
// The challenge derivations here are cross-checked against the deployed contract in the repo's
// hardhat test (test/AereThresholdAccount.test.js) so SDK<->contract parity is proven, not assumed.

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
import { SCHEME, type SchemeId } from '../pqc/envelope.js';
import { signInternal } from '../pqc/schemes.js';

const coder = AbiCoder.defaultAbiCoder();

/** Domain separators — MUST match AereThresholdAccount.sol exactly. Distinct domains guarantee a
 *  signature made for the UserOp path can never authorize the direct-exec path and vice versa. */
export const USEROP_DOMAIN = keccak256(toUtf8Bytes('AereThresholdAccount.v1.userop'));
export const EXEC_DOMAIN = keccak256(toUtf8Bytes('AereThresholdAccount.v1.exec'));

/** Default AERE chain id. */
export const AERE_CHAIN_ID = 2800n;

export const AERE_THRESHOLD_ACCOUNT_ABI = [
  'function entryPoint() view returns (address)',
  'function committee() view returns (uint8 scheme, uint8 threshold, uint8 size, bytes32 membersHash)',
  'function execNonce() view returns (uint64)',
  'function pubKeyAt(uint8 memberIndex) view returns (bytes)',
  'function userOpChallenge(bytes32 userOpHash) view returns (bytes32)',
  'function execChallenge(uint64 nonce, address target, uint256 value, bytes data) view returns (bytes32)',
  'function executeThreshold(address target, uint256 value, bytes data, tuple(uint8 memberIndex, bytes signature)[] legs) returns (uint64 usedNonce)',
  'function validateUserOp((address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,bytes signature) userOp, bytes32 userOpHash, uint256 missingAccountFunds) returns (uint256)',
] as const;

export const AERE_THRESHOLD_ACCOUNT_FACTORY_ABI = [
  'function createAccount(address entryPoint, uint8 scheme, uint8 threshold, bytes[] pubKeys, bytes32 salt) returns (address account)',
  'function computeAddress(address entryPoint, uint8 scheme, uint8 threshold, bytes[] pubKeys, bytes32 salt) view returns (address account)',
  'event AccountCreated(address indexed account, uint8 scheme, uint8 threshold, uint8 size, bytes32 salt)',
] as const;

/** One authorizing leg: which committee member, and their PQC signature envelope over the challenge. */
export interface Leg {
  memberIndex: number;
  signature: string; // 0x-hex envelope in the scheme's on-chain encoding
}

/** A committee member's signing material for producing a leg off-chain. */
export interface MemberKey {
  memberIndex: number;
  secretKey: Uint8Array;
}

// ── pure challenge derivations (mirror the contract) ────────────────────────

/** The exact 32-byte challenge each member must PQC-sign to authorize a UserOp. Mirrors
 *  AereThresholdAccount.userOpChallenge: keccak256(abi.encode(USEROP_DOMAIN, chainId, account, userOpHash)). */
export function userOpChallenge(account: string, userOpHash: string, chainId: bigint = AERE_CHAIN_ID): string {
  return keccak256(coder.encode(['bytes32', 'uint256', 'address', 'bytes32'], [USEROP_DOMAIN, chainId, account, userOpHash]));
}

/** The exact 32-byte challenge each member must PQC-sign to authorize a direct call at `nonce`.
 *  Mirrors AereThresholdAccount.execChallenge:
 *  keccak256(abi.encode(EXEC_DOMAIN, chainId, account, nonce, target, value, keccak256(data))). */
export function execChallenge(
  account: string,
  nonce: bigint,
  target: string,
  value: bigint,
  data: string,
  chainId: bigint = AERE_CHAIN_ID,
): string {
  return keccak256(
    coder.encode(
      ['bytes32', 'uint256', 'address', 'uint64', 'address', 'uint256', 'bytes32'],
      [EXEC_DOMAIN, chainId, account, nonce, target, value, keccak256(data)],
    ),
  );
}

// ── leg production + encoding ───────────────────────────────────────────────

/** Produce one member's authorizing leg by PQC-signing `challenge` with their secret key. The
 *  produced envelope is exactly what the on-chain precompile verifies (via the audited pqc path). */
export function signLeg(scheme: SchemeId, member: MemberKey, challenge: string): Leg {
  const sig = signInternal(scheme, getBytes(challenge), member.secretKey);
  return { memberIndex: member.memberIndex, signature: hexlify(sig) };
}

/** ABI-encode a leg array into the ERC-4337 `signature` blob (tuple(uint8,bytes)[]). */
export function encodeLegs(legs: Leg[]): string {
  return coder.encode(['tuple(uint8 memberIndex, bytes signature)[]'], [legs.map((l) => [l.memberIndex, l.signature])]);
}

// ── client ──────────────────────────────────────────────────────────────────

export class AereThresholdAccountClient {
  readonly contract: Contract;
  private readonly chainId: bigint;

  constructor(address: string, runner: Signer | Provider, chainId: bigint = AERE_CHAIN_ID) {
    this.contract = new Contract(address, AERE_THRESHOLD_ACCOUNT_ABI, runner);
    this.chainId = chainId;
  }

  get address(): Promise<string> {
    return this.contract.getAddress();
  }

  async committee(): Promise<{ scheme: SchemeId; threshold: number; size: number; membersHash: string }> {
    const [scheme, threshold, size, membersHash] = await this.contract.committee();
    return { scheme: Number(scheme) as SchemeId, threshold: Number(threshold), size: Number(size), membersHash };
  }

  async execNonce(): Promise<bigint> {
    return this.contract.execNonce();
  }

  /** Locally derive the exec challenge for the given call at the account's CURRENT execNonce. */
  async execChallengeNow(target: string, value: bigint, data: string): Promise<{ nonce: bigint; challenge: string }> {
    const nonce = await this.execNonce();
    const account = await this.address;
    return { nonce, challenge: execChallenge(account, nonce, target, value, data, this.chainId) };
  }

  /** High-level: authorize + execute a single call directly (no bundler). Derives the challenge,
   *  signs it with each supplied member key, and submits `executeThreshold`. */
  async authorizeAndExecute(
    target: string,
    value: bigint,
    data: string,
    scheme: SchemeId,
    members: MemberKey[],
  ): Promise<ContractTransactionResponse> {
    const { challenge } = await this.execChallengeNow(target, value, data);
    const legs = members.map((m) => signLeg(scheme, m, challenge));
    return this.contract.executeThreshold(target, value, data, legs.map((l) => [l.memberIndex, l.signature]));
  }

  /** Build an ERC-4337 `signature` blob: derive the userOp challenge, sign with each member, encode. */
  buildUserOpSignature(account: string, userOpHash: string, scheme: SchemeId, members: MemberKey[]): string {
    const challenge = userOpChallenge(account, userOpHash, this.chainId);
    const legs = members.map((m) => signLeg(scheme, m, challenge));
    return encodeLegs(legs);
  }
}

/** Deploy (or fetch) a threshold account via the factory, returning its address. */
export async function createThresholdAccount(
  factoryAddress: string,
  runner: Signer,
  entryPoint: string,
  scheme: SchemeId,
  threshold: number,
  pubKeys: string[],
  salt: string,
): Promise<string> {
  const factory = new Contract(factoryAddress, AERE_THRESHOLD_ACCOUNT_FACTORY_ABI, runner);
  const predicted: string = await factory.computeAddress(entryPoint, scheme, threshold, pubKeys, salt);
  const tx: ContractTransactionResponse = await factory.createAccount(entryPoint, scheme, threshold, pubKeys, salt);
  await tx.wait();
  return predicted;
}
