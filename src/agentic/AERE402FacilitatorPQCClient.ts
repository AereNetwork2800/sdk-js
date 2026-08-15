// AERE402FacilitatorPQCClient — ethers v6 wrapper over AERE402FacilitatorPQC.
//
// AERE402FacilitatorPQC settles machine (agent-to-service) payments whose spending
// authority is rooted in a quantum-durable Falcon key, not a bare secp256k1 signer. The
// payer is an AereAgentDID: an agent whose ROOT is a Falcon key in AerePQCKeyRegistry and
// whose day-to-day work is signed by cheap, revocable secp256k1 SESSION keys. A payment is
// authorized by the DID SESSION signature; the facilitator delegates ALL authorization to
// AereAgentDID.authorize (root lifecycle + scope + cumulative spend cap + secp256k1 session
// signature + anti-replay), then debits a prepaid vault keyed by the Falcon root and splits
// the amount into (amount - 25 bps) to the payee and a 25-bps fee to AereSink.
//
// Rotating or revoking the Falcon root instantly halts every downstream payment.
//
// PAYMENT AUTHORIZATION (what the session key signs). The facilitator binds the payment
// terms to itself with an actionHash, then the session key signs the DID action digest that
// commits to (sessionId, scope, actionHash, amount, actionNonce):
//   actionHash = keccak256(abi.encode(
//       PAYMENT_DOMAIN, chainId, facilitator, token, payee, resourceId, deadline))
//   digest     = AereAgentDID.actionDigest(sessionId, scope, actionHash, amount, actionNonce)
//   PAYMENT_DOMAIN = keccak256("AERE402FacilitatorPQC.v1.payment")
// The DID action digest (ACTION_DOMAIN, chain- and DID-bound) is reused verbatim via
// AereAgentDIDClient — never reimplemented. The session-key signature is a raw secp256k1
// signature over the digest (ethers SigningKey), matching the contract's ecrecover — NOT an
// eth_sign personal-message prefix.
//
// NOTE: AERE402FacilitatorPQC is a repo-only build (no mainnet deployment yet), so this
// client has no default address — always pass `facilitator`.

import {
  Contract, keccak256, toUtf8Bytes, AbiCoder, getBytes, hexlify, SigningKey, Signature,
  type ContractRunner, type Signer, type BytesLike, type ContractTransactionResponse,
} from 'ethers';
import { AERE_MAINNET } from '../addresses.js';
import { AereAgentDIDClient } from '../pqc/AereAgentDIDClient.js';

/** Minimal inline ABI — only the AERE402FacilitatorPQC surface this client uses. */
export const AERE402_FACILITATOR_PQC_ABI = [
  // settle + funding
  'function settle(uint256 sessionId, bytes32 scope, address token, address payee, uint256 amount, bytes32 resourceId, uint256 deadline, bytes sessionSig)',
  'function topUp(uint256 rootKeyId, address token, uint256 amount)',
  'function withdraw(uint256 rootKeyId, address token, uint256 amount, address recipient)',
  'function setPaused(uint256 rootKeyId, bool value)',
  'function flushResidual(address token, uint256 amount)',
  // views
  'function balances(uint256 rootKeyId, address token) view returns (uint256)',
  'function paused(uint256 rootKeyId) view returns (bool)',
  'function paymentActionHash(address token, address payee, bytes32 resourceId, uint256 deadline) view returns (bytes32)',
  'function controllerOf(uint256 rootKeyId) view returns (address)',
  'function isController(uint256 rootKeyId, address account) view returns (bool)',
  'function isSessionValid(uint256 sessionId) view returns (bool)',
  'function DID() view returns (address)',
  'function KEY_REGISTRY() view returns (address)',
  'function SINK() view returns (address)',
  'function PROTOCOL_FEE_BPS() view returns (uint16)',
  'function PAYMENT_DOMAIN() view returns (bytes32)',
  // events
  'event SettledPQC(uint256 indexed rootKeyId, uint256 indexed sessionId, address indexed payee, address token, uint256 amount, uint256 protocolFee, bytes32 resourceId)',
  'event TopUp(uint256 indexed rootKeyId, address indexed token, address indexed funder, uint256 amount)',
  'event Withdrawn(uint256 indexed rootKeyId, address indexed token, address indexed recipient, uint256 amount)',
  'event PausedSet(uint256 indexed rootKeyId, bool paused, address by)',
] as const;

/** keccak256("AERE402FacilitatorPQC.v1.payment"). */
export const PAYMENT_DOMAIN = keccak256(toUtf8Bytes('AERE402FacilitatorPQC.v1.payment'));

export interface AERE402FacilitatorPQCClientOptions {
  /** AERE402FacilitatorPQC address (required — repo-only build, no mainnet default). */
  facilitator: string;
  /** AereAgentDID address the facilitator roots into. Default: AERE_MAINNET.AereAgentDID. */
  didAddress?: string;
  /** Chain id used for local actionHash / action-digest derivation. Default: 2800. */
  chainId?: number;
}

/** The exact terms of a machine payment (what the session key authorizes). */
export interface PQCPaymentParams {
  sessionId: bigint | number;
  /** The scope tag for this payment (must equal the session's locked scopeHash). */
  scope: BytesLike;
  token: string;
  payee: string;
  amount: bigint | number;
  /** Opaque resource tag, e.g. keccak256("GET /v1/inference"). bytes32. */
  resourceId: BytesLike;
  /** Unix seconds after which the payment auth is stale. */
  deadline: bigint | number;
}

export interface PQCPaymentAuthorization {
  /** actionHash committed to THIS facilitator for these terms. */
  actionHash: string;
  /** The DID action digest the session key signed. */
  digest: string;
  /** The session action nonce the digest was derived at. */
  actionNonce: bigint;
  /** 65-byte secp256k1 signature (r||s||v) by the session key (pass as `sessionSig`). */
  signature: string;
}

export interface SettleResult extends PQCPaymentAuthorization {
  tx: ContractTransactionResponse;
}

function toBytes(v: BytesLike): Uint8Array {
  return v instanceof Uint8Array ? v : getBytes(v);
}

function bytes32(v: BytesLike): string {
  const b = toBytes(v);
  if (b.length !== 32) throw new Error(`AERE402FacilitatorPQCClient: expected 32-byte value, got ${b.length}`);
  return hexlify(b);
}

export class AERE402FacilitatorPQCClient {
  readonly address: string;
  readonly chainId: number;
  readonly contract: Contract;
  /** DID client used only for action-digest derivation and on-chain session reads. */
  readonly did: AereAgentDIDClient;

  constructor(runner: ContractRunner, opts: AERE402FacilitatorPQCClientOptions) {
    if (!opts?.facilitator) throw new Error('AERE402FacilitatorPQCClient: `facilitator` address is required');
    this.address = opts.facilitator;
    this.chainId = opts.chainId ?? AERE_MAINNET.chainId;
    this.contract = new Contract(this.address, AERE402_FACILITATOR_PQC_ABI, runner);
    this.did = new AereAgentDIDClient(runner, { address: opts.didAddress, chainId: this.chainId });
  }

  // ---- derivation -----------------------------------------------------------

  /**
   * Local mirror of AERE402FacilitatorPQC._paymentActionHash:
   *   keccak256(abi.encode(PAYMENT_DOMAIN, chainId, facilitator, token, payee, resourceId, deadline))
   * Cross-check with {@link paymentActionHash} on-chain.
   */
  deriveActionHash(token: string, payee: string, resourceId: BytesLike, deadline: bigint | number): string {
    const enc = AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'uint256', 'address', 'address', 'address', 'bytes32', 'uint256'],
      [PAYMENT_DOMAIN, this.chainId, this.address, token, payee, bytes32(resourceId), deadline],
    );
    return keccak256(enc);
  }

  /**
   * Build the session-key authorization for a payment at an explicit actionNonce, WITHOUT
   * sending a transaction. Derives the actionHash and the DID action digest locally and
   * signs the digest with the raw secp256k1 session private key (canonical low-s, v in
   * {27,28}). The DID action digest is derived by AereAgentDIDClient (reused, not reimplemented).
   */
  buildAuthorization(p: PQCPaymentParams, actionNonce: bigint | number, sessionPrivateKey: BytesLike): PQCPaymentAuthorization {
    const actionHash = this.deriveActionHash(p.token, p.payee, p.resourceId, p.deadline);
    const digest = this.did.deriveActionDigest(p.sessionId, p.scope, actionHash, p.amount, actionNonce);
    const sk = new SigningKey(hexlify(toBytes(sessionPrivateKey)));
    const sig: Signature = sk.sign(digest);
    return { actionHash, digest, actionNonce: BigInt(actionNonce), signature: sig.serialized };
  }

  // ---- views ----------------------------------------------------------------

  /** On-chain actionHash for these payment terms (cross-check for {@link deriveActionHash}). */
  async paymentActionHash(token: string, payee: string, resourceId: BytesLike, deadline: bigint | number): Promise<string> {
    return this.contract.paymentActionHash(token, payee, bytes32(resourceId), deadline);
  }

  /** Prepaid vault balance of an agent (Falcon root) in `token`. */
  async balanceOf(rootKeyId: bigint | number, token: string): Promise<bigint> {
    return this.contract.balances(rootKeyId, token);
  }

  /** True iff the agent's settlement path is paused. */
  async isPaused(rootKeyId: bigint | number): Promise<boolean> {
    return this.contract.paused(rootKeyId);
  }

  /** The agent's current controller (registry owner of the Falcon root), or zero. */
  async controllerOf(rootKeyId: bigint | number): Promise<string> {
    return this.contract.controllerOf(rootKeyId);
  }

  /** True iff `account` is the agent's current controller. */
  async isController(rootKeyId: bigint | number, account: string): Promise<boolean> {
    return this.contract.isController(rootKeyId, account);
  }

  /** True iff the session is live (root ACTIVE Falcon, not revoked, unexpired). */
  async isSessionValid(sessionId: bigint | number): Promise<boolean> {
    return this.contract.isSessionValid(sessionId);
  }

  // ---- writes (require a Signer runner) -------------------------------------

  /** Fund an agent's prepaid vault (permissionless). Requires prior token approval. */
  async topUp(rootKeyId: bigint | number, token: string, amount: bigint | number): Promise<ContractTransactionResponse> {
    return this.contract.topUp(rootKeyId, token, amount);
  }

  /** Withdraw idle vault balance (agent controller only). */
  async withdraw(rootKeyId: bigint | number, token: string, amount: bigint | number, recipient: string): Promise<ContractTransactionResponse> {
    return this.contract.withdraw(rootKeyId, token, amount, recipient);
  }

  /** Pause or unpause an agent's settlement path (agent controller only). */
  async setPaused(rootKeyId: bigint | number, value: boolean): Promise<ContractTransactionResponse> {
    return this.contract.setPaused(rootKeyId, value);
  }

  /** Re-attempt the sink flush for a residual fee balance (permissionless). */
  async flushResidual(token: string, amount: bigint | number): Promise<ContractTransactionResponse> {
    return this.contract.flushResidual(token, amount);
  }

  /** Submit settle with a pre-built session-key signature. Caller (runner) MUST be the payee. */
  async settle(p: PQCPaymentParams, sessionSig: BytesLike): Promise<ContractTransactionResponse> {
    return this.contract.settle(
      p.sessionId, bytes32(p.scope), p.token, p.payee, p.amount, bytes32(p.resourceId), p.deadline, hexlify(toBytes(sessionSig)),
    );
  }

  // ---- high-level -----------------------------------------------------------

  /**
   * High-level settle: read the session's current actionNonce on-chain, derive the
   * actionHash + DID action digest locally (optionally cross-checked on-chain), sign the
   * digest with the secp256k1 session key, and submit settle via `providerSigner` (the
   * payee, who also pays gas). The session private key never leaves this process.
   *
   * The `providerSigner` address MUST equal `p.payee` — the facilitator enforces
   * msg.sender == payee so a leaked signature cannot be redirected.
   */
  async settleWithSessionKey(
    providerSigner: Signer,
    p: PQCPaymentParams,
    sessionPrivateKey: BytesLike,
    verifyOnChain = true,
  ): Promise<SettleResult> {
    const session = await this.did.getSession(p.sessionId);
    const actionNonce = session.actionNonce;
    const built = this.buildAuthorization(p, actionNonce, sessionPrivateKey);

    if (verifyOnChain) {
      const onChainActionHash = await this.paymentActionHash(p.token, p.payee, p.resourceId, p.deadline);
      if (onChainActionHash.toLowerCase() !== built.actionHash.toLowerCase()) {
        throw new Error(`AERE402FacilitatorPQCClient: local actionHash ${built.actionHash} != on-chain ${onChainActionHash}`);
      }
      const onChainDigest = await this.did.actionDigest(p.sessionId, p.scope, built.actionHash, p.amount, actionNonce);
      if (onChainDigest.toLowerCase() !== built.digest.toLowerCase()) {
        throw new Error(`AERE402FacilitatorPQCClient: local action digest ${built.digest} != on-chain ${onChainDigest}`);
      }
    }

    const c = this.contract.connect(providerSigner) as Contract;
    const tx: ContractTransactionResponse = await c.settle(
      p.sessionId, bytes32(p.scope), p.token, p.payee, p.amount, bytes32(p.resourceId), p.deadline, built.signature,
    );
    return { tx, ...built };
  }
}
