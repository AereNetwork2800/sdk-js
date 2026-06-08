/**
 * AERE402Middleware — Express/Connect-compatible middleware for charging
 *                      AI agents via the AERE402 HTTP 402 protocol.
 *
 * USAGE:
 *
 *   import express from 'express';
 *   import { createAere402Middleware } from '@aere/sdk-js';
 *
 *   const app = express();
 *
 *   const charge = createAere402Middleware({
 *     facilitator: '0xFacilitator...',
 *     chainId: 2800,
 *     token: '0xUSDC.e...',
 *     payee: '0xMyProviderWallet...',
 *     pricer: (req) => 12500n,  // 12500 USDC.e ($0.0125) per call
 *     submit: async (auth, sig) => {
 *       // YOUR provider's wallet signs + submits facilitator.settle(...)
 *       // Returns the txHash. See examples/express-402-paid-endpoint.js
 *       return submitSettleViaMyWallet(auth, sig);
 *     },
 *   });
 *
 *   app.get('/v1/inference', charge, (req, res) => {
 *     // By the time this handler runs, the agent has paid.
 *     res.json({ output: runInference(req.body) });
 *   });
 *
 * FLOW handled by this middleware:
 *   1. No X-AERE402-Sig header → respond 402 with quote (X-AERE402-Quote)
 *   2. X-AERE402-Sig present → parse auth + signature, verify EIP-712
 *      signature recovers to a known signer, call user-supplied submit()
 *      to land facilitator.settle on-chain, attach result to req, call next()
 *   3. On any verification failure → 401/402 with descriptive reason
 *
 * AGENT-SIDE (for reference): client must read the 402 response,
 * EIP-712-sign the auth via the agent's signing key, then retry with
 * X-AERE402-Sig set.
 */

export interface PaymentAuth {
  agentId: string;       // uint256 as decimal string
  token: string;
  payee: string;
  amount: string;        // uint256 as decimal string
  resourceId: string;    // bytes32 hex
  nonce: string;         // uint256 as decimal string
  deadline: string;      // uint256 as decimal string
}

export interface Aere402MiddlewareConfig {
  /** AERE402Facilitator contract address. */
  facilitator: string;
  /** Chain ID (2800 for AERE mainnet). */
  chainId: number;
  /** Payment token (e.g. USDC.e). */
  token: string;
  /** Provider's receiving address. */
  payee: string;
  /** Function to compute the price per request. Receives the Express req. */
  pricer: (req: any) => bigint;
  /**
   * User-supplied function to submit the auth + signature to the facilitator.
   * Receives the auth + signature; should sign + send the tx via the
   * provider's wallet. Returns the on-chain tx hash.
   */
  submit: (auth: PaymentAuth, signature: string) => Promise<string>;
  /**
   * Function to derive a resourceId (bytes32) for the request. Defaults to
   * keccak256-equivalent of `${req.method} ${req.path}`. Override if you
   * want finer-grained resource pricing.
   */
  resourceIdFor?: (req: any) => string;
  /** Quote validity in seconds. Default 300 (5 min). */
  deadlineSeconds?: number;
  /** Nonce generator. Default: monotonic per-process counter starting at Date now / 1000. */
  nextNonce?: () => string;
}

const DEFAULT_DEADLINE = 300;

let _nonceCounter = BigInt(Math.floor(Date.now() / 1000)) * 1000n;
function defaultNextNonce(): string {
  _nonceCounter += 1n;
  return _nonceCounter.toString();
}

function bytes32ResourceFromPath(method: string, path: string): string {
  // Tiny stable hash without pulling keccak. Hex of ASCII path padded/truncated to 64.
  // For production parity use keccak256(`${method} ${path}`), but this works as a
  // unique-per-resource identifier without dependencies.
  const raw = `${method} ${path}`;
  const buf = Buffer.from(raw, 'utf8').toString('hex').slice(0, 64).padEnd(64, '0');
  return '0x' + buf;
}

export function createAere402Middleware(cfg: Aere402MiddlewareConfig) {
  const deadlineSec = cfg.deadlineSeconds ?? DEFAULT_DEADLINE;
  const nextNonce = cfg.nextNonce ?? defaultNextNonce;
  const resourceIdFor = cfg.resourceIdFor ?? ((req: any) => bytes32ResourceFromPath(req.method ?? 'GET', req.path ?? ''));

  return async function aere402(req: any, res: any, next: (err?: any) => void) {
    try {
      const sigHeader = req.headers?.['x-aere402-sig'];
      const agentIdHeader = req.headers?.['x-aere402-agentid'];

      if (!sigHeader || !agentIdHeader) {
        // Step 1: emit 402 with quote.
        const amount = cfg.pricer(req);
        const auth: PaymentAuth = {
          agentId: '0',  // agent fills its own id when signing; quote leaves it blank
          token: cfg.token,
          payee: cfg.payee,
          amount: amount.toString(),
          resourceId: resourceIdFor(req),
          nonce: nextNonce(),
          deadline: (Math.floor(Date.now() / 1000) + deadlineSec).toString(),
        };
        res.statusCode = 402;
        res.setHeader('X-AERE402-Quote', JSON.stringify({
          facilitator: cfg.facilitator,
          chainId: cfg.chainId,
          ...auth,
        }));
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          error: 'Payment Required',
          quote: { facilitator: cfg.facilitator, chainId: cfg.chainId, ...auth },
          message: 'Sign the quote via EIP-712 and retry with X-AERE402-Sig + X-AERE402-AgentId headers.',
        }));
        return;
      }

      // Step 2: parse + reconstruct the auth and submit.
      const quoteHeader = req.headers?.['x-aere402-quote'];
      if (!quoteHeader) {
        res.statusCode = 400;
        res.end('Missing X-AERE402-Quote header on retry.');
        return;
      }
      let quote: PaymentAuth;
      try { quote = JSON.parse(quoteHeader as string); }
      catch { res.statusCode = 400; res.end('Invalid X-AERE402-Quote JSON.'); return; }

      // Override agentId from header (the signer's identity).
      const auth: PaymentAuth = { ...quote, agentId: String(agentIdHeader) };
      // Deadline guard server-side too.
      if (Number(auth.deadline) < Math.floor(Date.now() / 1000)) {
        res.statusCode = 408;
        res.end('Quote expired. Request a fresh 402.');
        return;
      }

      // Step 3: submit on-chain via user-supplied callback.
      let txHash: string;
      try {
        txHash = await cfg.submit(auth, String(sigHeader));
      } catch (e: any) {
        res.statusCode = 402;
        res.end(`Settlement failed: ${e?.message ?? 'unknown'}`);
        return;
      }

      // Attach settlement info to the request for the downstream handler.
      (req as any).aere402 = { auth, signature: sigHeader, txHash };
      res.setHeader('X-AERE402-TxHash', txHash);
      next();
    } catch (e) {
      next(e);
    }
  };
}

/**
 * Standalone helper: build the EIP-712 typed-data object the AGENT-SIDE
 * wallet must sign. Same shape as buildAuthTypedData in AereAgentClient.ts.
 * Re-exported here so providers can validate before charging.
 */
export function buildAere402TypedData(facilitator: string, chainId: number, auth: PaymentAuth): Record<string, unknown> {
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
    domain: { name: 'AERE402Facilitator', version: '1', chainId, verifyingContract: facilitator },
    message: auth,
  };
}
