// AereAgentClient — dependency-light EIP-1193 wrapper for the AereAgent
// machine-account registry. Used by operators (humans / orgs) running an
// AI agent on Chain 2800.

export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<any>;
}

// 4-byte selectors (precomputed; never call eth_sign just to derive them).
const SEL = {
  registerAgent: '0x8d471e06',     // registerAgent(address,bytes32,bytes32,uint128,uint128,uint128,string)
  setSigner:     '0x85267907',     // setSigner(uint256,address)
  setRateLimits: '0x70c4e4df',     // setRateLimits(uint256,uint128,uint128,uint128)
  setPaused:     '0xdaff97b5',     // setPaused(uint256,bool)
  topUp:         '0x16645824',     // topUp(uint256,address,uint256)
  withdraw:      '0x5f0f48bd',     // withdraw(uint256,address,uint256,address)
  signerOf:      '0x5161fdf5',     // signerOf(uint256) view returns (address)
  balances:      '0x1f320331',     // balances(uint256,address) view returns (uint256)
} as const;

function pad32Hex(hex: string): string {
  const h = hex.toLowerCase().replace(/^0x/, '');
  return h.padStart(64, '0');
}

function encUint(n: bigint): string {
  return pad32Hex(n.toString(16));
}

function encAddr(addr: string): string {
  return pad32Hex(addr.replace(/^0x/, ''));
}

function encBytes32(b: string): string {
  return pad32Hex(b.replace(/^0x/, ''));
}

export class AereAgentClient {
  constructor(
    public readonly provider: Eip1193Provider,
    public readonly agentRegistry: string,
    public readonly facilitator: string,
  ) {}

  /** Returns calldata for registerAgent(...). */
  encodeRegisterAgent(opts: {
    signer: string;
    passkeyPubX?: string;
    passkeyPubY?: string;
    perCallCap: bigint;
    perHourCap: bigint;
    perDayCap: bigint;
    metadataUri: string;
  }): string {
    const px = opts.passkeyPubX ?? '0x' + '0'.repeat(64);
    const py = opts.passkeyPubY ?? '0x' + '0'.repeat(64);
    const meta = Buffer.from(opts.metadataUri, 'utf8');
    // 7-arg encoding; metadataUri is dynamic, lives at offset 0x100 (= 7 * 32 - 32 from selector).
    // Layout: signer (32) | px (32) | py (32) | perCallCap (32) | perHourCap (32) | perDayCap (32)
    //       | metadataUri offset (32) | metadataUri length (32) | metadataUri bytes (padded)
    const head =
      encAddr(opts.signer) +
      encBytes32(px) +
      encBytes32(py) +
      encUint(opts.perCallCap) +
      encUint(opts.perHourCap) +
      encUint(opts.perDayCap) +
      encUint(0xe0n); // offset to dynamic slot from start of args
    const padded = Buffer.alloc(Math.ceil(meta.length / 32) * 32);
    meta.copy(padded);
    const dyn = encUint(BigInt(meta.length)) + padded.toString('hex');
    return SEL.registerAgent + head + dyn;
  }

  async sendRegisterAgent(from: string, opts: Parameters<AereAgentClient['encodeRegisterAgent']>[0]): Promise<string> {
    const data = this.encodeRegisterAgent(opts);
    return this.provider.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: this.agentRegistry, data }],
    });
  }

  async sendTopUp(from: string, agentId: bigint, token: string, amount: bigint): Promise<string> {
    const data = SEL.topUp + encUint(agentId) + encAddr(token) + encUint(amount);
    return this.provider.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: this.agentRegistry, data }],
    });
  }

  async sendSetPaused(from: string, agentId: bigint, paused: boolean): Promise<string> {
    const data = SEL.setPaused + encUint(agentId) + encUint(paused ? 1n : 0n);
    return this.provider.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: this.agentRegistry, data }],
    });
  }

  async getSigner(agentId: bigint): Promise<string> {
    const data = SEL.signerOf + encUint(agentId);
    const res: string = await this.provider.request({
      method: 'eth_call',
      params: [{ to: this.agentRegistry, data }, 'latest'],
    });
    return '0x' + res.slice(-40);
  }

  async getBalance(agentId: bigint, token: string): Promise<bigint> {
    const data = SEL.balances + encUint(agentId) + encAddr(token);
    const res: string = await this.provider.request({
      method: 'eth_call',
      params: [{ to: this.agentRegistry, data }, 'latest'],
    });
    return BigInt(res);
  }
}

/* ---------------------------------------------------------------------- *
 * AERE402 payment authorisation helpers (EIP-712 typed data).
 *
 * The agent's signing wallet (registered via setSigner) signs this object
 * and ships the signature inside the HTTP 402 retry headers. The provider
 * POSTs (auth, signature) to AERE402Facilitator.settle().
 * ---------------------------------------------------------------------- */

export interface PaymentAuth {
  agentId: bigint;
  token: string;
  payee: string;
  amount: bigint;
  resourceId: string;     // bytes32 hex; e.g. keccak256("GET /v1/inference")
  nonce: bigint;
  deadline: bigint;       // unix seconds
}

export function buildAuthTypedData(opts: {
  chainId: number;
  facilitator: string;
  auth: PaymentAuth;
}): Record<string, unknown> {
  return {
    types: {
      EIP712Domain: [
        { name: 'name',              type: 'string' },
        { name: 'version',           type: 'string' },
        { name: 'chainId',           type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      PaymentAuth: [
        { name: 'agentId',    type: 'uint256' },
        { name: 'token',      type: 'address' },
        { name: 'payee',      type: 'address' },
        { name: 'amount',     type: 'uint256' },
        { name: 'resourceId', type: 'bytes32' },
        { name: 'nonce',      type: 'uint256' },
        { name: 'deadline',   type: 'uint256' },
      ],
    },
    primaryType: 'PaymentAuth',
    domain: {
      name: 'AERE402Facilitator',
      version: '1',
      chainId: opts.chainId,
      verifyingContract: opts.facilitator,
    },
    message: {
      agentId:    opts.auth.agentId.toString(),
      token:      opts.auth.token,
      payee:      opts.auth.payee,
      amount:     opts.auth.amount.toString(),
      resourceId: opts.auth.resourceId,
      nonce:      opts.auth.nonce.toString(),
      deadline:   opts.auth.deadline.toString(),
    },
  };
}

const SEL_SETTLE = '0xdf3beb47'; // settle(uint256,address,address,uint256,bytes32,uint256,uint256,bytes)

export class AERE402SettlementClient {
  constructor(public readonly provider: Eip1193Provider, public readonly facilitator: string) {}

  /** Encode and submit settle(...) from the provider's address. */
  async sendSettle(from: string, auth: PaymentAuth, signature: string): Promise<string> {
    const sig = signature.replace(/^0x/, '');
    const sigPadded = Buffer.alloc(Math.ceil(sig.length / 2 / 32) * 32);
    Buffer.from(sig, 'hex').copy(sigPadded);
    // 7 head slots + signature offset slot (8 head total) = 0x100
    const head =
      encUint(auth.agentId) +
      encAddr(auth.token) +
      encAddr(auth.payee) +
      encUint(auth.amount) +
      encBytes32(auth.resourceId) +
      encUint(auth.nonce) +
      encUint(auth.deadline) +
      encUint(0x100n); // offset to signature dynamic
    const dyn = encUint(BigInt(sig.length / 2)) + sigPadded.toString('hex');
    const data = SEL_SETTLE + head + dyn;
    return this.provider.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: this.facilitator, data }],
    });
  }
}
