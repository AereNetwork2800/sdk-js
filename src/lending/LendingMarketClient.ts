/**
 * LendingMarketClient — typed read/write helpers for AereLendingMarket
 *                       (Wave 1 isolated single-pair money markets).
 *
 * Contract: aerenew/contracts/contracts/lending/AereLendingMarket.sol
 * Audited 2026-06-07 (5 HIGH + 1 MED bugs fixed pre-deploy).
 *
 * Pattern: dependency-free EIP-1193 wrapper with precomputed 4-byte
 * selectors. Read methods just `eth_call`; write methods build calldata
 * + `eth_sendTransaction`. Caller handles signer + gas estimation.
 */

export interface RpcProvider {
  request(args: { method: string; params: unknown[] }): Promise<unknown>;
}

export interface LendingMarketConfig {
  address: `0x${string}`;
  provider: RpcProvider;
}

const SEL = {
  // immutable views
  COLLATERAL:           '0x24bbab8b',  // COLLATERAL()
  DEBT_TOKEN:           '0x854db43c',  // DEBT_TOKEN()
  SINK:                 '0xae9fc205',  // SINK()
  ORACLE:               '0x38013f02',  // ORACLE()
  LTV_BPS:              '0xfae3706f',  // LTV_BPS()
  LIQ_THRESHOLD_BPS:    '0xe3cd32d6',  // LIQ_THRESHOLD_BPS()
  LIQ_BONUS_BPS:        '0xe3513531',  // LIQ_BONUS_BPS()
  BORROW_FEE_BPS:       '0x185691da',  // BORROW_FEE_BPS()
  MARKET_DEBT_CAP:      '0xfaac9ee3',  // MARKET_DEBT_CAP()
  COLLATERAL_DECIMALS:  '0x4ddde78d',  // COLLATERAL_DECIMALS()
  DEBT_DECIMALS:        '0xbad8a798',  // DEBT_DECIMALS()

  // state views
  collateralOf:         '0x1aefb107',  // collateralOf(address)
  debtOf:               '0xd283e75f',  // debtOf(address)
  supplierScaled:       '0x68fdada6',  // supplierScaled(address)
  supplierBalance:      '0x1de233e8',  // supplierBalance(address)
  debtBalance:          '0x11005b07',  // debtBalance(address)
  borrowIndex:          '0xaa5af0fd',  // borrowIndex()
  supplyIndex:          '0x98f1bc12',  // supplyIndex()
  totalBorrowsScaled:   '0x03647a88',  // totalBorrowsScaled()
  totalSuppliedScaled:  '0x2785ce6d',  // totalSuppliedScaled()
  totalBorrowsCurrent:  '0x73acee98',  // totalBorrowsCurrent()
  totalSuppliedCurrent: '0x9a1509b4',  // totalSuppliedCurrent()
  pendingSinkFee:       '0x20a0e28c',  // pendingSinkFee()
  borrowRatePerSecond:  '0x52609750',  // borrowRatePerSecond()
  borrowPaused:         '0xbcb4bbea',  // borrowPaused()
  depositPaused:        '0x02befd24',  // depositPaused()
  healthFactor:         '0x6ad9f9df',  // healthFactor(address)

  // write
  accrueInterest:       '0xa6afed95',  // accrueInterest()
  flushSinkFee:         '0x599fb8ac',  // flushSinkFee()
  supply:               '0x35403023',  // supply(uint256)
  redeem:               '0xdb006a75',  // redeem(uint256)
  depositCollateral:    '0xbad4a01f',  // depositCollateral(uint256)
  withdrawCollateral:   '0x6112fe2e',  // withdrawCollateral(uint256)
  borrow:               '0xc5ebeaec',  // borrow(uint256)
  repay:                '0x371fd8e6',  // repay(uint256)
  repayOnBehalfOf:      '0xede66a45',  // repayOnBehalfOf(address,uint256)
  liquidate:            '0xbcbaf487',  // liquidate(address,uint256)
} as const;

/* ----------------------------- helpers ---------------------------------- */

function pad32(hex: string): string {
  const h = hex.toLowerCase().replace(/^0x/, '');
  return h.padStart(64, '0');
}
function encUint(n: bigint): string { return pad32(n.toString(16)); }
function encAddr(addr: string): string { return pad32(addr.replace(/^0x/, '')); }

async function ethCall(p: RpcProvider, to: string, data: string): Promise<string> {
  return await p.request({ method: 'eth_call', params: [{ to, data }, 'latest'] }) as string;
}
async function ethSend(p: RpcProvider, from: string, to: string, data: string, value = '0x0'): Promise<string> {
  return await p.request({ method: 'eth_sendTransaction', params: [{ from, to, data, value }] }) as string;
}

/* --------------------------- client ------------------------------------- */

export class LendingMarketClient {
  readonly address: `0x${string}`;
  readonly provider: RpcProvider;

  constructor(cfg: LendingMarketConfig) {
    this.address = cfg.address;
    this.provider = cfg.provider;
  }

  /* ---- immutable risk params (cached one-shot reads) ------------------- */

  async getCollateral(): Promise<string>      { return '0x' + (await ethCall(this.provider, this.address, SEL.COLLATERAL)).slice(-40); }
  async getDebtToken(): Promise<string>       { return '0x' + (await ethCall(this.provider, this.address, SEL.DEBT_TOKEN)).slice(-40); }
  async getOracle(): Promise<string>          { return '0x' + (await ethCall(this.provider, this.address, SEL.ORACLE)).slice(-40); }
  async getSink(): Promise<string>            { return '0x' + (await ethCall(this.provider, this.address, SEL.SINK)).slice(-40); }
  async getLtvBps(): Promise<number>          { return Number(BigInt(await ethCall(this.provider, this.address, SEL.LTV_BPS))); }
  async getLiqThresholdBps(): Promise<number> { return Number(BigInt(await ethCall(this.provider, this.address, SEL.LIQ_THRESHOLD_BPS))); }
  async getLiqBonusBps(): Promise<number>     { return Number(BigInt(await ethCall(this.provider, this.address, SEL.LIQ_BONUS_BPS))); }
  async getBorrowFeeBps(): Promise<number>    { return Number(BigInt(await ethCall(this.provider, this.address, SEL.BORROW_FEE_BPS))); }
  async getMarketDebtCap(): Promise<bigint>   { return BigInt(await ethCall(this.provider, this.address, SEL.MARKET_DEBT_CAP)); }

  /* ---- live state ------------------------------------------------------- */

  async totalBorrowsCurrent(): Promise<bigint>  { return BigInt(await ethCall(this.provider, this.address, SEL.totalBorrowsCurrent)); }
  async totalSuppliedCurrent(): Promise<bigint> { return BigInt(await ethCall(this.provider, this.address, SEL.totalSuppliedCurrent)); }
  async pendingSinkFee(): Promise<bigint>       { return BigInt(await ethCall(this.provider, this.address, SEL.pendingSinkFee)); }
  async borrowRatePerSecond(): Promise<bigint>  { return BigInt(await ethCall(this.provider, this.address, SEL.borrowRatePerSecond)); }
  async borrowPaused(): Promise<boolean>        { return BigInt(await ethCall(this.provider, this.address, SEL.borrowPaused)) === 1n; }
  async depositPaused(): Promise<boolean>       { return BigInt(await ethCall(this.provider, this.address, SEL.depositPaused)) === 1n; }

  /* ---- per-user views --------------------------------------------------- */

  async collateralOf(user: string): Promise<bigint>     { return BigInt(await ethCall(this.provider, this.address, SEL.collateralOf + encAddr(user))); }
  async debtBalance(user: string): Promise<bigint>      { return BigInt(await ethCall(this.provider, this.address, SEL.debtBalance + encAddr(user))); }
  async supplierBalance(user: string): Promise<bigint>  { return BigInt(await ethCall(this.provider, this.address, SEL.supplierBalance + encAddr(user))); }
  async healthFactor(user: string): Promise<bigint>     { return BigInt(await ethCall(this.provider, this.address, SEL.healthFactor + encAddr(user))); }

  /* ---- write methods ---------------------------------------------------- */

  async accrueInterest(from: string): Promise<string> {
    return ethSend(this.provider, from, this.address, SEL.accrueInterest);
  }
  async flushSinkFee(from: string): Promise<string> {
    return ethSend(this.provider, from, this.address, SEL.flushSinkFee);
  }
  async supply(from: string, amount: bigint): Promise<string> {
    return ethSend(this.provider, from, this.address, SEL.supply + encUint(amount));
  }
  async redeem(from: string, amount: bigint): Promise<string> {
    return ethSend(this.provider, from, this.address, SEL.redeem + encUint(amount));
  }
  async depositCollateral(from: string, amount: bigint): Promise<string> {
    return ethSend(this.provider, from, this.address, SEL.depositCollateral + encUint(amount));
  }
  async withdrawCollateral(from: string, amount: bigint): Promise<string> {
    return ethSend(this.provider, from, this.address, SEL.withdrawCollateral + encUint(amount));
  }
  async borrow(from: string, amount: bigint): Promise<string> {
    return ethSend(this.provider, from, this.address, SEL.borrow + encUint(amount));
  }
  async repay(from: string, amount: bigint): Promise<string> {
    return ethSend(this.provider, from, this.address, SEL.repay + encUint(amount));
  }
  async repayOnBehalfOf(from: string, account: string, amount: bigint): Promise<string> {
    return ethSend(this.provider, from, this.address, SEL.repayOnBehalfOf + encAddr(account) + encUint(amount));
  }
  async liquidate(from: string, borrower: string, repayAmount: bigint): Promise<string> {
    return ethSend(this.provider, from, this.address, SEL.liquidate + encAddr(borrower) + encUint(repayAmount));
  }

  /* ---- helpers ---------------------------------------------------------- */

  /**
   * Returns the APY as a decimal (0.05 = 5%) computed from `borrowRatePerSecond`.
   * Linear approximation; accurate at low rates.
   */
  async borrowApy(): Promise<number> {
    const rate = await this.borrowRatePerSecond();
    const r = Number(rate) / 1e27;
    return r * 365 * 86400;
  }
}
