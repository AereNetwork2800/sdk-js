// AereAgentActionReceiptClient — ethers v6 wrapper over AereAgentActionReceipt
// (chain 2800): PQC-anchored, publicly verifiable AI provenance.
//
// An AI agent commits the HASH of an output it produced, signed by a short-lived
// secp256k1 SESSION key that AereAgentDID issued under a quantum-durable Falcon
// ROOT (Falcon PoP verified on-chain by AERE's live native precompile). The result
// is an append-only provenance record anyone can re-verify in ONE read, cross-wired
// to the agent's AereAgentBond stake + AereAIReputation score / slashing history.
//
//  - emitReceipt(...): permissionless relay — the SESSION SIGNATURE is the authority.
//    The session key signs the receipt digest; msg.sender only pays gas.
//  - verifyReceipt / verifyReceiptOutput: re-check a stored receipt cryptographically.
//  - provenanceOf: identity + validity + live economic accountability in one call.
//
// Receipt digest (read straight from the contract; domain- and chain-bound):
//   receipt digest = keccak256(abi.encode(
//       RECEIPT_DOMAIN, chainid, address(this), agentId, sessionId, outputHash, scope, nonce))
//   RECEIPT_DOMAIN = keccak256("AereAgentActionReceipt.v1.receipt")
//
// The session-key signature is a raw secp256k1 signature over the receipt digest
// (ethers SigningKey), matching the contract's ecrecover on the raw digest — NOT an
// eth_sign personal-message prefix. This is the SAME session key AereAgentDID's
// authorize() uses, so an agent signs both surfaces with one key.

import {
  Contract, keccak256, toUtf8Bytes, AbiCoder, getBytes, hexlify, zeroPadValue, toBeHex,
  SigningKey, Signature,
  type ContractRunner, type Signer, type BytesLike, type ContractTransactionResponse,
} from 'ethers';
import { AERE_MAINNET } from '../addresses.js';

/** Minimal inline ABI — only the AereAgentActionReceipt surface this client uses. */
export const AERE_AGENT_ACTION_RECEIPT_ABI = [
  // write
  'function emitReceipt(uint256 sessionId, bytes32 scope, bytes32 outputHash, bytes sig) returns (uint256 receiptId)',
  // digest / cross-wire views
  'function receiptDigest(uint256 agentId, uint256 sessionId, bytes32 outputHash, bytes32 scope, uint64 nonce) view returns (bytes32)',
  'function receiptNonceOf(uint256 sessionId) view returns (uint64)',
  'function bondKeyOf(uint256 rootKeyId) pure returns (bytes32)',
  'function operatorOf(uint256 rootKeyId) view returns (address)',
  // verification views
  'function verifyReceipt(uint256 receiptId) view returns (bool sigValid, bool sessionLiveNow, uint256 agentId, address signer, bytes32 outputHash)',
  'function verifyReceiptOutput(uint256 receiptId, bytes32 outputHash) view returns (bool)',
  'function provenanceOf(uint256 receiptId) view returns (uint256 agentId, address operator, address signer, bytes32 outputHash, bytes32 scope, uint64 emittedAt, bool sigValid, bool sessionLiveNow, uint256 reputationScore, uint256 bondAmount, uint256 bondLifetimeSlashed, uint256 operatorTotalSlashed)',
  // record views
  'function receiptCount() view returns (uint256)',
  'function getReceipt(uint256 receiptId) view returns (uint256 agentId, uint256 sessionId, address signer, bytes32 outputHash, bytes32 scope, uint64 nonce, uint64 emittedBlock, uint64 emittedAt, bytes sig)',
  'function receiptsOf(uint256 rootKeyId) view returns (uint256[])',
  'function receiptsOfSession(uint256 sessionId) view returns (uint256[])',
  // wiring views
  'function did() view returns (address)',
  'function agentBond() view returns (address)',
  'function aiReputation() view returns (address)',
  // event
  'event ReceiptEmitted(uint256 indexed receiptId, uint256 indexed agentId, uint256 indexed sessionId, address signer, bytes32 outputHash, bytes32 scope, uint64 nonce)',
] as const;

/** keccak256("AereAgentActionReceipt.v1.receipt"). */
export const RECEIPT_DOMAIN = keccak256(toUtf8Bytes('AereAgentActionReceipt.v1.receipt'));

export interface AereAgentActionReceiptClientOptions {
  /** AereAgentActionReceipt address (required — not yet in the mainnet address book). */
  address: string;
  /** Chain id used in local digest derivation. Default: 2800. */
  chainId?: number;
}

export interface ReceiptRecord {
  agentId: bigint;
  sessionId: bigint;
  signer: string;
  outputHash: string;
  scope: string;
  nonce: bigint;
  emittedBlock: bigint;
  emittedAt: bigint;
  sig: string;
}

export interface ReceiptVerification {
  sigValid: boolean;
  sessionLiveNow: boolean;
  agentId: bigint;
  signer: string;
  outputHash: string;
}

export interface ReceiptProvenance {
  agentId: bigint;
  operator: string;
  signer: string;
  outputHash: string;
  scope: string;
  emittedAt: bigint;
  sigValid: boolean;
  sessionLiveNow: boolean;
  reputationScore: bigint;
  bondAmount: bigint;
  bondLifetimeSlashed: bigint;
  operatorTotalSlashed: bigint;
}

export interface ReceiptSignature {
  /** The 32-byte receipt digest the session key signed. */
  digest: string;
  /** The per-session receipt nonce the digest was derived at. */
  nonce: bigint;
  /** 65-byte secp256k1 signature (r||s||v) by the session key (pass as `sig` to emitReceipt). */
  signature: string;
}

export interface EmitReceiptResult extends ReceiptSignature {
  tx: ContractTransactionResponse;
}

function toBytes(v: BytesLike): Uint8Array {
  return v instanceof Uint8Array ? v : getBytes(v);
}

function bytes32(v: BytesLike): string {
  const b = toBytes(v);
  if (b.length !== 32) throw new Error(`AereAgentActionReceiptClient: expected 32-byte value, got ${b.length}`);
  return hexlify(b);
}

export class AereAgentActionReceiptClient {
  readonly address: string;
  readonly chainId: number;
  readonly contract: Contract;

  constructor(runner: ContractRunner, opts: AereAgentActionReceiptClientOptions) {
    if (!opts?.address) {
      throw new Error('AereAgentActionReceiptClient: an explicit `address` is required (contract is not in the mainnet address book).');
    }
    this.address = opts.address;
    this.chainId = opts.chainId ?? AERE_MAINNET.chainId;
    this.contract = new Contract(this.address, AERE_AGENT_ACTION_RECEIPT_ABI, runner);
  }

  // ---- digest derivation ----------------------------------------------------

  /**
   * Local mirror of AereAgentActionReceipt._receiptDigest — what a session key signs:
   *   keccak256(abi.encode(RECEIPT_DOMAIN, chainid, address(this), agentId, sessionId,
   *                        outputHash, scope, nonce))
   * Cross-check with {@link receiptDigest} on-chain.
   */
  deriveReceiptDigest(
    agentId: bigint | number,
    sessionId: bigint | number,
    outputHash: BytesLike,
    scope: BytesLike,
    nonce: bigint | number,
  ): string {
    const enc = AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'uint256', 'address', 'uint256', 'uint256', 'bytes32', 'bytes32', 'uint64'],
      [RECEIPT_DOMAIN, this.chainId, this.address, agentId, sessionId, bytes32(outputHash), bytes32(scope), nonce],
    );
    return keccak256(enc);
  }

  /** The canonical AereAgentBond / AereAIReputation agentId for a DID rootKeyId
   *  (bytes32(rootKeyId)). Pure mirror of the contract's {bondKeyOf} — no RPC. */
  static bondKeyOf(rootKeyId: bigint | number): string {
    return zeroPadValue(toBeHex(BigInt(rootKeyId)), 32);
  }

  /** On-chain receipt digest for (agentId, sessionId, outputHash, scope, nonce). */
  async receiptDigest(
    agentId: bigint | number,
    sessionId: bigint | number,
    outputHash: BytesLike,
    scope: BytesLike,
    nonce: bigint | number,
  ): Promise<string> {
    return this.contract.receiptDigest(agentId, sessionId, bytes32(outputHash), bytes32(scope), nonce);
  }

  /** The next receipt nonce for a session (the value the next emit will sign). */
  async receiptNonceOf(sessionId: bigint | number): Promise<bigint> {
    return this.contract.receiptNonceOf(sessionId);
  }

  /** The canonical bond/reputation agentId for a DID rootKeyId (on-chain view). */
  async bondKeyOf(rootKeyId: bigint | number): Promise<string> {
    return this.contract.bondKeyOf(rootKeyId);
  }

  /** The operator (bond/reputation key) this contract reads for an agent (DID controller). */
  async operatorOf(rootKeyId: bigint | number): Promise<string> {
    return this.contract.operatorOf(rootKeyId);
  }

  // ---- construction path (no tx) --------------------------------------------

  /**
   * Build the session-key signature for a receipt at an explicit nonce, WITHOUT
   * sending a transaction. Derives the receipt digest locally and signs it with the
   * raw secp256k1 session private key (SigningKey over the raw digest, matching the
   * contract's ecrecover). The serialized signature is canonical low-s, v in {27,28}.
   */
  buildReceiptSignature(
    agentId: bigint | number,
    sessionId: bigint | number,
    outputHash: BytesLike,
    scope: BytesLike,
    nonce: bigint | number,
    sessionPrivateKey: BytesLike,
  ): ReceiptSignature {
    const digest = this.deriveReceiptDigest(agentId, sessionId, outputHash, scope, nonce);
    const sk = new SigningKey(hexlify(toBytes(sessionPrivateKey)));
    const sig: Signature = sk.sign(digest);
    return { digest, nonce: BigInt(nonce), signature: sig.serialized };
  }

  // ---- verification / record views ------------------------------------------

  /** Total receipts ever recorded (receiptIds run 0..receiptCount-1). */
  async receiptCount(): Promise<bigint> {
    return this.contract.receiptCount();
  }

  /** Read a receipt. Reverts (UnknownReceipt) on an out-of-range id. */
  async getReceipt(receiptId: bigint | number): Promise<ReceiptRecord> {
    const [agentId, sessionId, signer, outputHash, scope, nonce, emittedBlock, emittedAt, sig] =
      await this.contract.getReceipt(receiptId);
    return { agentId, sessionId, signer, outputHash, scope, nonce, emittedBlock, emittedAt, sig };
  }

  /**
   * Independently re-verify a stored receipt in one read: re-derives the digest from
   * the stored fields, recovers the signer from the stored signature, and reports
   * whether it matches the recorded session key (sigValid) and whether that session is
   * still live now (sessionLiveNow). A receipt stays genuine forever; sessionLiveNow
   * tells you if the agent has since been revoked / expired / rotated away.
   */
  async verifyReceipt(receiptId: bigint | number): Promise<ReceiptVerification> {
    const [sigValid, sessionLiveNow, agentId, signer, outputHash] = await this.contract.verifyReceipt(receiptId);
    return { sigValid, sessionLiveNow, agentId, signer, outputHash };
  }

  /**
   * Verify a receipt attests EXACTLY `outputHash` and its stored signature is genuine.
   * The tamper check at read time: pass the hash of the output you hold; a byte-different
   * output yields a different hash and returns false. Returns false (no revert) for an
   * out-of-range receiptId.
   */
  async verifyReceiptOutput(receiptId: bigint | number, outputHash: BytesLike): Promise<boolean> {
    return this.contract.verifyReceiptOutput(receiptId, bytes32(outputHash));
  }

  /**
   * Full provenance in one call: identity + validity + the agent's live economic
   * accountability (AereAgentBond stake, AereAIReputation score, slashing history) read
   * at the canonical cross-wire key. Reverts (UnknownReceipt) on an out-of-range id.
   */
  async provenanceOf(receiptId: bigint | number): Promise<ReceiptProvenance> {
    const [
      agentId, operator, signer, outputHash, scope, emittedAt, sigValid, sessionLiveNow,
      reputationScore, bondAmount, bondLifetimeSlashed, operatorTotalSlashed,
    ] = await this.contract.provenanceOf(receiptId);
    return {
      agentId, operator, signer, outputHash, scope, emittedAt, sigValid, sessionLiveNow,
      reputationScore, bondAmount, bondLifetimeSlashed, operatorTotalSlashed,
    };
  }

  /** All receiptIds authored by an agent (append-only, chronological). */
  async receiptsOf(rootKeyId: bigint | number): Promise<bigint[]> {
    return this.contract.receiptsOf(rootKeyId);
  }

  /** All receiptIds recorded under a session (append-only, chronological). */
  async receiptsOfSession(sessionId: bigint | number): Promise<bigint[]> {
    return this.contract.receiptsOfSession(sessionId);
  }

  /** The AereAgentDID this receipt contract roots session verification into. */
  async did(): Promise<string> {
    return this.contract.did();
  }

  // ---- writes (require a Signer runner) --------------------------------------

  /** Emit a receipt with a pre-built session-key signature. */
  async emitReceipt(
    sessionId: bigint | number,
    scope: BytesLike,
    outputHash: BytesLike,
    sig: BytesLike,
  ): Promise<ContractTransactionResponse> {
    return this.contract.emitReceipt(sessionId, bytes32(scope), bytes32(outputHash), hexlify(toBytes(sig)));
  }

  /**
   * High-level: read the session's current receipt nonce on-chain, derive the receipt
   * digest locally (cross-checked against the on-chain view), sign it with the secp256k1
   * session key, and submit emitReceipt via `relaySigner`. `agentId` is the session's
   * Falcon rootKeyId (read it from AereAgentDID.getSession). The session key signs the
   * raw digest; the relayer only pays gas. `sessionPrivateKey` never leaves this process.
   */
  async emitReceiptWithSessionKey(
    relaySigner: Signer,
    agentId: bigint | number,
    sessionId: bigint | number,
    scope: BytesLike,
    outputHash: BytesLike,
    sessionPrivateKey: BytesLike,
    verifyDigestOnChain = true,
  ): Promise<EmitReceiptResult> {
    const nonce = await this.receiptNonceOf(sessionId);
    const built = this.buildReceiptSignature(agentId, sessionId, outputHash, scope, nonce, sessionPrivateKey);

    if (verifyDigestOnChain) {
      const onChain = await this.receiptDigest(agentId, sessionId, outputHash, scope, nonce);
      if (onChain.toLowerCase() !== built.digest.toLowerCase()) {
        throw new Error(`AereAgentActionReceiptClient: local receipt digest ${built.digest} != on-chain ${onChain}`);
      }
    }

    const c = this.contract.connect(relaySigner) as Contract;
    const tx: ContractTransactionResponse = await c.emitReceipt(
      sessionId, bytes32(scope), bytes32(outputHash), built.signature,
    );
    return { tx, digest: built.digest, nonce, signature: built.signature };
  }
}
