/**
 * sAEREClient — typed helpers for the sAERE ERC-4626 receipt vault.
 *
 * Contract: aerenew/contracts/contracts/staking/sAERE.sol
 *
 * Phase 1 (read): live conversion rate (pricePerShare), TVL (totalAssets),
 *                 outstanding shares (totalSupply), per-user holdings.
 *
 * Phase 2 (write): deposit / mint / withdraw / redeem helper calldata
 *                  generators. Assumes integrator already obtained a signer
 *                  and approved WAERE for the sAERE vault.
 *
 * Same dependency-light EIP-1193 surface as AereSinkClient.
 */

import type { RpcProvider } from '../sink/AereSinkClient.js';

export interface SAereClientConfig {
  /** sAERE contract address. */
  address: `0x${string}`;
  /** EIP-1193-style provider. */
  provider: RpcProvider;
}

/* --------------------------- selector constants --------------------------- */

const SEL = {
  asset:           '0x38d52e0f',  // asset()
  totalAssets:     '0x01e1d114',  // totalAssets()
  totalSupply:     '0x18160ddd',  // totalSupply()
  pricePerShare:   '0x99530b06',  // pricePerShare()
  decimals:        '0x313ce567',  // decimals()
  // R5/R6 drip + atomic state additions
  atomicState:           '0x152f7185',  // atomicState()
  sync:                  '0xfff6cae9',  // sync()
  undistributedRewards:  '0x319ce2bb',  // undistributedRewards()
  rewardRate:            '0x7b0a47ee',  // rewardRate()
  periodFinish:          '0xebe2b12b',  // periodFinish()
  lastObservedBalance:   '0xc5ab5bf0',  // lastObservedBalance()
  DRIP_DURATION:         '0x2a129169',  // DRIP_DURATION()
} as const;

const BALANCE_OF_SELECTOR    = '0x70a08231';    // balanceOf(address)
const CONVERT_TO_ASSETS_SEL  = '0x07a2d13a';    // convertToAssets(uint256)
const CONVERT_TO_SHARES_SEL  = '0xc6e6f592';    // convertToShares(uint256)
const DEPOSIT_SELECTOR       = '0x6e553f65';    // deposit(uint256,address)
const REDEEM_SELECTOR        = '0xba087652';    // redeem(uint256,address,address)
const WITHDRAW_SELECTOR      = '0xb460af94';    // withdraw(uint256,address,address)

/* ----------------------------- helper functions ---------------------------- */

function hexToBigInt(hex: string): bigint {
  if (!/^0x[0-9a-fA-F]+$/.test(hex)) {
    throw new Error(`sAEREClient: malformed integer response: ${hex}`);
  }
  return BigInt(hex);
}

function hexToAddress(hex: string): `0x${string}` {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(`sAEREClient: malformed address response: ${hex}`);
  }
  return ('0x' + hex.slice(-40)) as `0x${string}`;
}

function padAddress(address: `0x${string}`): string {
  return address.slice(2).toLowerCase().padStart(64, '0');
}

function padUint(value: bigint): string {
  return value.toString(16).padStart(64, '0');
}

/* -------------------------------- client -------------------------------- */

export class SAereClient {
  readonly address: `0x${string}`;
  private readonly provider: RpcProvider;

  constructor(cfg: SAereClientConfig) {
    this.address = cfg.address;
    this.provider = cfg.provider;
  }

  /* ---------------------------- read methods ---------------------------- */

  /** Snapshot of vault state — TVL, supply, conversion rate. */
  async readVaultState(): Promise<{
    underlying: `0x${string}`;
    totalAssetsWei: bigint;
    totalSupplyWei: bigint;
    pricePerShareWei: bigint;
    decimals: number;
  }> {
    const [underlying, totalAssets, totalSupply, pricePerShare, decimals] = await Promise.all([
      this._call(SEL.asset),
      this._call(SEL.totalAssets),
      this._call(SEL.totalSupply),
      this._call(SEL.pricePerShare),
      this._call(SEL.decimals),
    ]);
    return {
      underlying: hexToAddress(underlying),
      totalAssetsWei: hexToBigInt(totalAssets),
      totalSupplyWei: hexToBigInt(totalSupply),
      pricePerShareWei: hexToBigInt(pricePerShare),
      decimals: Number(hexToBigInt(decimals)),
    };
  }

  /** Get a user's sAERE share balance, in wei (1e18 = 1 share). */
  async balanceOf(user: `0x${string}`): Promise<bigint> {
    const data = BALANCE_OF_SELECTOR + padAddress(user);
    const result = await this._call(data);
    return hexToBigInt(result);
  }

  /** Convert sAERE shares → underlying WAERE assets at current rate. */
  async convertToAssets(shares: bigint): Promise<bigint> {
    const data = CONVERT_TO_ASSETS_SEL + padUint(shares);
    return hexToBigInt(await this._call(data));
  }

  /** Convert WAERE assets → sAERE shares at current rate. */
  async convertToShares(assets: bigint): Promise<bigint> {
    const data = CONVERT_TO_SHARES_SEL + padUint(assets);
    return hexToBigInt(await this._call(data));
  }

  /**
   * R6 atomicState — bal + ta + undist + supply + rate + periodFinish +
   * lastObserved in a single eth_call. Use this for fuzz-resistant
   * snapshotting or to avoid cross-block drift in dashboards.
   */
  async readAtomicState(): Promise<{
    balanceWei: bigint;
    totalAssetsWei: bigint;
    undistributedWei: bigint;
    totalSupplyWei: bigint;
    rewardRatePerSec: bigint;
    periodFinish: bigint;
    lastObservedBalanceWei: bigint;
  }> {
    const raw = await this._call(SEL.atomicState);
    // 7 uint256 packed. Each 32 bytes = 64 hex chars after 0x.
    const body = raw.slice(2);
    if (body.length < 64 * 7) throw new Error('sAEREClient: short atomicState');
    const slot = (i: number) => BigInt('0x' + body.slice(i * 64, (i + 1) * 64));
    return {
      balanceWei:             slot(0),
      totalAssetsWei:         slot(1),
      undistributedWei:       slot(2),
      totalSupplyWei:         slot(3),
      rewardRatePerSec:       slot(4),
      periodFinish:           slot(5),
      lastObservedBalanceWei: slot(6),
    };
  }

  /** R5 undistributed (unvested) reward reserve, wei. */
  async readUndistributed(): Promise<bigint> {
    return hexToBigInt(await this._call(SEL.undistributedRewards));
  }

  /** R5 current per-second drip rate, wei. */
  async readRewardRate(): Promise<bigint> {
    return hexToBigInt(await this._call(SEL.rewardRate));
  }

  /** Unix timestamp when the current drip schedule ends. */
  async readPeriodFinish(): Promise<bigint> {
    return hexToBigInt(await this._call(SEL.periodFinish));
  }

  /* --------------------------- write: calldata --------------------------- */

  /**
   * R5 sync() — permissionless. Recognises any pending AERE arrivals to the
   * vault as a fresh drip schedule. Idempotent within a block. Callable by
   * AereSink (auto-pinged on flush) but anyone can poke if needed.
   */
  encodeSync(): `0x${string}` { return SEL.sync as `0x${string}`; }


  /** Encode `deposit(assets, receiver)`. */
  encodeDeposit(assets: bigint, receiver: `0x${string}`): `0x${string}` {
    return (DEPOSIT_SELECTOR + padUint(assets) + padAddress(receiver)) as `0x${string}`;
  }

  /** Encode `withdraw(assets, receiver, owner)`. */
  encodeWithdraw(assets: bigint, receiver: `0x${string}`, owner: `0x${string}`): `0x${string}` {
    return (WITHDRAW_SELECTOR + padUint(assets) + padAddress(receiver) + padAddress(owner)) as `0x${string}`;
  }

  /** Encode `redeem(shares, receiver, owner)`. */
  encodeRedeem(shares: bigint, receiver: `0x${string}`, owner: `0x${string}`): `0x${string}` {
    return (REDEEM_SELECTOR + padUint(shares) + padAddress(receiver) + padAddress(owner)) as `0x${string}`;
  }

  /* ----------------------------- internals ------------------------------ */

  private async _call(data: string): Promise<string> {
    const result = await this.provider.request({
      method: 'eth_call',
      params: [{ to: this.address, data }, 'latest'],
    });
    if (typeof result !== 'string') {
      throw new Error(`sAEREClient: unexpected eth_call result`);
    }
    return result;
  }
}
