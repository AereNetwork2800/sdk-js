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

const SANCT_SEL = {
  currentRoot:        '0x6f29ed46',  // currentRoot()
  isSanctioned:       '0x7ad8e02b',  // isSanctioned(address,uint16,bytes32[])
  commitRoot:         '0x9b30b9ae',  // commitRoot(bytes32,uint16,string) — placeholder
} as const;

export class AereSanctionsRegistryClient {
  constructor(public readonly provider: RpcProvider, public readonly address: string) {}

  async currentRoot(): Promise<string> {
    return await ethCall(this.provider, this.address, SANCT_SEL.currentRoot);
  }
}

/* ===================== ChainalysisOracleWrapper =================== */

const CHAIN_SEL = {
  isSanctioned: '0xdf592f7d',  // isSanctioned(address)
  upstream:     '0x6c0360eb',  // upstream()
  locked:       '0xcf30901',   // locked()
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
}

/* ===================== AereTravelRuleHashRegistry ================= */

const TRR_SEL = {
  committedHashes: '0x6c5e6e95',  // committedHashes(bytes32)
  status:          '0x200d2ed2',  // status(bytes32)
} as const;

export class AereTravelRuleHashRegistryClient {
  constructor(public readonly provider: RpcProvider, public readonly address: string) {}

  /** State enum: 0=Unknown, 1=Committed, 2=Acknowledged, 3=Disputed. */
  async status(hash: string): Promise<number> {
    const res = await ethCall(this.provider, this.address, TRR_SEL.status + encBytes32(hash));
    return Number(BigInt(res));
  }
}

/* ===================== AereForensicEventRegistry ================== */

const FORENSIC_SEL = {
  subjectAlertCount:         '0x7c1d3d0a',  // subjectAlertCount(address)
  recentConfirmedAlertCount: '0x44e3a39d',  // recentConfirmedAlertCount(address,uint8,uint256)
  nextBotId:                 '0xf4cae09e',  // nextBotId()
  nextAlertId:               '0xa0d49d3a',  // nextAlertId()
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
  isCleared:     '0xb6a5d7de',  // isCleared(address,bytes32,uint256)
  clearedAt:     '0xc5f4dec0',  // clearedAt(address,bytes32)
  submitProof:   '0x77a91da7',  // submitProof(bytes32,bytes,bytes)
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
  models:             '0x88e98b22',  // models(bytes32)
  attestationCount:   '0x8b2c3a99',  // attestationCount(bytes32)
  registerModel:      '0xa9b5a9eb',  // registerModel(bytes32,address,string)
  anchor:             '0x5b9babe0',  // anchor(bytes32,bytes32,bytes32,bytes32,uint256,uint256,bytes)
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
