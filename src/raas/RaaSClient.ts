/**
 * RaaSClient — AereRaaSFactory + AereRollupSettlement helpers.
 *
 * Contracts:
 *   aerenew/contracts/contracts/raas/AereRaaSFactory.sol
 *   aerenew/contracts/contracts/raas/AereRollupSettlement.sol
 */

export interface RpcProvider {
  request(args: { method: string; params: unknown[] }): Promise<unknown>;
}

const pad32 = (h: string) => h.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const encUint = (n: bigint) => pad32(n.toString(16));
const encAddr = (a: string) => pad32(a.replace(/^0x/, ''));
const encBytes32 = (b: string) => pad32(b.replace(/^0x/, ''));
const encBool = (b: boolean) => pad32(b ? '1' : '0');

async function ethCall(p: RpcProvider, to: string, data: string): Promise<string> {
  return await p.request({ method: 'eth_call', params: [{ to, data }, 'latest'] }) as string;
}
async function ethSend(p: RpcProvider, from: string, to: string, data: string, value = '0x0'): Promise<string> {
  return await p.request({ method: 'eth_sendTransaction', params: [{ from, to, data, value }] }) as string;
}

/* ============================== Factory =============================== */

const FAC_SEL = {
  // immutable views
  BOND_TOKEN:               '0xf21b52e5',  // BOND_TOKEN()
  SINK:                     '0xae9fc205',  // SINK()
  REGISTRATION_BOND:        '0xc89d37de',  // REGISTRATION_BOND()
  MIN_SINK_BPS:             '0x354ec275',  // MIN_SINK_BPS()
  DEFAULT_CHALLENGE_WINDOW: '0xda493740',  // DEFAULT_CHALLENGE_WINDOW()
  FOUNDATION:               '0x65df2e51',  // FOUNDATION()
  // state views
  rollups:                  '0x59a181dc',  // rollups(bytes32)
  rollupCount:              '0xf4e92675',  // rollupCount()
  // writes
  registerRollup:           '0x3878aaf1',  // registerRollup(bytes32,address,address,address,uint16,uint16,uint16,uint256,uint64,uint64,string)  (AereRaaSFactoryV2)
  updateMetadata:           '0xa375765e',  // updateMetadata(bytes32,string)
  exitRollup:               '0x72fbb1bb',  // exitRollup(bytes32,address,uint64,bytes)
} as const;

export class AereRaaSFactoryClient {
  constructor(public readonly provider: RpcProvider, public readonly address: string) {}

  async rollupCount(): Promise<bigint> {
    return BigInt(await ethCall(this.provider, this.address, FAC_SEL.rollupCount));
  }
  async getSink(): Promise<string> {
    return '0x' + (await ethCall(this.provider, this.address, FAC_SEL.SINK)).slice(-40);
  }
  async getRegistrationBond(): Promise<bigint> {
    return BigInt(await ethCall(this.provider, this.address, FAC_SEL.REGISTRATION_BOND));
  }
  async getMinSinkBps(): Promise<number> {
    return Number(BigInt(await ethCall(this.provider, this.address, FAC_SEL.MIN_SINK_BPS)));
  }

  /**
   * Register a rollup. Requires the caller to have approved BOND_TOKEN for
   * REGISTRATION_BOND on the factory beforehand.
   */
  async registerRollup(
    from: string,
    opts: {
      rollupId: string;        // bytes32 hex
      rollupOwner: string;
      sequencer: string;
      debtToken: string;
      sinkBps: number;
      rollupBps: number;
      sequencerBps: number;
      minChallengeBond: bigint;
      challengeWindow: number; // seconds; 0 = the factory's DEFAULT_CHALLENGE_WINDOW
      defenseGrace?: number;   // seconds; 0 or omitted = the factory's DEFAULT_DEFENSE_GRACE (AereRaaSFactoryV2)
      metadataUri: string;
    }
  ): Promise<string> {
    const meta = Buffer.from(opts.metadataUri, 'utf8');
    const head =
      encBytes32(opts.rollupId) +
      encAddr(opts.rollupOwner) +
      encAddr(opts.sequencer) +
      encAddr(opts.debtToken) +
      encUint(BigInt(opts.sinkBps)) +
      encUint(BigInt(opts.rollupBps)) +
      encUint(BigInt(opts.sequencerBps)) +
      encUint(opts.minChallengeBond) +
      encUint(BigInt(opts.challengeWindow)) +
      encUint(BigInt(opts.defenseGrace ?? 0)) +
      encUint(0x160n); // 11 head slots * 32 = 352 = 0x160
    const padded = Buffer.alloc(Math.ceil(meta.length / 32) * 32);
    meta.copy(padded);
    const dyn = encUint(BigInt(meta.length)) + padded.toString('hex');
    const data = FAC_SEL.registerRollup + head + dyn;
    return ethSend(this.provider, from, this.address, data);
  }
}

/* ============================ Settlement ============================= */

const SET_SEL = {
  ROLLUP_ID:           '0xb5ed5559',  // ROLLUP_ID()
  SINK:                '0xae9fc205',  // SINK()
  DEBT_TOKEN:          '0x854db43c',  // DEBT_TOKEN()
  CHALLENGE_WINDOW:    '0xd62aad29',  // CHALLENGE_WINDOW()
  SINK_BPS:            '0x10dbc17d',  // SINK_BPS()
  ROLLUP_BPS:          '0x7c103fdc',  // ROLLUP_BPS()
  SEQUENCER_BPS:       '0x9d09bcd5',  // SEQUENCER_BPS()
  rollupOwner:         '0x7c3a72a0',  // rollupOwner()
  sequencer:           '0x5c1bba38',  // sequencer()
  latestEpoch:         '0x9cb118bf',  // latestEpoch()
  latestFinalisedEpoch:'0x24b5e709',  // latestFinalisedEpoch()
  isFinalised:         '0xc7a9b0ed',  // isFinalised(uint256)
  totalRevenueSettled: '0x335d152b',  // totalRevenueSettled()

  proposeStateRoot:    '0xe871f194',  // proposeStateRoot(uint256,bytes32,bytes32)
  advanceFinalisation: '0x51f09e3b',  // advanceFinalisation()
  challenge:           '0xe0f7c5ae',  // challenge(uint256,uint256,bytes32)
  resolveChallenge:    '0x94a754e0',  // resolveChallenge(uint256,bool)
  resolveChallengeExpired: '0x5454e09a',  // resolveChallengeExpired(uint256)
  settleRevenue:       '0xe3c22c42',  // settleRevenue(uint256)
  setSequencer:        '0x2547fa3e',  // setSequencer(address)
  transferOwner:       '0x4fb2e45d',  // transferOwner(address)
} as const;

export class AereRollupSettlementClient {
  constructor(public readonly provider: RpcProvider, public readonly address: string) {}

  async sequencer(): Promise<string> {
    return '0x' + (await ethCall(this.provider, this.address, SET_SEL.sequencer)).slice(-40);
  }
  async rollupOwner(): Promise<string> {
    return '0x' + (await ethCall(this.provider, this.address, SET_SEL.rollupOwner)).slice(-40);
  }
  async latestEpoch(): Promise<bigint> {
    return BigInt(await ethCall(this.provider, this.address, SET_SEL.latestEpoch));
  }
  async isFinalised(epoch: bigint): Promise<boolean> {
    const res = await ethCall(this.provider, this.address, SET_SEL.isFinalised + encUint(epoch));
    return BigInt(res) === 1n;
  }
  async totalRevenueSettled(): Promise<bigint> {
    return BigInt(await ethCall(this.provider, this.address, SET_SEL.totalRevenueSettled));
  }

  /* sequencer-only */
  async proposeStateRoot(from: string, epoch: bigint, root: string, l2BlockHash: string): Promise<string> {
    const data = SET_SEL.proposeStateRoot + encUint(epoch) + encBytes32(root) + encBytes32(l2BlockHash);
    return ethSend(this.provider, from, this.address, data);
  }

  async resolveChallenge(from: string, epoch: bigint, accepted: boolean): Promise<string> {
    return ethSend(this.provider, from, this.address, SET_SEL.resolveChallenge + encUint(epoch) + encBool(accepted));
  }

  /* permissionless */
  async challenge(from: string, epoch: bigint, bond: bigint, reasonHash: string): Promise<string> {
    const data = SET_SEL.challenge + encUint(epoch) + encUint(bond) + encBytes32(reasonHash);
    return ethSend(this.provider, from, this.address, data);
  }
  async resolveChallengeExpired(from: string, epoch: bigint): Promise<string> {
    return ethSend(this.provider, from, this.address, SET_SEL.resolveChallengeExpired + encUint(epoch));
  }
  async advanceFinalisation(from: string): Promise<string> {
    return ethSend(this.provider, from, this.address, SET_SEL.advanceFinalisation);
  }

  /* rollupOwner-only */
  async settleRevenue(from: string, amount: bigint): Promise<string> {
    return ethSend(this.provider, from, this.address, SET_SEL.settleRevenue + encUint(amount));
  }
  async setSequencer(from: string, newSequencer: string): Promise<string> {
    return ethSend(this.provider, from, this.address, SET_SEL.setSequencer + encAddr(newSequencer));
  }
  async transferOwner(from: string, newOwner: string): Promise<string> {
    return ethSend(this.provider, from, this.address, SET_SEL.transferOwner + encAddr(newOwner));
  }
}
