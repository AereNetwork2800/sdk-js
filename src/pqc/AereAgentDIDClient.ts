// AereAgentDIDClient — ethers v6 wrapper over AereAgentDID (chain 2800).
//
// AereAgentDID (0xce641d7d7C10553D82b06B7C21d423550e7522C5) is a decentralized
// identity for AI agents whose ROOT authority is a quantum-durable Falcon key held
// in AerePQCKeyRegistry, and whose day-to-day work is signed by cheap, short-lived,
// revocable secp256k1 SESSION keys.
//
//  - createAgent(rootKeyId): open a DID for an ACTIVE Falcon root key (registry owner only).
//  - issueSession(...): Falcon-PoP-gated — a Falcon signature by the root key over the
//    session issuance challenge authorizes a new secp256k1 session (scope + spend cap + expiry).
//  - authorize(...): the hot path — a secp256k1 signature by the session key over the
//    action digest, enforced by ecrecover (~3k gas).
//
// Two challenge preimages (read straight from the contract), both domain- and
// chain-bound:
//   session challenge = keccak256(abi.encode(
//       SESSION_DOMAIN, chainid, address(this), rootKeyId, nonce, sessionAddr,
//       scopeHash, spendCap, expiry))
//   action digest     = keccak256(abi.encode(
//       ACTION_DOMAIN, chainid, address(this), sessionId, scope, actionHash, amount, actionNonce))
//   SESSION_DOMAIN = keccak256("AereAgentDID.v1.issueSession")
//   ACTION_DOMAIN  = keccak256("AereAgentDID.v1.action")
//
// The Falcon proof-of-possession for issueSession is built with the src/pqc signer
// (schemes.signInternal + envelope.ts) — REUSED, never reimplemented. The session-key
// action signature is a raw secp256k1 signature over the action digest (ethers SigningKey).

import {
  Contract, keccak256, toUtf8Bytes, AbiCoder, getBytes, hexlify, SigningKey, Signature,
  type ContractRunner, type Signer, type BytesLike, type ContractTransactionResponse,
} from 'ethers';
import { AERE_MAINNET } from '../addresses.js';
import { SCHEME, type SchemeId, signInternal } from './schemes.js';

/** Minimal inline ABI — only the AereAgentDID surface this client uses. */
export const AERE_AGENT_DID_ABI = [
  // writes
  'function createAgent(uint256 rootKeyId)',
  'function issueSession(uint256 rootKeyId, address sessionAddr, bytes32 scopeHash, uint256 spendCap, uint64 expiry, bytes popSig) returns (uint256 sessionId)',
  'function revokeSession(uint256 sessionId)',
  'function authorize(uint256 sessionId, bytes32 scope, bytes32 actionHash, uint256 amount, bytes sig) returns (bool)',
  // challenge / digest views
  'function sessionChallenge(uint256 rootKeyId, uint64 nonce, address sessionAddr, bytes32 scopeHash, uint256 spendCap, uint64 expiry) view returns (bytes32)',
  'function currentSessionChallenge(uint256 rootKeyId, address sessionAddr, bytes32 scopeHash, uint256 spendCap, uint64 expiry) view returns (bytes32)',
  'function actionDigest(uint256 sessionId, bytes32 scope, bytes32 actionHash, uint256 amount, uint64 actionNonce) view returns (bytes32)',
  // agent / session views
  'function getAgent(uint256 rootKeyId) view returns (address controller, uint64 createdBlock, uint64 sessionNonce, uint256 sessionCountForAgent)',
  'function agentExists(uint256 rootKeyId) view returns (bool)',
  'function sessionCount() view returns (uint256)',
  'function getSession(uint256 sessionId) view returns (uint256 rootKeyId, address sessionAddr, bytes32 scopeHash, uint256 spendCap, uint256 spent, uint64 issuedBlock, uint64 expiry, uint64 actionNonce, bool revoked)',
  'function isSessionValid(uint256 sessionId) view returns (bool)',
  'function remainingSpend(uint256 sessionId) view returns (uint256)',
  'function sessionsOf(uint256 rootKeyId) view returns (uint256[])',
  // wiring views
  'function keyRegistry() view returns (address)',
  'function agentBond() view returns (address)',
  'function aiReputation() view returns (address)',
  // events
  'event AgentCreated(uint256 indexed rootKeyId, address indexed controller, uint8 rootScheme)',
  'event SessionIssued(uint256 indexed sessionId, uint256 indexed rootKeyId, address indexed sessionAddr, bytes32 scopeHash, uint256 spendCap, uint64 expiry)',
  'event SessionRevoked(uint256 indexed sessionId, uint256 indexed rootKeyId, address by)',
  'event ActionAuthorized(uint256 indexed sessionId, uint256 indexed rootKeyId, bytes32 indexed actionHash, uint256 amount, uint256 spent)',
] as const;

/** keccak256("AereAgentDID.v1.issueSession"). */
export const SESSION_DOMAIN = keccak256(toUtf8Bytes('AereAgentDID.v1.issueSession'));
/** keccak256("AereAgentDID.v1.action"). */
export const ACTION_DOMAIN = keccak256(toUtf8Bytes('AereAgentDID.v1.action'));

export interface AereAgentDIDClientOptions {
  /** AereAgentDID address. Default: AERE_MAINNET mainnet deployment. */
  address?: string;
  /** Chain id used in local challenge/digest derivation. Default: 2800. */
  chainId?: number;
}

export interface AgentRecord {
  controller: string;
  createdBlock: bigint;
  sessionNonce: bigint;
  sessionCount: bigint;
}

export interface SessionRecord {
  rootKeyId: bigint;
  sessionAddr: string;
  scopeHash: string;
  spendCap: bigint;
  spent: bigint;
  issuedBlock: bigint;
  expiry: bigint;
  actionNonce: bigint;
  revoked: boolean;
}

export interface SessionParams {
  rootKeyId: bigint | number;
  sessionAddr: string;
  scopeHash: BytesLike;
  spendCap: bigint | number;
  expiry: bigint | number;
}

export interface IssueSessionPoP {
  /** The 32-byte Falcon issuance challenge that was signed. */
  challenge: string;
  /** The session nonce used to derive the challenge. */
  nonce: bigint;
  /** The Falcon proof-of-possession envelope (pass as `popSig` to issueSession). */
  popSig: Uint8Array;
}

export interface IssueSessionResult extends IssueSessionPoP {
  tx: ContractTransactionResponse;
}

export interface ActionAuthorization {
  /** The 32-byte action digest the session key signed. */
  digest: string;
  /** The action nonce used to derive the digest. */
  actionNonce: bigint;
  /** 65-byte secp256k1 signature (r||s||v) by the session key (pass as `sig` to authorize). */
  signature: string;
}

export interface AuthorizeResult extends ActionAuthorization {
  tx: ContractTransactionResponse;
}

function toBytes(v: BytesLike): Uint8Array {
  return v instanceof Uint8Array ? v : getBytes(v);
}

function bytes32(v: BytesLike): string {
  const b = toBytes(v);
  if (b.length !== 32) throw new Error(`AereAgentDIDClient: expected 32-byte value, got ${b.length}`);
  return hexlify(b);
}

export class AereAgentDIDClient {
  readonly address: string;
  readonly chainId: number;
  readonly contract: Contract;

  constructor(runner: ContractRunner, opts: AereAgentDIDClientOptions = {}) {
    this.address = opts.address ?? AERE_MAINNET.AereAgentDID;
    this.chainId = opts.chainId ?? AERE_MAINNET.chainId;
    this.contract = new Contract(this.address, AERE_AGENT_DID_ABI, runner);
  }

  // ---- challenge / digest derivation ----------------------------------------

  /**
   * Local mirror of AereAgentDID._sessionChallenge — the Falcon issuance challenge:
   *   keccak256(abi.encode(SESSION_DOMAIN, chainid, address(this), rootKeyId, nonce,
   *                        sessionAddr, scopeHash, spendCap, expiry))
   * Cross-check with {@link sessionChallenge} on-chain.
   */
  deriveSessionChallenge(p: SessionParams, nonce: bigint | number): string {
    const enc = AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'uint256', 'address', 'uint256', 'uint64', 'address', 'bytes32', 'uint256', 'uint64'],
      [SESSION_DOMAIN, this.chainId, this.address, p.rootKeyId, nonce, p.sessionAddr, bytes32(p.scopeHash), p.spendCap, p.expiry],
    );
    return keccak256(enc);
  }

  /**
   * Local mirror of AereAgentDID._actionDigest — what a session key signs to authorize:
   *   keccak256(abi.encode(ACTION_DOMAIN, chainid, address(this), sessionId, scope,
   *                        actionHash, amount, actionNonce))
   * Cross-check with {@link actionDigest} on-chain.
   */
  deriveActionDigest(sessionId: bigint | number, scope: BytesLike, actionHash: BytesLike, amount: bigint | number, actionNonce: bigint | number): string {
    const enc = AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'uint256', 'address', 'uint256', 'bytes32', 'bytes32', 'uint256', 'uint64'],
      [ACTION_DOMAIN, this.chainId, this.address, sessionId, bytes32(scope), bytes32(actionHash), amount, actionNonce],
    );
    return keccak256(enc);
  }

  /** On-chain Falcon issuance challenge for a session's params at an explicit nonce. */
  async sessionChallenge(p: SessionParams, nonce: bigint | number): Promise<string> {
    return this.contract.sessionChallenge(p.rootKeyId, nonce, p.sessionAddr, bytes32(p.scopeHash), p.spendCap, p.expiry);
  }

  /** On-chain current issuance challenge for an agent (uses its current sessionNonce). */
  async currentSessionChallenge(p: SessionParams): Promise<string> {
    return this.contract.currentSessionChallenge(p.rootKeyId, p.sessionAddr, bytes32(p.scopeHash), p.spendCap, p.expiry);
  }

  /** On-chain action digest for (sessionId, scope, actionHash, amount, actionNonce). */
  async actionDigest(sessionId: bigint | number, scope: BytesLike, actionHash: BytesLike, amount: bigint | number, actionNonce: bigint | number): Promise<string> {
    return this.contract.actionDigest(sessionId, bytes32(scope), bytes32(actionHash), amount, actionNonce);
  }

  // ---- agent / session views ------------------------------------------------

  /** Read an agent (DID). Reverts (UnknownAgent) if it does not exist. */
  async getAgent(rootKeyId: bigint | number): Promise<AgentRecord> {
    const [controller, createdBlock, sessionNonce, sessionCountForAgent] = await this.contract.getAgent(rootKeyId);
    return { controller, createdBlock, sessionNonce, sessionCount: sessionCountForAgent };
  }

  /** True iff a DID exists for `rootKeyId`. */
  async agentExists(rootKeyId: bigint | number): Promise<boolean> {
    return this.contract.agentExists(rootKeyId);
  }

  /** Total sessions ever issued (sessionIds run 0..sessionCount-1). */
  async sessionCount(): Promise<bigint> {
    return this.contract.sessionCount();
  }

  /** Read a session. Reverts (UnknownSession) on an out-of-range id. */
  async getSession(sessionId: bigint | number): Promise<SessionRecord> {
    const [rootKeyId, sessionAddr, scopeHash, spendCap, spent, issuedBlock, expiry, actionNonce, revoked] =
      await this.contract.getSession(sessionId);
    return { rootKeyId, sessionAddr, scopeHash, spendCap, spent, issuedBlock, expiry, actionNonce, revoked };
  }

  /** True iff the session is live: exists, not revoked, unexpired, root still ACTIVE Falcon. */
  async isSessionValid(sessionId: bigint | number): Promise<boolean> {
    return this.contract.isSessionValid(sessionId);
  }

  /** Remaining spend under a session (0 if invalid/exhausted). */
  async remainingSpend(sessionId: bigint | number): Promise<bigint> {
    return this.contract.remainingSpend(sessionId);
  }

  /** All sessionIds ever issued for an agent (append-only, includes revoked). */
  async sessionsOf(rootKeyId: bigint | number): Promise<bigint[]> {
    return this.contract.sessionsOf(rootKeyId);
  }

  /** The AerePQCKeyRegistry this DID roots into. */
  async keyRegistry(): Promise<string> {
    return this.contract.keyRegistry();
  }

  // ---- construction path (no tx) --------------------------------------------

  /**
   * Build the Falcon proof-of-possession for issueSession at an explicit nonce,
   * WITHOUT sending a transaction. Derives the issuance challenge locally and signs
   * it with the root Falcon key via the src/pqc signer. `rootScheme` must be a
   * Falcon scheme (1 or 2) — the root of an agent DID is always Falcon.
   */
  buildIssueSessionPoP(p: SessionParams, rootSecretKey: Uint8Array, rootScheme: SchemeId, nonce: bigint | number): IssueSessionPoP {
    if (rootScheme !== SCHEME.FALCON512 && rootScheme !== SCHEME.FALCON1024) {
      throw new Error(`AereAgentDIDClient: agent root must be a Falcon scheme (1 or 2), got ${rootScheme}`);
    }
    const challenge = this.deriveSessionChallenge(p, nonce);
    const popSig = signInternal(rootScheme, getBytes(challenge), rootSecretKey);
    return { challenge, nonce: BigInt(nonce), popSig };
  }

  /**
   * Build the secp256k1 authorization for an action at an explicit actionNonce,
   * WITHOUT sending a transaction. Derives the action digest locally and signs it
   * with the raw session private key (SigningKey over the raw digest, matching the
   * contract's ecrecover on the digest — NOT an eth_sign personal-message prefix).
   * The serialized signature is canonical low-s with v in {27,28}.
   */
  buildAuthorization(
    sessionId: bigint | number,
    scope: BytesLike,
    actionHash: BytesLike,
    amount: bigint | number,
    actionNonce: bigint | number,
    sessionPrivateKey: BytesLike,
  ): ActionAuthorization {
    const digest = this.deriveActionDigest(sessionId, scope, actionHash, amount, actionNonce);
    const sk = new SigningKey(hexlify(toBytes(sessionPrivateKey)));
    const sig: Signature = sk.sign(digest);
    return { digest, actionNonce: BigInt(actionNonce), signature: sig.serialized };
  }

  // ---- writes (require a Signer runner) --------------------------------------

  /** Open the DID for an ACTIVE Falcon root key (registry owner of that key only). */
  async createAgent(rootKeyId: bigint | number): Promise<ContractTransactionResponse> {
    return this.contract.createAgent(rootKeyId);
  }

  /** Issue a session with a pre-built Falcon PoP envelope. */
  async issueSession(p: SessionParams, popSig: BytesLike): Promise<ContractTransactionResponse> {
    return this.contract.issueSession(p.rootKeyId, p.sessionAddr, bytes32(p.scopeHash), p.spendCap, p.expiry, hexlify(toBytes(popSig)));
  }

  /** Revoke a session immediately (agent controller only). */
  async revokeSession(sessionId: bigint | number): Promise<ContractTransactionResponse> {
    return this.contract.revokeSession(sessionId);
  }

  /** Authorize (and record) an action with a pre-built session-key signature. */
  async authorize(sessionId: bigint | number, scope: BytesLike, actionHash: BytesLike, amount: bigint | number, sig: BytesLike): Promise<ContractTransactionResponse> {
    return this.contract.authorize(sessionId, bytes32(scope), bytes32(actionHash), amount, hexlify(toBytes(sig)));
  }

  /**
   * High-level: read the agent's current sessionNonce on-chain, derive the issuance
   * challenge locally (cross-checked against currentSessionChallenge), sign it with
   * the root Falcon key (src/pqc), and submit issueSession. `signer` relays the tx
   * and pays gas (any account may relay — authorship is the Falcon PoP alone).
   * `rootSecretKey` never leaves this process.
   */
  async issueSessionWithPoP(
    signer: Signer,
    p: SessionParams,
    rootSecretKey: Uint8Array,
    rootScheme: SchemeId,
    verifyChallengeOnChain = true,
  ): Promise<IssueSessionResult> {
    const agent = await this.getAgent(p.rootKeyId);
    const nonce = agent.sessionNonce;
    const built = this.buildIssueSessionPoP(p, rootSecretKey, rootScheme, nonce);

    if (verifyChallengeOnChain) {
      const onChain = await this.currentSessionChallenge(p);
      if (onChain.toLowerCase() !== built.challenge.toLowerCase()) {
        throw new Error(`AereAgentDIDClient: local session challenge ${built.challenge} != on-chain ${onChain}`);
      }
    }

    const c = this.contract.connect(signer) as Contract;
    const tx: ContractTransactionResponse = await c.issueSession(
      p.rootKeyId, p.sessionAddr, bytes32(p.scopeHash), p.spendCap, p.expiry, hexlify(built.popSig),
    );
    return { tx, challenge: built.challenge, nonce, popSig: built.popSig };
  }

  /**
   * High-level: read the session's current actionNonce on-chain, derive the action
   * digest locally (cross-checked against actionDigest), sign it with the secp256k1
   * session key, and submit authorize via `relaySigner`. The session key signs the
   * raw digest; the relayer only pays gas.
   */
  async authorizeWithSessionKey(
    relaySigner: Signer,
    sessionId: bigint | number,
    scope: BytesLike,
    actionHash: BytesLike,
    amount: bigint | number,
    sessionPrivateKey: BytesLike,
    verifyDigestOnChain = true,
  ): Promise<AuthorizeResult> {
    const session = await this.getSession(sessionId);
    const actionNonce = session.actionNonce;
    const built = this.buildAuthorization(sessionId, scope, actionHash, amount, actionNonce, sessionPrivateKey);

    if (verifyDigestOnChain) {
      const onChain = await this.actionDigest(sessionId, scope, actionHash, amount, actionNonce);
      if (onChain.toLowerCase() !== built.digest.toLowerCase()) {
        throw new Error(`AereAgentDIDClient: local action digest ${built.digest} != on-chain ${onChain}`);
      }
    }

    const c = this.contract.connect(relaySigner) as Contract;
    const tx: ContractTransactionResponse = await c.authorize(
      sessionId, bytes32(scope), bytes32(actionHash), amount, built.signature,
    );
    return { tx, digest: built.digest, actionNonce, signature: built.signature };
  }
}
