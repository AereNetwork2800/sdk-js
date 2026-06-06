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

  /* --------------------------- write: calldata --------------------------- */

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
