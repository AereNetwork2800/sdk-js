import {
  Contract, JsonRpcProvider, Wallet, ethers, type Provider, type Signer,
  type ContractRunner, WebSocketProvider, keccak256, toUtf8Bytes,
} from 'ethers';
import { AERE_MAINNET } from './addresses.js';
import {
  ERC20_ABI, WAERE_ABI, STAKING_V2_ABI, STAKING_V1_ABI, STAKING_DELEGATED_V2_ABI,
  IDENTITY_ABI, BRIDGE_ABI, FAUCET_ABI, SWAP_FACTORY_ABI, SWAP_PAIR_ABI,
} from './abis.js';

export interface AereClientOptions {
  rpcUrl?: string;            // default https://rpc.aere.network
  wsUrl?: string;             // default wss://wss.aere.network
  privateKey?: string;        // optional — if provided, becomes the default signer
  signer?: Signer;            // alternatively pass a pre-built signer (e.g. browser wallet)
}

/**
 * Top-level AERE Network client. Provides a typed handle to every deployed contract
 * consumer-wallet-class integrations need.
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

  /**
   * AereLockedStaking — fixed-term locks · 4 tiers (30/90/180/365 days, 10/15/22/30% APY).
   *
   * HONEST STATUS: those APY constants are real and on-chain, and the contract is
   * live and callable, but its reward reserve is UNFUNDED (rewardReserve() == 0),
   * so no yield can be paid today. While the reserve cannot cover principal +
   * reward, withdraw() at maturity reverts; principal stays recoverable via
   * earlyExit(), which forfeits the reward. Do not surface these rates to users
   * as an obtainable return without checking rewardReserve() first.
   */
  get lockedStaking() {
    const c = this.contract(this.addresses.AereLockedStaking, STAKING_V2_ABI, true);
    return {
      contract: c,
      stake: (tier: 0 | 1 | 2 | 3, amountWei: bigint) => c.stake(tier, { value: amountWei }),
      stakeTier30:  (a: bigint) => c.stake(0, { value: a }),
      stakeTier90:  (a: bigint) => c.stake(1, { value: a }),
      stakeTier180: (a: bigint) => c.stake(2, { value: a }),
      stakeTier365: (a: bigint) => c.stake(3, { value: a }),
      unstake: (lockId: number | bigint) => c.unstake(lockId),
      lockCount: (user: string) => c.lockCount(user) as Promise<bigint>,
      getLock: (user: string, lockId: number | bigint) => c.getLock(user, lockId),
      pendingRewards: (user: string, lockId: number | bigint) => c.pendingRewards(user, lockId) as Promise<bigint>,
    };
  }

  /**
   * @deprecated AereStaking V1 (0xAbDb01…0DEc) has five confirmed bugs (reward drain on
   * top-up, locked validator self-stake, re-register unbond brick, ~5x APY underpay,
   * uncredited commission) and 0 usage. Use {@link stakingV2}. Kept only for reference.
   */
  get stakingV1() {
    const c = this.contract(this.addresses.AereStaking_v1_DEPRECATED, STAKING_V1_ABI, true);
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

  /**
   * AereStakingV2 (0x1D95eF6D…55FC) — CANONICAL delegated stake pool (native AERE).
   * Bug-fix redeploy of AereStaking: settle-on-top-up (no retroactive reward drain),
   * deregisterValidator/claimUnbonded to recover self-stake, re-register preserves
   * delegations, timestamp-based accrual at an owner-settable rewardRateBps (default
   * 800 = 8% APY), and validator commission credited via claimCommission.
   */
  get stakingV2() {
    const c = this.contract(this.addresses.AereStakingV2, STAKING_DELEGATED_V2_ABI, true);
    return {
      contract: c,
      registerValidator: (commissionBps: number | bigint, selfStakeWei: bigint) =>
        c.registerValidator(commissionBps, { value: selfStakeWei }),
      deregisterValidator: () => c.deregisterValidator(),
      delegate: (validator: string, amountWei: bigint) => c.delegate(validator, { value: amountWei }),
      unbond: (validator: string, amount: bigint) => c.unbond(validator, amount),
      claimUnbonded: () => c.claimUnbonded(),
      claimRewards: (validator: string) => c.claimRewards(validator),
      claimCommission: () => c.claimCommission(),
      pendingRewards: (validator: string, delegator: string) =>
        c.pendingRewards(validator, delegator) as Promise<bigint>,
      rewardRateBps: () => c.rewardRateBps() as Promise<bigint>,
      validators: (v: string) => c.validators(v),
      delegations: (validator: string, delegator: string) => c.delegations(validator, delegator),
      validatorCount: () => c.validatorCount() as Promise<bigint>,
      totalStaked: () => c.totalStaked() as Promise<bigint>,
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

  /**
   * AereFaucet — configured for a 0.05 AERE drip per address per 24h.
   *
   * HONEST STATUS: NOT FUNDED. The contract holds a zero balance, so claim()
   * always reverts. There is currently no public way to obtain AERE.
   */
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

  /** Convenience: aggregate a wallet-style multi-asset balance for a user (AERE + WAERE) */
  async getPortfolio(user: string): Promise<{
    aere: bigint;
    waere: bigint;
  }> {
    const [aere, waere] = await Promise.all([
      this.getNativeBalance(user),
      this.waere.balanceOf(user),
    ]);
    return { aere, waere };
  }

  /** Subscribe to new blocks via WebSocket. Returns an unsubscribe fn. */
  watchBlocks(handler: (blockNumber: number) => void, wsUrl?: string): () => void {
    const ws = new WebSocketProvider(wsUrl ?? AERE_MAINNET.ws);
    ws.on('block', handler);
    return () => { ws.removeAllListeners('block'); ws.destroy(); };
  }

  /**
   * Watch native AERE deposits to a specific address. Useful for "credit user's neobank account when they receive AERE".
   * The block is read as the node serves it (eth_getBlockByNumber), not decoded by ethers: ethers does not know the post-quantum
   * transaction type 0x50 (AIP-20), so until 0.16.14 a block carrying one threw, every deposit in that block was missed, and a deposit
   * made WITH a post-quantum transaction was never credited.
   */
  async watchTransfersTo(addr: string, handler: (tx: { hash: string; value: bigint; from: string; blockNumber: number }) => void, wsUrl?: string): Promise<() => void> {
    const ws = new WebSocketProvider(wsUrl ?? AERE_MAINNET.ws);
    const onBlock = async (blockNumber: number) => {
      const block = await ws.send('eth_getBlockByNumber', [ethers.toQuantity(blockNumber), true]);
      if (!block) return;
      for (const tx of transfersToFromRawBlock(block, addr)) handler({ ...tx, blockNumber });
    };
    ws.on('block', onBlock);
    return () => { ws.off('block', onBlock); ws.destroy(); };
  }
}

/**
 * The native AERE transfers to `addr` in a block as the node serves it (eth_getBlockByNumber with full transactions): every transaction
 * type, the post-quantum type 0x50 (AIP-20) included, since only hash, from, to and value are read. A zero value or a contract creation
 * (no `to`) is not a transfer.
 */
export function transfersToFromRawBlock(
  block: { transactions?: Array<{ hash: string; from: string; to?: string | null; value?: string }> },
  addr: string,
): Array<{ hash: string; value: bigint; from: string }> {
  const want = addr.toLowerCase();
  const out: Array<{ hash: string; value: bigint; from: string }> = [];
  for (const tx of block.transactions ?? []) {
    if (typeof tx !== 'object' || !tx.to || tx.to.toLowerCase() !== want) continue;
    const value = BigInt(tx.value ?? '0x0');
    if (value > 0n) out.push({ hash: tx.hash, value, from: ethers.getAddress(tx.from) });
  }
  return out;
}
