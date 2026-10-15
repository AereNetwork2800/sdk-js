/**
 * Compliance SDK clients — AereProof v0 stack + ZKScreen + AIProof.
 *
 * Contracts:
 *   aerenew/contracts/contracts/compliance/AereSanctionsRegistry.sol
 *   aerenew/contracts/contracts/compliance/ChainalysisOracleWrapper.sol
 *   aerenew/contracts/contracts/compliance/AereTravelRuleHashRegistry.sol
 *   aerenew/contracts/contracts/compliance/AereForensicEventRegistry.sol
 *   aerenew/contracts/contracts/compliance/AereZKScreen.sol
 *   aerenew/contracts/contracts/compliance/AereAIProof.sol
 */

export interface RpcProvider {
  request(args: { method: string; params: unknown[] }): Promise<unknown>;
}

const pad32 = (h: string) => h.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const encUint = (n: bigint) => pad32(n.toString(16));
const encAddr = (a: string) => pad32(a.replace(/^0x/, ''));
const encBytes32 = (b: string) => pad32(b.replace(/^0x/, ''));

async function ethCall(p: RpcProvider, to: string, data: string): Promise<string> {
  return await p.request({ method: 'eth_call', params: [{ to, data }, 'latest'] }) as string;
}
async function ethSend(p: RpcProvider, from: string, to: string, data: string): Promise<string> {
  return await p.request({ method: 'eth_sendTransaction', params: [{ from, to, data, value: '0x0' }] }) as string;
}

function encodeDynamicBytes(hex: string): { offset: string; body: string } {
  const clean = hex.replace(/^0x/, '');
  const bytes = Buffer.from(clean, 'hex');
  const padded = Buffer.alloc(Math.ceil(bytes.length / 32) * 32);
  bytes.copy(padded);
  return { offset: encUint(BigInt(bytes.length)), body: padded.toString('hex') };
}

/* ===================== AereSanctionsRegistry ====================== */
/* 2026-10-15 (D-512): this client called currentRoot() and an isSanctioned(address,uint16,bytes32[]) that the deployed
 * contract does not have. The registry keeps one Merkle root per epoch: read latestEpoch(), the root and state of an epoch
 * through snapshotStatus(uint256), and check an address with a Merkle proof against a given or the latest attested epoch. */

const SANCT_SEL = {
  latestEpoch:        '0x9cb118bf',  // latestEpoch()
  snapshotStatus:     '0x3d1146fa',  // snapshotStatus(uint256)
  isSanctioned:       '0x7acc3cf1',  // isSanctioned(uint256,address,uint16,bytes32[])
  isSanctionedLatest: '0xf6035837',  // isSanctionedLatest(address,uint16,bytes32[])
} as const;

/** list ids as defined by the contract (LIST_OFAC_SDN = 1, ...). */
export const SANCTIONS_LIST = { OFAC_SDN: 1, OFAC_SSI: 2, EU_CONSOLIDATED: 3, UK_HMT: 4, UN_CONSOLIDATED: 5 } as const;

const encProof = (proof: string[]) => encUint(BigInt(proof.length)) + proof.map(encBytes32).join('');

export class AereSanctionsRegistryClient {
  constructor(public readonly provider: RpcProvider, public readonly address: string) {}

  async latestEpoch(): Promise<bigint> {
    return BigInt(await ethCall(this.provider, this.address, SANCT_SEL.latestEpoch));
  }

  /** Root committed for `epoch` (default: the latest epoch). The registry holds one snapshot per epoch. */
  async currentRoot(epoch?: bigint): Promise<string> {
    const e = epoch ?? await this.latestEpoch();
    const res = await ethCall(this.provider, this.address, SANCT_SEL.snapshotStatus + encUint(e));
    return '0x' + res.replace(/^0x/, '').slice(0, 64);
  }

  /** True iff the proof shows `addr` on `listId` in snapshot `epoch` AND that snapshot is attested. */
  async isSanctioned(epoch: bigint, addr: string, listId: number, proof: string[]): Promise<boolean> {
    const data = SANCT_SEL.isSanctioned + encUint(epoch) + encAddr(addr) + pad32(listId.toString(16)) + encUint(4n * 32n) + encProof(proof);
    return BigInt(await ethCall(this.provider, this.address, data)) === 1n;
  }

  /** Same check against the latest attested epoch; returns the verdict and that epoch (0 if none is attested). */
  async isSanctionedLatest(addr: string, listId: number, proof: string[]): Promise<{ sanctioned: boolean; attestedEpoch: bigint }> {
    const data = SANCT_SEL.isSanctionedLatest + encAddr(addr) + pad32(listId.toString(16)) + encUint(3n * 32n) + encProof(proof);
    const res = (await ethCall(this.provider, this.address, data)).replace(/^0x/, '');
    return { sanctioned: BigInt('0x' + res.slice(0, 64)) === 1n, attestedEpoch: BigInt('0x' + res.slice(64, 128)) };
  }
}

/* ===================== ChainalysisOracleWrapper =================== */

const CHAIN_SEL = {
  isSanctioned:   '0xdf592f7d',  // isSanctioned(address)
  upstreamOracle: '0xff132a15',  // upstreamOracle()
  locked:         '0xcf309012',  // locked()
} as const;

export class ChainalysisOracleWrapperClient {
  constructor(public readonly provider: RpcProvider, public readonly address: string) {}

  /** Returns true iff `addr` is sanctioned (fails closed — reverts also return true). */
  async isSanctioned(addr: string): Promise<boolean> {
    try {
      const res = await ethCall(this.provider, this.address, CHAIN_SEL.isSanctioned + encAddr(addr));
      return BigInt(res) === 1n;
    } catch {
      return true; // fails closed
    }
  }

  /** The upstream oracle the wrapper forwards to; the zero address means none is configured and every call fails closed. */
  async upstreamOracle(): Promise<string> {
    return '0x' + (await ethCall(this.provider, this.address, CHAIN_SEL.upstreamOracle)).slice(-40);
  }
}

/* ===================== AereTravelRuleHashRegistry ================= */
/* 2026-10-15 (D-512): this client read committedHashes(bytes32) and status(bytes32), which the contract does not have.
 * Commitments are numbered: read one by id through commitments(uint256). */

const TRR_SEL = {
  commitments:      '0x49ce8997',  // commitments(uint256)
  nextCommitmentId: '0x5ac48e6d',  // nextCommitmentId()
} as const;

export class AereTravelRuleHashRegistryClient {
  constructor(public readonly provider: RpcProvider, public readonly address: string) {}

  async nextCommitmentId(): Promise<bigint> {
    return BigInt(await ethCall(this.provider, this.address, TRR_SEL.nextCommitmentId));
  }

  /** State of commitment `id`: 0=Committed, 1=Acknowledged, 2=Disputed (the contract's State enum). */
  async status(id: bigint): Promise<number> {
    const res = (await ethCall(this.provider, this.address, TRR_SEL.commitments + encUint(id))).replace(/^0x/, '');
    // words: payloadHash, originatorVasp, beneficiaryVasp, threshold, committedAt, statusUpdatedAt, state, offset(disputeReason)
    return Number(BigInt('0x' + res.slice(6 * 64, 7 * 64)));
  }
}

/* ===================== AereForensicEventRegistry ================== */

const FORENSIC_SEL = {
  subjectAlertCount:         '0x3fa664d6',  // subjectAlertCount(address)
  recentConfirmedAlertCount: '0xd9f77c99',  // recentConfirmedAlertCount(address,uint8,uint256)
  nextBotId:                 '0x6fc0c79d',  // nextBotId()
  nextAlertId:               '0x260be2a2',  // nextAlertId()
} as const;

export class AereForensicEventRegistryClient {
  constructor(public readonly provider: RpcProvider, public readonly address: string) {}

  async subjectAlertCount(subject: string): Promise<bigint> {
    return BigInt(await ethCall(this.provider, this.address, FORENSIC_SEL.subjectAlertCount + encAddr(subject)));
  }

  /** Returns count of CONFIRMED alerts of `minSeverity` or higher within last `windowSeconds`. */
  async recentConfirmedAlertCount(subject: string, minSeverity: number, windowSeconds: bigint): Promise<bigint> {
    const data = FORENSIC_SEL.recentConfirmedAlertCount + encAddr(subject) +
                 pad32(minSeverity.toString(16)) + encUint(windowSeconds);
    return BigInt(await ethCall(this.provider, this.address, data));
  }
}

/* ===================== AereZKScreen =============================== */

const ZK_SEL = {
  isCleared:     '0x011f0451',  // isCleared(address,bytes32,uint256)
  clearedAt:     '0xedddc71f',  // clearedAt(address,bytes32)
  submitProof:   '0xeb90e2cb',  // submitProof(bytes32,bytes,bytes)
} as const;

export class AereZKScreenClient {
  constructor(public readonly provider: RpcProvider, public readonly address: string) {}

  async isCleared(user: string, programVKey: string, minTimestamp: bigint): Promise<boolean> {
    const data = ZK_SEL.isCleared + encAddr(user) + encBytes32(programVKey) + encUint(minTimestamp);
    const res = await ethCall(this.provider, this.address, data);
    return BigInt(res) === 1n;
  }

  async clearedAt(user: string, programVKey: string): Promise<bigint> {
    return BigInt(await ethCall(this.provider, this.address, ZK_SEL.clearedAt + encAddr(user) + encBytes32(programVKey)));
  }

  /** Submit an SP1 proof. Caller must equal the `user` encoded in publicValues. */
  async submitProof(from: string, programVKey: string, publicValues: string, proof: string): Promise<string> {
    const pv = encodeDynamicBytes(publicValues);
    const pr = encodeDynamicBytes(proof);
    // 3-arg encoding: vKey(32) + offset_pv(32) + offset_proof(32) + len_pv(32) + body_pv + len_proof(32) + body_proof
    const pvBodyLen = Math.ceil(publicValues.replace(/^0x/, '').length / 64) * 32; // bytes after length
    const offsetPv = 3n * 32n;
    const offsetProof = offsetPv + 32n + BigInt(pvBodyLen);
    const data = ZK_SEL.submitProof +
      encBytes32(programVKey) +
      encUint(offsetPv) +
      encUint(offsetProof) +
      pv.offset + pv.body +
      pr.offset + pr.body;
    return ethSend(this.provider, from, this.address, data);
  }
}

/* ===================== AereAIProof ================================ */
/* SIGNED ATTESTATIONS, NOT ZERO-KNOWLEDGE PROOFS. Despite the contract name, an
 * anchored record is an EIP-712 ECDSA signature: it establishes that the key
 * registered for `modelId` SAID a given inputHash produced a given outputHash. It
 * does NOT establish that any model ran, nor that the output is correct.
 * `registerModel` is permissionless and first-come, so a `modelId` is squattable
 * and carries no inherent provenance meaning; callers MUST bind a modelId to a
 * real provider out of band and re-check after any signer rotation. For an actual
 * proof of inference see AereZKMLVerifier. */

const AI_SEL = {
  models:             '0xe236f46b',  // models(bytes32)
  attestationCount:   '0xd65ddd52',  // attestationCount(bytes32)
  registerModel:      '0x31c0953b',  // registerModel(bytes32,address,string)
  anchor:             '0x10912ffc',  // anchor(bytes32,bytes32,bytes32,bytes32,uint256,uint256,bytes)
} as const;

export class AereAIProofClient {
  constructor(public readonly provider: RpcProvider, public readonly address: string) {}

  async attestationCount(modelId: string): Promise<bigint> {
    return BigInt(await ethCall(this.provider, this.address, AI_SEL.attestationCount + encBytes32(modelId)));
  }

  async registerModel(from: string, modelId: string, signer: string, description: string): Promise<string> {
    const desc = Buffer.from(description, 'utf8');
    const padded = Buffer.alloc(Math.ceil(desc.length / 32) * 32);
    desc.copy(padded);
    const head = encBytes32(modelId) + encAddr(signer) + encUint(0x60n); // offset to string
    const dyn = encUint(BigInt(desc.length)) + padded.toString('hex');
    return ethSend(this.provider, from, this.address, AI_SEL.registerModel + head + dyn);
  }
}

// 2026-06-08 ship batch — multi-regulator attestation + privacy pools.
export {
  AereAttestationGatewayClient,
  AereCompliancePoolClient,
} from './NewComplianceClients.js';
