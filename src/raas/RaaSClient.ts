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
  BOND_TOKEN:               '0x18b13f55',  // BOND_TOKEN()
  SINK:                     '0xf4f3b200',  // SINK()
  REGISTRATION_BOND:        '0x4b094c4b',  // REGISTRATION_BOND()
  MIN_SINK_BPS:             '0x9dabd040',  // MIN_SINK_BPS()
  DEFAULT_CHALLENGE_WINDOW: '0x8e8a6f3a',  // DEFAULT_CHALLENGE_WINDOW()
  FOUNDATION:               '0x4d09f93e',  // FOUNDATION()
  // state views
  rollups:                  '0xdcecb8e3',  // rollups(bytes32)
  rollupCount:              '0xff19a3a4',  // rollupCount()
  // writes
  registerRollup:           '0xbb4ab86c',  // registerRollup(bytes32,address,address,address,uint16,uint16,uint16,uint256,uint64,string)
  updateMetadata:           '0xa1ae9b0e',  // updateMetadata(bytes32,string)
  exitRollup:               '0x73db2bba',  // exitRollup(bytes32,address,uint64,bytes)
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
      challengeWindow: number;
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
      encUint(0x140n); // 10 head slots * 32 = 320 = 0x140
    const padded = Buffer.alloc(Math.ceil(meta.length / 32) * 32);
    meta.copy(padded);
    const dyn = encUint(BigInt(meta.length)) + padded.toString('hex');
    const data = FAC_SEL.registerRollup + head + dyn;
    return ethSend(this.provider, from, this.address, data);
  }
}

/* ============================ Settlement ============================= */

const SET_SEL = {
  ROLLUP_ID:           '0x7b0a4eb1',  // ROLLUP_ID()
  SINK:                '0xf4f3b200',  // SINK()
  DEBT_TOKEN:          '0xea5b5ddf',  // DEBT_TOKEN()
  CHALLENGE_WINDOW:    '0x7a6a4abe',  // CHALLENGE_WINDOW()
  SINK_BPS:            '0xb3f54bdd',  // SINK_BPS()
  ROLLUP_BPS:          '0xc70aa727',  // ROLLUP_BPS()
  SEQUENCER_BPS:       '0xe35d8b85',  // SEQUENCER_BPS()
  rollupOwner:         '0x0e8d63c0',  // rollupOwner()
  sequencer:           '0x42d1de27',  // sequencer()
  latestEpoch:         '0x6f6db00f',  // latestEpoch()
  latestFinalisedEpoch:'0x3aac4670',  // latestFinalisedEpoch()
  isFinalised:         '0x3a8a4a3e',  // isFinalised(uint256)
  totalRevenueSettled: '0xf3b6db95',  // totalRevenueSettled()

  proposeStateRoot:    '0x9e706b08',  // proposeStateRoot(uint256,bytes32,bytes32)
  advanceFinalisation: '0xb78f2ebd',  // advanceFinalisation()
  challenge:           '0x8da548fa',  // challenge(uint256,uint256,bytes32)
  resolveChallenge:    '0x437f2ba0',  // resolveChallenge(uint256,bool)
  resolveChallengeExpired: '0xb1cc5a3d',  // resolveChallengeExpired(uint256)
  settleRevenue:       '0xc7c1aa8c',  // settleRevenue(uint256)
  setSequencer:        '0xa6f9dae1',  // setSequencer(address)
  transferOwner:       '0xc6dad082',  // transferOwner(address)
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
