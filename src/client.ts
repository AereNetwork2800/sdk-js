import {
  Contract, JsonRpcProvider, Wallet, ethers, type Provider, type Signer,
  type ContractRunner, WebSocketProvider, keccak256, toUtf8Bytes,
} from 'ethers';
import { AERE_MAINNET } from './addresses.js';
import {
  ERC20_ABI, WAERE_ABI, STAKING_V2_ABI, STAKING_V1_ABI, LENDING_ABI, STABLE_ABI,
  IDENTITY_ABI, BRIDGE_ABI, FAUCET_ABI, SWAP_FACTORY_ABI, SWAP_PAIR_ABI, LIGHTNING_CHANNELS_ABI,
} from './abis.js';

export interface AereClientOptions {
  rpcUrl?: string;            // default https://rpc.aere.network
  wsUrl?: string;             // default wss://wss.aere.network
  privateKey?: string;        // optional — if provided, becomes the default signer
  signer?: Signer;            // alternatively pass a pre-built signer (e.g. browser wallet)
}

/**
 * Top-level AERE Network client. Provides a typed handle to every deployed contract
 * Bank28-class integrations need.
 *
 * @example
 *   const aere = new AereClient({ privateKey: process.env.PK });
 *   const bal = await aere.getNativeBalance(userAddr);
 *   await aere.staking.lockTier1(ethers.parseEther('100'));   // 90-day lock
 */
export class AereClient {
  readonly provider: Provider;
  readonly signer?: Signer;
  readonly chainId = AERE_MAINNET.chainId;
  readonly addresses = AERE_MAINNET;

  constructor(opts: AereClientOptions = {}) {
    const rpc = opts.rpcUrl ?? AERE_MAINNET.rpc;
    this.provider = new JsonRpcProvider(rpc, {
      name: 'aere', chainId: AERE_MAINNET.chainId,
    });
    if (opts.signer) this.signer = opts.signer;
    else if (opts.privateKey) this.signer = new Wallet(opts.privateKey, this.provider);
  }

  // ────────────────────────────── Chain primitives ──────────────────────────────

  async getBlockNumber(): Promise<number> {
    return Number(await this.provider.getBlockNumber());
  }
  async getNativeBalance(addr: string): Promise<bigint> {
    return this.provider.getBalance(addr);
  }
  async getValidators(): Promise<string[]> {
    const res: any = await (this.provider as any).send('qbft_getValidatorsByBlockNumber', ['latest']);
    return Array.isArray(res) ? res : [];
  }
  async sendNative(to: string, amountWei: bigint, sigOverride?: Signer): Promise<string> {
    const s = sigOverride ?? this.signer;
    if (!s) throw new Error('AereClient: no signer configured');
    const tx = await s.sendTransaction({ to, value: amountWei });
    return tx.hash;
  }

  // ────────────────────────────── Contract handles ──────────────────────────────

  private contract(addr: string, abi: readonly string[], signer = false): Contract {
    const runner: ContractRunner = (signer ? this.signer ?? this.provider : this.provider) as ContractRunner;
    return new Contract(addr, abi as any, runner);
  }

  /** WAERE — wrapped native AERE (ERC-20) */
  get waere() {
    const c = this.contract(this.addresses.WAERE, WAERE_ABI, true);
    return {
      contract: c,
      balanceOf: (a: string) => c.balanceOf(a) as Promise<bigint>,
      deposit: (amountWei: bigint) => c.deposit({ value: amountWei }),
      withdraw: (amountWei: bigint) => c.withdraw(amountWei),
      transfer: (to: string, amount: bigint) => c.transfer(to, amount),
    };
  }

  /** AereStakingV2 — locked-period staking with 4 tiers (30/90/180/365 days, 10/15/22/30% APY) */
  get staking() {
    const c = this.contract(this.addresses.AereStakingV2, STAKING_V2_ABI, true);
    return {
      contract: c,
      tierAPY: (tier: 0 | 1 | 2 | 3) => c.tierAPY(tier) as Promise<bigint>,
      lock: (tier: 0 | 1 | 2 | 3, amountWei: bigint) => c.lock(tier, { value: amountWei }),
      lockTier30:  (a: bigint) => c.lock(0, { value: a }),
      lockTier90:  (a: bigint) => c.lock(1, { value: a }),
      lockTier180: (a: bigint) => c.lock(2, { value: a }),
      lockTier365: (a: bigint) => c.lock(3, { value: a }),
      withdraw: (lockId: number) => c.withdraw(lockId),
      earlyExit: (lockId: number) => c.earlyExit(lockId),
      getLocks: (user: string) => c.getLocks(user),
      pendingRewards: (user: string, lockId: number) => c.pendingRewards(user, lockId) as Promise<bigint>,
    };
  }

  /** AereStaking V1 — delegated 8% APY staking */
  get stakingV1() {
    const c = this.contract(this.addresses.AereStaking, STAKING_V1_ABI, true);
    return {
      contract: c,
      delegate: (validator: string, amountWei: bigint) => c.delegate(validator, { value: amountWei }),
      undelegate: (validator: string, amount: bigint) => c.undelegate(validator, amount),
      claimRewards: (validator: string) => c.claimRewards(validator),
      balanceOf: (user: string) => c.balanceOf(user) as Promise<bigint>,
      pendingRewards: (user: string, validator: string) => c.pendingRewards(user, validator) as Promise<bigint>,
      currentAPR: () => c.currentAPR() as Promise<bigint>,
    };
  }

  /** AereLending — supply / borrow against AERE collateral */
  get lending() {
    const c = this.contract(this.addresses.AereLending, LENDING_ABI, true);
    return {
      contract: c,
      supply: (amountWei: bigint) => c.supply(amountWei, { value: amountWei }),
      withdraw: (amount: bigint) => c.withdraw(amount),
      lockCollateral: (amountWei: bigint) => c.lockCollateral(amountWei, { value: amountWei }),
      borrow: (amount: bigint) => c.borrow(amount),
      repay: (amountWei: bigint) => c.repay(amountWei, { value: amountWei }),
      getAccount: (user: string) => c.getAccount(user),
      supplyAPY: () => c.supplyAPY() as Promise<bigint>,
      borrowAPY: () => c.borrowAPY() as Promise<bigint>,
      ltvLimit: () => c.ltvLimit() as Promise<bigint>,
    };
  }

  /** AereStable (AereUSD) — CDP-style stablecoin · AERE-collateralised, NOT USD-reserve-backed */
  get stable() {
    const c = this.contract(this.addresses.AereStable, STABLE_ABI, true);
    return {
      contract: c,
      balanceOf: (a: string) => c.balanceOf(a) as Promise<bigint>,
      depositCollateral: (amountWei: bigint) => c.depositCollateral({ value: amountWei }),
      withdrawCollateral: (amount: bigint) => c.withdrawCollateral(amount),
      mint: (amount: bigint) => c.mint(amount),
      burn: (amount: bigint) => c.burn(amount),
      getVault: (user: string) => c.getVault(user),
      collateralRatio: (user: string) => c.collateralRatio(user) as Promise<bigint>,
    };
  }

  /** AereIdentity — DID / KYC attestation registry */
  get identity() {
    const c = this.contract(this.addresses.AereIdentity, IDENTITY_ABI, true);
    return {
      contract: c,
      /** Attest that `subject` has cleared a KYC tier. `claimType` is hashed via keccak256. */
      addClaim: (subject: string, claimType: string, valueHash: string, expiresUnix: number) =>
        c.addClaim(subject, keccak256(toUtf8Bytes(claimType)), valueHash, expiresUnix),
      revokeClaim: (subject: string, claimType: string) =>
        c.revokeClaim(subject, keccak256(toUtf8Bytes(claimType))),
      getClaim: (subject: string, claimType: string, attestor: string) =>
        c.getClaim(subject, keccak256(toUtf8Bytes(claimType)), attestor),
      hasValidClaim: (subject: string, claimType: string, attestor: string) =>
        c.hasValidClaim(subject, keccak256(toUtf8Bytes(claimType)), attestor) as Promise<boolean>,
    };
  }

  /** AereBridge — federated lock-and-release to 8 EVM chains */
  get bridge() {
    const c = this.contract(this.addresses.AereBridge, BRIDGE_ABI, true);
    return {
      contract: c,
      lockAndBridge: (toChainId: number, recipient: string, amountWei: bigint) =>
        c.lockAndBridge(toChainId, recipient, { value: amountWei }),
      isReleased: (srcChainId: number, nonce: bigint) =>
        c.isReleased(srcChainId, nonce) as Promise<boolean>,
      threshold: () => c.threshold() as Promise<bigint>,
    };
  }

  /** AereFaucet — 0.05 AERE drip per address per 24h */
  get faucet() {
    const c = this.contract(this.addresses.AereFaucet, FAUCET_ABI, true);
    return {
      contract: c,
      claim: () => c.claim(),
      lastClaim: (user: string) => c.lastClaim(user) as Promise<bigint>,
      dripAmount: () => c.dripAmount() as Promise<bigint>,
      cooldown: () => c.cooldown() as Promise<bigint>,
    };
  }

  /** AereSwapFactory + on-demand pair handles */
  get swap() {
    const factory = this.contract(this.addresses.AereSwapFactory, SWAP_FACTORY_ABI, true);
    return {
      factory,
      getPair: (tokenA: string, tokenB: string) => factory.getPair(tokenA, tokenB) as Promise<string>,
      pair: (pairAddr: string) => this.contract(pairAddr, SWAP_PAIR_ABI, true),
    };
  }

  /** AereLightningChannels — off-chain payment channels with HTLCs */
  get lightning() {
    const c = this.contract(this.addresses.AereLightningChannels, LIGHTNING_CHANNELS_ABI, true);
    return {
      contract: c,
      open: (counterparty: string, depositWei: bigint) =>
        c.open(counterparty, { value: depositWei }),
      fund: (id: bigint, amountWei: bigint) => c.fund(id, { value: amountWei }),
      channels: (id: bigint) => c.channels(id),
      getHTLCs: (id: bigint) => c.getHTLCs(id),
    };
  }

  // ────────────────────────────── Higher-level helpers ──────────────────────────────

  /** Convenience: ERC-20 balance for any token (USDC bridged from Ethereum, etc.) */
  async erc20BalanceOf(tokenAddr: string, holder: string): Promise<bigint> {
    const c = new Contract(tokenAddr, ERC20_ABI, this.provider);
    return c.balanceOf(holder) as Promise<bigint>;
  }

  /** Convenience: send any ERC-20 token */
  async erc20Transfer(tokenAddr: string, to: string, amount: bigint): Promise<string> {
    if (!this.signer) throw new Error('no signer');
    const c = new Contract(tokenAddr, ERC20_ABI, this.signer);
    const tx = await c.transfer(to, amount);
    return tx.hash;
  }

  /** Convenience: aggregate a Bank28-style multi-asset balance for a user */
  async getPortfolio(user: string): Promise<{
    aere: bigint;
    waere: bigint;
    aereUsd: bigint;
  }> {
    const [aere, waere, aereUsd] = await Promise.all([
      this.getNativeBalance(user),
      this.waere.balanceOf(user),
      this.stable.balanceOf(user),
    ]);
    return { aere, waere, aereUsd };
  }

  /** Subscribe to new blocks via WebSocket. Returns an unsubscribe fn. */
  watchBlocks(handler: (blockNumber: number) => void, wsUrl?: string): () => void {
    const ws = new WebSocketProvider(wsUrl ?? AERE_MAINNET.ws);
    ws.on('block', handler);
    return () => { ws.removeAllListeners('block'); ws.destroy(); };
  }

  /** Watch native AERE deposits to a specific address. Useful for "credit user's neobank account when they receive AERE". */
  async watchTransfersTo(addr: string, handler: (tx: { hash: string; value: bigint; from: string; blockNumber: number }) => void, wsUrl?: string): Promise<() => void> {
    const ws = new WebSocketProvider(wsUrl ?? AERE_MAINNET.ws);
    const onBlock = async (blockNumber: number) => {
      const block = await ws.getBlock(blockNumber, true);
      if (!block) return;
      for (const tx of block.prefetchedTransactions ?? []) {
        if (tx.to?.toLowerCase() === addr.toLowerCase() && tx.value > 0n) {
          handler({ hash: tx.hash, value: tx.value, from: tx.from, blockNumber });
        }
      }
    };
    ws.on('block', onBlock);
    return () => { ws.off('block', onBlock); ws.destroy(); };
  }
}
