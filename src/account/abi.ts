// Manual ABI encode/decode for the AereModularAccount stack.
// Same hand-rolled, dependency-free style as the other @aere/sdk clients
// (precomputed 4-byte selectors; 32-byte word packing). No ethers/viem.

import { clean, keccak256Hex } from './hash.js';
import type { PackedUserOp } from './types.js';

const UINT256_MAX = (1n << 256n) - 1n;

// ---- Precomputed 4-byte selectors -----------------------------------------
// (verified against ethers.id(sig).slice(0,10); self-checkable via
//  keccak256Utf8(sig).slice(0,10) in tests.)
export const SEL = {
  // AereModularAccount
  installModule:      '0x9517e29f', // installModule(uint256,address,bytes)
  uninstallModule:    '0xa71763a8', // uninstallModule(uint256,address,bytes)
  isModuleInstalled:  '0x112d3a7d', // isModuleInstalled(uint256,address,bytes)
  setRootOwner:       '0x73cd2fb0', // setRootOwner(address)
  rootOwner:          '0x00ee220c', // rootOwner()
  entryPoint:         '0xb0d691fe', // entryPoint()
  execute:            '0xb61d27f6', // execute(address,uint256,bytes)
  executeBatch:       '0x34fcd5be', // executeBatch((address,uint256,bytes)[])
  // AereModularAccountFactory
  getAddress:         '0x8cb84e18', // getAddress(address,uint256)
  createAccount:      '0x5fbfb9cf', // createAccount(address,uint256)
  initCodeHashView:   '0xdc550e94', // ACCOUNT_INIT_CODE_HASH()
  // AereSessionKeyValidator
  enableSession:      '0x6551af47', // enableSession(address,uint48,uint48,uint256,address[],bytes4[])
  revokeSession:      '0x1fa5d6a4', // revokeSession(address)
  addPermission:      '0xcfa8b4bf', // addPermission(address,address,bytes4)
  removePermission:   '0xc31108b8', // removePermission(address,address,bytes4)
  sessions:           '0x662a2bb9', // sessions(address,address)
  allowedCall:        '0xe07c1298', // allowedCall(address,address,address,bytes4)
  // AereSocialRecoveryModule
  addGuardian:        '0xa526d83b', // addGuardian(address)
  removeGuardian:     '0x71404156', // removeGuardian(address)
  setThreshold:       '0x960bfe04', // setThreshold(uint256)
  initiateRecovery:   '0xa52d92cf', // initiateRecovery(address,address)
  supportRecovery:    '0x57e685bc', // supportRecovery(address)
  executeRecovery:    '0x3bc2c4a7', // executeRecovery(address)
  cancelRecovery:     '0xc90db447', // cancelRecovery(address)
  guardiansOf:        '0x82a44847', // guardiansOf(address)
  isGuardian:         '0xd4ee9734', // isGuardian(address,address)
  thresholdOf:        '0xdc6472cb', // thresholdOf(address)
  recoveryNonce:      '0x49bcad0a', // recoveryNonce(address)
  activeRecovery:     '0x27a61198', // activeRecovery(address)
  hasApproved:        '0xc32a60a5', // hasApproved(address,uint256,address)
  // AereEntryPointV2
  getNonce:           '0x2d0335ab', // getNonce(address)
  balanceOf:          '0x70a08231', // balanceOf(address)
  depositTo:          '0xb760faf9', // depositTo(address)
  handleOps:          '0x765e827f', // handleOps(PackedUserOperation[],address)
  getUserOpHash:      '0x22cdde4c', // getUserOpHash(PackedUserOperation)
} as const;

// ---- Value encoders (all return 64-hex, no 0x prefix) ---------------------

export function pad32(hex: string): string {
  const h = clean(hex);
  if (h.length > 64) throw new Error(`abi: word overflow (${h.length} hex chars)`);
  return h.padStart(64, '0');
}
export function encUint(n: bigint | number): string {
  const v = BigInt(n);
  if (v < 0n || v > UINT256_MAX) throw new Error(`abi: uint out of range: ${v}`);
  return pad32(v.toString(16));
}
export function encAddr(addr: string): string {
  const h = clean(addr);
  if (h.length !== 40) throw new Error(`abi: bad address ${addr}`);
  return pad32(h);
}
export function encBytes32(b: string): string {
  return pad32(b);
}
/** bytes4 right-padded into a 32-byte word (ABI encoding of bytesN is left-aligned). */
export function encBytes4(sel: string): string {
  const h = clean(sel);
  if (h.length !== 8) throw new Error(`abi: bad bytes4 ${sel}`);
  return (h + '0'.repeat(56));
}
/** Dynamic `bytes`: length word + right-padded data. */
export function encBytesDyn(hex: string): string {
  const h = clean(hex);
  if (h.length % 2 !== 0) throw new Error('abi: odd-length bytes');
  const byteLen = h.length / 2;
  const padHex = ((32 - (byteLen % 32)) % 32) * 2;
  return encUint(BigInt(byteLen)) + h + '0'.repeat(padHex);
}

// ---- Calldata builders -----------------------------------------------------

/** execute(address target, uint256 value, bytes data) */
export function encodeExecute(target: string, value: bigint, data: string): string {
  const head = encAddr(target) + encUint(value) + encUint(0x60n);
  return SEL.execute + head + encBytesDyn(data);
}

export interface CallStruct { target: string; value: bigint; data: string; }

/** executeBatch((address,uint256,bytes)[] calls) */
export function encodeExecuteBatch(calls: CallStruct[]): string {
  // outer arg: one dynamic array -> offset 0x20
  const n = calls.length;
  const elems = calls.map((c) => {
    // tuple(address,uint256,bytes): head words [target, value, offset(0x60)] + dyn bytes
    return encAddr(c.target) + encUint(c.value) + encUint(0x60n) + encBytesDyn(c.data);
  });
  // array region: [len][off_0..off_{n-1}][elem_0..]
  // offsets are relative to the start of the offsets region (just after len word)
  let cursor = BigInt(n * 32);
  const offs: string[] = [];
  for (const e of elems) { offs.push(encUint(cursor)); cursor += BigInt(e.length / 2); }
  const arrayRegion = encUint(BigInt(n)) + offs.join('') + elems.join('');
  return SEL.executeBatch + encUint(0x20n) + arrayRegion;
}

// ---- PackedUserOperation tuple encoding -----------------------------------
// Tuple order (ERC-4337 v0.7 packed shape used by AereEntryPointV2):
//   address sender, uint256 nonce, bytes initCode, bytes callData,
//   bytes32 accountGasLimits, uint256 preVerificationGas, bytes32 gasFees,
//   bytes paymasterAndData, bytes signature
// 4 dynamic members => 9 head words then the dynamic tails in member order.

export function encodePackedUserOpTuple(op: PackedUserOp): string {
  const dyn = [op.initCode, op.callData, op.paymasterAndData, op.signature].map(encBytesDyn);
  const HEAD = 9;
  let cursor = BigInt(HEAD * 32);
  const offInit = cursor; cursor += BigInt(dyn[0].length / 2);
  const offCall = cursor; cursor += BigInt(dyn[1].length / 2);
  const offPm = cursor;   cursor += BigInt(dyn[2].length / 2);
  const offSig = cursor;
  const head =
    encAddr(op.sender) +
    encUint(op.nonce) +
    encUint(offInit) +
    encUint(offCall) +
    encBytes32(op.accountGasLimits) +
    encUint(op.preVerificationGas) +
    encBytes32(op.gasFees) +
    encUint(offPm) +
    encUint(offSig);
  return head + dyn.join('');
}

/** getUserOpHash(PackedUserOperation op) calldata (single tuple arg -> offset 0x20). */
export function encodeGetUserOpHash(op: PackedUserOp): string {
  return SEL.getUserOpHash + encUint(0x20n) + encodePackedUserOpTuple(op);
}

/** handleOps(PackedUserOperation[] ops, address beneficiary) calldata. */
export function encodeHandleOps(ops: PackedUserOp[], beneficiary: string): string {
  const elems = ops.map(encodePackedUserOpTuple);
  const n = ops.length;
  let cursor = BigInt(n * 32);
  const offs: string[] = [];
  for (const e of elems) { offs.push(encUint(cursor)); cursor += BigInt(e.length / 2); }
  const arrayRegion = encUint(BigInt(n)) + offs.join('') + elems.join('');
  // outer head: [offset to ops array (=0x40), beneficiary]
  return SEL.handleOps + encUint(0x40n) + encAddr(beneficiary) + arrayRegion;
}

// ---- ERC-4337 v0.7 userOpHash (mirrors AereEntryPointV2.getUserOpHash) -----

export function computeUserOpHash(op: PackedUserOp, entryPoint: string, chainId: bigint | number): string {
  const inner = keccak256Hex(
    encAddr(op.sender) +
    encUint(op.nonce) +
    clean(keccak256Hex(op.initCode)) +
    clean(keccak256Hex(op.callData)) +
    encBytes32(op.accountGasLimits) +
    encUint(op.preVerificationGas) +
    encBytes32(op.gasFees) +
    clean(keccak256Hex(op.paymasterAndData)),
  );
  return keccak256Hex(clean(inner) + encAddr(entryPoint) + encUint(BigInt(chainId)));
}

// ---- initData encoders (module install / session scope) --------------------

/**
 * AereSessionKeyValidator install/enable payload:
 *   abi.encode(address key, uint48 validAfter, uint48 validUntil,
 *              uint256 maxValuePerOp, address[] targets, bytes4[] selectors)
 */
export function encodeSessionScope(
  key: string, validAfter: number, validUntil: number, maxValuePerOp: bigint,
  targets: string[], selectors: string[],
): string {
  if (targets.length !== selectors.length) throw new Error('abi: targets/selectors length mismatch');
  // 6 head words; two dynamic arrays (targets, selectors) live in the tail.
  const HEAD = 6;
  const targetsRegion = encUint(BigInt(targets.length)) + targets.map(encAddr).join('');
  const selectorsRegion = encUint(BigInt(selectors.length)) + selectors.map(encBytes4).join('');
  let cursor = BigInt(HEAD * 32);
  const offTargets = cursor; cursor += BigInt(targetsRegion.length / 2);
  const offSelectors = cursor;
  return (
    encAddr(key) +
    encUint(BigInt(validAfter)) +
    encUint(BigInt(validUntil)) +
    encUint(maxValuePerOp) +
    encUint(offTargets) +
    encUint(offSelectors) +
    targetsRegion +
    selectorsRegion
  );
}

/** AereSocialRecoveryModule install payload: abi.encode(address[] guardians, uint256 threshold). */
export function encodeRecoveryInit(guardians: string[], threshold: bigint | number): string {
  // head: [offset to guardians (0x40), threshold]; then guardians array.
  const guardiansRegion = encUint(BigInt(guardians.length)) + guardians.map(encAddr).join('');
  return encUint(0x40n) + encUint(BigInt(threshold)) + guardiansRegion;
}

/** module-management calldata: installModule / uninstallModule with a bytes payload. */
export function encodeModuleCall(selector: string, moduleTypeId: bigint | number, module: string, initData: string): string {
  const head = encUint(BigInt(moduleTypeId)) + encAddr(module) + encUint(0x60n);
  return selector + head + encBytesDyn(initData);
}

/** isModuleInstalled(uint256,address,bytes) with empty trailing bytes. */
export function encodeIsModuleInstalled(moduleTypeId: bigint | number, module: string): string {
  const head = encUint(BigInt(moduleTypeId)) + encAddr(module) + encUint(0x60n);
  return SEL.isModuleInstalled + head + encBytesDyn('0x');
}

// ---- Decoders --------------------------------------------------------------

export function word(data: string, i: number): string {
  const h = clean(data);
  const w = h.slice(i * 64, i * 64 + 64);
  if (w.length !== 64) throw new Error('abi: short returndata');
  return w;
}
export function decodeUint(data: string, i = 0): bigint { return BigInt('0x' + word(data, i)); }
export function decodeBool(data: string, i = 0): boolean { return decodeUint(data, i) !== 0n; }
export function decodeAddress(data: string, i = 0): string { return '0x' + word(data, i).slice(24); }

/** Decode an ABI-encoded `address[]` return (single dynamic array). */
export function decodeAddressArray(data: string): string[] {
  const h = clean(data);
  // word0 = offset (usually 0x20); read length at that offset.
  const off = Number(BigInt('0x' + h.slice(0, 64)));
  const lenPos = off * 2;
  const len = Number(BigInt('0x' + h.slice(lenPos, lenPos + 64)));
  const out: string[] = [];
  for (let i = 0; i < len; i++) {
    const wpos = lenPos + 64 + i * 64;
    out.push('0x' + h.slice(wpos + 24, wpos + 64));
  }
  return out;
}
