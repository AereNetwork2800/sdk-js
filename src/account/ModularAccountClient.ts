// ModularAccountClient — dependency-free EIP-1193 client for AereModularAccount
// + AereModularAccountFactory, bound to AereEntryPointV2 on AERE chain 2800.
//
// Covers: counterfactual CREATE2 address (local mirror of the factory), account
// creation, module install/uninstall, root-owner execute, userOp build + hash +
// root-owner signing, and submission via EntryPointV2.handleOps.

import {
  SEL, encAddr, encUint, encodeExecute, encodeExecuteBatch, encodeModuleCall,
  encodeIsModuleInstalled, encodeHandleOps, encodeGetUserOpHash, computeUserOpHash,
  decodeAddress, decodeBool, decodeUint, type CallStruct,
} from './abi.js';
import { clean, keccak256Hex, keccak256Utf8 } from './hash.js';
import {
  MODULE_TYPE_VALIDATOR, MODULE_TYPE_EXECUTOR,
  type Eip1193Provider, type PackedUserOp, type GasParams, type UserOpSigner,
} from './types.js';

/** keccak256(type(AereModularAccount).creationCode) — from the live deployment. */
export const AERE_ACCOUNT_INIT_CODE_HASH =
  '0x50a965c6dfd43567e955b468ecdbd48e38e84bde5154542fc70a426cdaf10e5e';

export interface ModularAccountAddresses {
  factory: string;      // AereModularAccountFactory
  entryPoint: string;   // AereEntryPointV2
  sessionKeyValidator?: string;
  socialRecoveryModule?: string;
}

/**
 * The live AERE chain-2800 modular-account deployment (2026-07-10).
 * sessionKeyValidator points at AereSessionKeyValidatorV2 (the audited fix), NOT
 * the deprecated V1 0x6e03A3D7A4c90d6f8dD6F0BA1F6e8aB1F8990D26. V1 had a per-batch
 * value-cap bypass (a multi-call batch each == maxValuePerOp drained N x the per-op
 * cap) and an ownership-steal via a self-targeted setRootOwner selector; V2 is a
 * drop-in module (same install-by-address surface, module type 1) that enforces a
 * maxTotalValue cap across the batch and forbids self-targeted owner selectors.
 * See aerenew/contracts/V1-TO-V2-MANIFEST.md and test/audit-fix-v2-sessionkey-2026-07.test.js.
 */
export const AERE_MODULAR_ADDRESSES: ModularAccountAddresses = {
  factory: '0xE3f45Ed4a81f982fF25ad172A72456a1833a440E',
  entryPoint: '0x8D6f40598d552fF0Cb358b6012cF4227B86aF770',
  sessionKeyValidator: '0xC06EAe63Ed12307F56A1506917C48C027D8852ff', // AereSessionKeyValidatorV2 (audited); supersedes flawed V1 0x6e03A3D7…0D26
  socialRecoveryModule: '0x077514DB2a85F239145537e8334CC99d42c9D812',
};

export interface ModularAccountClientOptions {
  chainId?: number;                 // default 2800
  initCodeHash?: string;            // default AERE_ACCOUNT_INIT_CODE_HASH
}

const DEFAULT_GAS: Required<Omit<GasParams, 'maxFeePerGas' | 'maxPriorityFeePerGas'>> = {
  verificationGasLimit: 500_000n,
  callGasLimit: 500_000n,
  preVerificationGas: 21_000n,
};

/** EIP-55 checksum an address using the SDK's own keccak. */
export function toChecksumAddress(addr: string): string {
  const lower = clean(addr).toLowerCase();
  if (lower.length !== 40) throw new Error(`bad address ${addr}`);
  const hash = clean(keccak256Utf8(lower));
  let out = '0x';
  for (let i = 0; i < 40; i++) {
    out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  }
  return out;
}

/** Root-owner signature envelope: 0x00 || 65-byte ECDSA. */
export function routeRootSignature(sig65: string): string {
  const s = clean(sig65);
  if (s.length !== 130) throw new Error(`root signature must be 65 bytes, got ${s.length / 2}`);
  return '0x00' + s;
}

/** Validator-route signature envelope: 0x01 || validator(20) || payload. */
export function routeValidatorSignature(validator: string, payload: string): string {
  return '0x01' + clean(encAddr(validator).slice(24)) + clean(payload);
}

/**
 * A UserOpSigner backed by an EIP-1193 wallet's personal_sign (good for a
 * root owner whose key lives in a browser wallet / MetaMask). For a raw
 * session-key private key, adapt your own signer (ethers:
 * `(h) => wallet.signMessage(getBytes(h))`, viem:
 * `(h) => account.signMessage({ message: { raw: h } })`).
 */
export function eip1193PersonalSign(provider: Eip1193Provider, signerAddress: string): UserOpSigner {
  return async (userOpHash: string) => {
    const sig = await provider.request({ method: 'personal_sign', params: [userOpHash, signerAddress] });
    return sig as string;
  };
}

export class ModularAccountClient {
  readonly provider: Eip1193Provider;
  readonly factory: string;
  readonly entryPoint: string;
  readonly chainId: number;
  readonly initCodeHash: string;

  constructor(
    provider: Eip1193Provider,
    addresses: Pick<ModularAccountAddresses, 'factory' | 'entryPoint'> = AERE_MODULAR_ADDRESSES,
    opts: ModularAccountClientOptions = {},
  ) {
    this.provider = provider;
    this.factory = addresses.factory;
    this.entryPoint = addresses.entryPoint;
    this.chainId = opts.chainId ?? 2800;
    this.initCodeHash = opts.initCodeHash ?? AERE_ACCOUNT_INIT_CODE_HASH;
  }

  // ---- CREATE2 counterfactual address (local mirror of the factory) --------

  /** saltMix = keccak256(abi.encode(rootOwner, salt)). */
  saltMix(rootOwner: string, salt: bigint): string {
    return keccak256Hex(encAddr(rootOwner) + encUint(salt));
  }

  /**
   * Deterministic account address for (rootOwner, salt), computed entirely
   * off-chain. Mirrors AereModularAccountFactory.getAddress:
   *   addr = keccak256(0xff || factory || saltMix || initCodeHash)[12:]
   */
  getAddress(rootOwner: string, salt: bigint): string {
    const preimage =
      'ff' +
      clean(encAddr(this.factory).slice(24)) +
      clean(this.saltMix(rootOwner, salt)) +
      clean(this.initCodeHash);
    const h = clean(keccak256Hex(preimage));
    return toChecksumAddress(h.slice(24));
  }

  /** Same address, but read from the deployed factory (cross-check). */
  async getAddressOnChain(rootOwner: string, salt: bigint): Promise<string> {
    const data = SEL.getAddress + encAddr(rootOwner) + encUint(salt);
    return toChecksumAddress(decodeAddress(await this.ethCall(this.factory, data)));
  }

  async isDeployed(account: string): Promise<boolean> {
    const code = await this.provider.request({ method: 'eth_getCode', params: [account, 'latest'] });
    return typeof code === 'string' && clean(code).length > 0;
  }

  // ---- Account reads --------------------------------------------------------

  async rootOwnerOf(account: string): Promise<string> {
    return toChecksumAddress(decodeAddress(await this.ethCall(account, SEL.rootOwner)));
  }
  async entryPointOf(account: string): Promise<string> {
    return toChecksumAddress(decodeAddress(await this.ethCall(account, SEL.entryPoint)));
  }
  async isModuleInstalled(account: string, moduleTypeId: number, module: string): Promise<boolean> {
    return decodeBool(await this.ethCall(account, encodeIsModuleInstalled(moduleTypeId, module)));
  }
  async isValidatorInstalled(account: string, validator: string): Promise<boolean> {
    return this.isModuleInstalled(account, MODULE_TYPE_VALIDATOR, validator);
  }
  async isExecutorInstalled(account: string, module: string): Promise<boolean> {
    return this.isModuleInstalled(account, MODULE_TYPE_EXECUTOR, module);
  }
  /** EntryPoint deposit balance credited to the account. */
  async depositOf(account: string): Promise<bigint> {
    return decodeUint(await this.ethCall(this.entryPoint, SEL.balanceOf + encAddr(account)));
  }
  /** EntryPoint sequential nonce for the account. */
  async getNonce(account: string): Promise<bigint> {
    return decodeUint(await this.ethCall(this.entryPoint, SEL.getNonce + encAddr(account)));
  }

  // ---- Calldata builders (pure) --------------------------------------------

  encodeCreateAccount(rootOwner: string, salt: bigint): string {
    return SEL.createAccount + encAddr(rootOwner) + encUint(salt);
  }
  encodeExecute(target: string, value: bigint, data: string): string {
    return encodeExecute(target, value, data);
  }
  encodeExecuteBatch(calls: CallStruct[]): string {
    return encodeExecuteBatch(calls);
  }
  encodeInstallModule(moduleTypeId: number, module: string, initData: string): string {
    return encodeModuleCall(SEL.installModule, moduleTypeId, module, initData);
  }
  encodeUninstallModule(moduleTypeId: number, module: string, deInitData: string): string {
    return encodeModuleCall(SEL.uninstallModule, moduleTypeId, module, deInitData);
  }
  encodeSetRootOwner(newOwner: string): string {
    return SEL.setRootOwner + encAddr(newOwner);
  }

  // ---- Writes (deploy agent / root-owner EOA only; no writes in build) -----

  /** createAccount(rootOwner, salt) — idempotent on-chain. */
  async sendCreateAccount(from: string, rootOwner: string, salt: bigint): Promise<string> {
    return this.ethSend(from, this.factory, this.encodeCreateAccount(rootOwner, salt));
  }
  /** installModule directly as the root owner (allowed by onlyEntryPointSelfOrRoot). */
  async sendInstallModule(from: string, account: string, moduleTypeId: number, module: string, initData: string): Promise<string> {
    return this.ethSend(from, account, this.encodeInstallModule(moduleTypeId, module, initData));
  }
  async sendUninstallModule(from: string, account: string, moduleTypeId: number, module: string, deInitData: string): Promise<string> {
    return this.ethSend(from, account, this.encodeUninstallModule(moduleTypeId, module, deInitData));
  }
  /** execute() directly as the root owner. */
  async sendExecute(from: string, account: string, target: string, value: bigint, data: string): Promise<string> {
    return this.ethSend(from, account, this.encodeExecute(target, value, data));
  }
  /** Fund the account's EntryPoint deposit (depositTo(account), value in wei). */
  async sendDeposit(from: string, account: string, valueWei: bigint): Promise<string> {
    const data = SEL.depositTo + encAddr(account);
    return this.provider.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: this.entryPoint, data, value: '0x' + valueWei.toString(16) }],
    }) as Promise<string>;
  }

  // ---- UserOp build / hash / sign / submit ---------------------------------

  private pack(hi: bigint, lo: bigint): string {
    return '0x' + encUint((hi << 128n) | lo);
  }

  /**
   * Build an unsigned PackedUserOp. Fetches the EntryPoint nonce and gas price
   * unless overridden. callData should be execute()/executeBatch() on `sender`.
   */
  async buildUserOp(params: {
    sender: string;
    callData: string;
    gas?: GasParams;
    nonce?: bigint;
    initCode?: string;
    paymasterAndData?: string;
  }): Promise<PackedUserOp> {
    const nonce = params.nonce ?? (await this.getNonce(params.sender));
    const g = params.gas ?? {};
    const verif = g.verificationGasLimit ?? DEFAULT_GAS.verificationGasLimit;
    const call = g.callGasLimit ?? DEFAULT_GAS.callGasLimit;
    const preVerif = g.preVerificationGas ?? DEFAULT_GAS.preVerificationGas;
    const maxFee = g.maxFeePerGas ?? (await this.gasPrice());
    const maxPriority = g.maxPriorityFeePerGas ?? maxFee;
    return {
      sender: params.sender,
      nonce,
      initCode: params.initCode ?? '0x',
      callData: params.callData,
      accountGasLimits: this.pack(verif, call),
      preVerificationGas: preVerif,
      gasFees: this.pack(maxPriority, maxFee),
      paymasterAndData: params.paymasterAndData ?? '0x',
      signature: '0x',
    };
  }

  /** Off-chain userOpHash (mirrors AereEntryPointV2.getUserOpHash). */
  userOpHash(op: PackedUserOp): string {
    return computeUserOpHash(op, this.entryPoint, this.chainId);
  }

  /** On-chain userOpHash via eth_call (cross-check of the local computation). */
  async userOpHashOnChain(op: PackedUserOp): Promise<string> {
    const res = await this.ethCall(this.entryPoint, encodeGetUserOpHash(op));
    return '0x' + clean(res).slice(0, 64);
  }

  /** Attach a root-owner (0x00) signature produced by `signer`. */
  async signRootUserOp(op: PackedUserOp, signer: UserOpSigner): Promise<PackedUserOp> {
    const sig = await signer(this.userOpHash(op));
    return { ...op, signature: routeRootSignature(sig) };
  }

  encodeHandleOps(ops: PackedUserOp[], beneficiary: string): string {
    return encodeHandleOps(ops, beneficiary);
  }

  /** Submit one or more ops through EntryPointV2.handleOps (from = bundler EOA). */
  async sendHandleOps(from: string, ops: PackedUserOp[], beneficiary: string): Promise<string> {
    return this.ethSend(from, this.entryPoint, encodeHandleOps(ops, beneficiary));
  }

  // ---- low-level RPC --------------------------------------------------------

  private async gasPrice(): Promise<bigint> {
    try {
      const p = await this.provider.request({ method: 'eth_gasPrice', params: [] });
      const v = BigInt(p as string);
      return v > 0n ? v : 1_000_000_000n;
    } catch {
      return 1_000_000_000n;
    }
  }
  private async ethCall(to: string, data: string): Promise<string> {
    const r = await this.provider.request({ method: 'eth_call', params: [{ to, data }, 'latest'] });
    if (typeof r !== 'string') throw new Error('ModularAccountClient: bad eth_call result');
    return r;
  }
  private async ethSend(from: string, to: string, data: string): Promise<string> {
    return this.provider.request({
      method: 'eth_sendTransaction',
      params: [{ from, to, data, value: '0x0' }],
    }) as Promise<string>;
  }
}
