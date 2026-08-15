// Shared types for the AereModularAccount (ERC-7579-style) SDK.

/** Minimal EIP-1193 provider surface (same shape used across @aere/sdk). */
export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<any>;
}

/**
 * ERC-4337 v0.7 packed user operation, exactly as AereEntryPointV2 and
 * AereModularAccount expect it.
 *   accountGasLimits = bytes32( verificationGasLimit<<128 | callGasLimit )
 *   gasFees          = bytes32( maxPriorityFeePerGas<<128 | maxFeePerGas )
 */
export interface PackedUserOp {
  sender: string;
  nonce: bigint;
  initCode: string;          // hex; '0x' when the account already exists
  callData: string;          // hex; execute()/executeBatch() on the account
  accountGasLimits: string;  // bytes32 hex
  preVerificationGas: bigint;
  gasFees: string;           // bytes32 hex
  paymasterAndData: string;  // hex; '0x' for self-paid
  signature: string;         // hex; routed envelope (0x00 root / 0x01 validator)
}

/** Gas parameters for buildUserOp; sensible defaults are filled in. */
export interface GasParams {
  verificationGasLimit?: bigint;  // default 500_000
  callGasLimit?: bigint;          // default 500_000
  preVerificationGas?: bigint;    // default 21_000
  maxFeePerGas?: bigint;          // default: eth_gasPrice (fallback 1 gwei)
  maxPriorityFeePerGas?: bigint;  // default: equal to maxFeePerGas
}

/** One (target, selector) grant inside a session-key scope. */
export interface SessionPermission {
  target: string;
  /** bytes4 selector; use SELECTOR_NATIVE_TRANSFER for empty-calldata transfers. */
  selector: string;
}

/** Full scope of a session key (mirrors AereSessionKeyValidator.Session + allowlist). */
export interface SessionScope {
  key: string;               // session key EOA address
  validAfter: number;        // unix seconds; 0 = no lower bound
  validUntil: number;        // unix seconds; 0 = never expires
  maxValuePerOp: bigint;     // wei cap per call
  permissions: SessionPermission[];
}

/** On-chain session record read back from the validator. */
export interface SessionInfo {
  enabled: boolean;
  validAfter: number;
  validUntil: number;
  maxValuePerOp: bigint;
}

/** Pending recovery record read back from the social-recovery module. */
export interface ActiveRecovery {
  newOwner: string;
  executeAfter: number;  // unix seconds
  approvals: number;
  active: boolean;
}

/**
 * A signer over a userOpHash. MUST return a 65-byte (r,s,v) ECDSA signature,
 * 0x-prefixed, over the EIP-191 personal-sign envelope of `userOpHash`
 * (i.e. sign(keccak256("\x19Ethereum Signed Message:\n32" || userOpHash))).
 * This matches AereModularAccount's ECDSA.toEthSignedMessageHash(userOpHash)
 * recovery for both the root-owner (0x00) and session-key (0x01) routes.
 */
export type UserOpSigner = (userOpHash: string) => Promise<string>;

export const MODULE_TYPE_VALIDATOR = 1;
export const MODULE_TYPE_EXECUTOR = 2;
/** Sentinel selector for native (empty-calldata) transfers in a session scope. */
export const SELECTOR_NATIVE_TRANSFER = '0x00000000';
