/**
 * state-window.ts — refuse to answer a state question the node cannot answer.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The public Aere Network RPC endpoints serve a BOUNDED window of historical
 * world state. Measured on 2026-08-01 against both https://rpc.aere.network and
 * https://rpc2.aere.network by binary search on depth:
 *
 *     depth 511  ->  answered
 *     depth 512  ->  not answered
 *
 * At the measured 517 ms block interval that is about 4 minutes 25 seconds of
 * history. Block bodies, receipts and logs go back to genesis; WORLD STATE does
 * not. This is normal for a pruning node and it is not a defect.
 *
 * The defect is in HOW the node says no. Measured at the same block, on the same
 * node, in the same second:
 *
 *     eth_getProof             ->  error -32000 "World state unavailable"   honest
 *     eth_getBalance           ->  result: null                              honest
 *     eth_getCode              ->  result: null                              honest
 *     eth_getStorageAt         ->  result: null                              honest
 *     eth_call                 ->  error -32603                              honest
 *     eth_getTransactionCount  ->  result: "0x0"                             A LIE
 *
 * A nonce of zero is not a missing answer. It is a well formed, correctly typed,
 * non-null claim that reads "this address has never signed anything". A caller
 * cannot tell it apart from a brand new account without already knowing the depth
 * of the window, which is exactly the thing the caller is trying to avoid needing
 * to know.
 *
 * Proof that "0x0" is false rather than merely stale, taken from a block body so
 * that it does not itself depend on world state:
 *
 *     block 8,236,382 contains tx
 *     0xbfd3620dc705cc1dbf5bf747c02f71f0d4f68227ab8b5ccafe3de15955587ce3
 *     from 0xbeb33d20dfbbd49ec7ac1f617667f1f02dfd6465 with nonce 0x1e0b7 = 123,063
 *
 *     eth_getTransactionCount(0xbeb33d20…, 0x7dad5e) -> "0x0" on both endpoints
 *
 * WHAT THIS MODULE GUARANTEES
 * ---------------------------
 * Every read here either returns a value the node actually holds, or throws
 * StateWindowError. It never returns a placeholder. A tool that cannot measure
 * must say so; a wrong answer is worse than no answer.
 *
 * Three independent guards, because any one of them alone has a hole:
 *
 *   1. PRE-FLIGHT. Numeric block tags are compared against the head before the
 *      call is made. Deeper than the window, the call is not even sent.
 *   2. POST-FLIGHT. A null / "0x" result is treated as "the node does not hold
 *      this", never coerced to zero, empty or false.
 *   3. CORROBORATION. eth_getTransactionCount is never trusted on a numeric tag
 *      on its own. A companion eth_getBalance is issued at the SAME tag; that
 *      call is honest about missing state, so if it comes back null the nonce is
 *      discarded. This is what turns the lie back into a refusal.
 *
 * The window edge is a RACE, not a fence: a read launched at nominal depth 511
 * has been observed to land outside the window because the head advanced between
 * eth_blockNumber and the read. Hence SAFETY_MARGIN_BLOCKS.
 *
 * Read-only. This module sends no transactions and holds no keys.
 */

/** Measured 2026-08-01 on rpc.aere.network and rpc2.aere.network: 511 answers, 512 does not. */
export const DEFAULT_STATE_WINDOW_BLOCKS = 512;

/**
 * Blocks held back from the nominal edge. The edge is racy: the head can advance
 * between reading it and issuing the state call, which is how a nominal depth of
 * 511 was measured falling outside the window.
 */
export const DEFAULT_SAFETY_MARGIN_BLOCKS = 8;

/** Measured 2026-08-01 over 2000 blocks: 0.5175 s. Used only for human-readable messages. */
export const MEASURED_BLOCK_INTERVAL_SECONDS = 0.5175;

export type StateWindowReason =
  | 'requested-block-outside-window'
  | 'node-returned-null'
  | 'nonce-not-corroborated';

export interface StateWindowErrorDetail {
  reason: StateWindowReason;
  method: string;
  requestedBlock?: number;
  head?: number;
  depth?: number;
  windowBlocks: number;
  safetyMarginBlocks: number;
  /** What the node literally returned, when it returned something. Kept so callers can report it. */
  rawResult?: unknown;
}

/**
 * Thrown instead of returning a placeholder. Catching this and substituting a
 * zero re-introduces exactly the bug this module exists to remove; if you need a
 * value for a deep block, use an archive node, not a default.
 */
export class StateWindowError extends Error {
  readonly code = 'STATE_OUTSIDE_WINDOW' as const;
  readonly detail: StateWindowErrorDetail;

  constructor(detail: StateWindowErrorDetail) {
    super(StateWindowError.describe(detail));
    this.name = 'StateWindowError';
    this.detail = detail;
  }

  static describe(d: StateWindowErrorDetail): string {
    const windowSeconds = Math.round(d.windowBlocks * MEASURED_BLOCK_INTERVAL_SECONDS);
    const where =
      d.requestedBlock != null && d.head != null
        ? ` Requested block ${d.requestedBlock} at depth ${d.depth} below head ${d.head}.`
        : '';
    const why = {
      'requested-block-outside-window':
        'The requested block is deeper than the world-state window this endpoint serves.',
      'node-returned-null':
        'The node returned no state for the requested block, which means it no longer holds it.',
      'nonce-not-corroborated':
        'eth_getTransactionCount returned a value, but a companion eth_getBalance at the same block returned null, ' +
        'so the node does not hold the state at that height and the nonce is not real. ' +
        'This endpoint answers 0x0 for a pruned nonce, which is indistinguishable from a never-used account.',
    }[d.reason];
    return (
      `${d.method}: state unavailable, refusing to guess.${where} ` +
      `This endpoint serves about ${d.windowBlocks} blocks of world state, roughly ${windowSeconds} seconds. ` +
      `${why} ` +
      `NOT MEASURED is the correct value here. Block bodies, receipts and logs remain available at any depth.`
    );
  }
}

/** Minimal JSON-RPC surface. An ethers v6 provider satisfies this via provider.send. */
export type JsonRpcSend = (method: string, params: unknown[]) => Promise<unknown>;

export type BlockTag = number | bigint | 'latest' | 'pending' | 'earliest' | string;

export interface StateWindowReaderOptions {
  /** Blocks of world state the endpoint serves. Default 512 (measured). */
  windowBlocks?: number;
  /** Blocks held back from the edge to survive the head advancing mid-call. Default 8. */
  safetyMarginBlocks?: number;
  /**
   * Issue a companion eth_getBalance alongside eth_getTransactionCount on numeric
   * tags. Default true. Turning this off restores the false-zero hazard.
   */
  corroborateNonce?: boolean;
}

function isNumericTag(tag: BlockTag): tag is number | bigint | string {
  if (typeof tag === 'number' || typeof tag === 'bigint') return true;
  if (typeof tag !== 'string') return false;
  return /^0x[0-9a-fA-F]+$/.test(tag) || /^[0-9]+$/.test(tag);
}

function tagToNumber(tag: number | bigint | string): number {
  if (typeof tag === 'number') return tag;
  if (typeof tag === 'bigint') return Number(tag);
  return tag.startsWith('0x') ? Number.parseInt(tag, 16) : Number.parseInt(tag, 10);
}

function toHexTag(tag: BlockTag): string {
  if (isNumericTag(tag)) return '0x' + tagToNumber(tag).toString(16);
  return String(tag);
}

/** A result the node gave us that means "I do not hold this", not "the value is zero". */
function isAbsent(v: unknown): boolean {
  return v === null || v === undefined || v === '0x';
}

/**
 * Reads world state, or refuses. Never returns a placeholder.
 *
 * @example
 *   const reader = new StateWindowReader((m, p) => provider.send(m, p));
 *   await reader.getTransactionCount(addr);                 // fine, tag defaults to latest
 *   await reader.getTransactionCount(addr, 8_236_382);      // throws StateWindowError
 */
export class StateWindowReader {
  readonly windowBlocks: number;
  readonly safetyMarginBlocks: number;
  readonly corroborateNonce: boolean;
  private readonly send: JsonRpcSend;

  constructor(send: JsonRpcSend, opts: StateWindowReaderOptions = {}) {
    this.send = send;
    this.windowBlocks = opts.windowBlocks ?? DEFAULT_STATE_WINDOW_BLOCKS;
    this.safetyMarginBlocks = opts.safetyMarginBlocks ?? DEFAULT_SAFETY_MARGIN_BLOCKS;
    this.corroborateNonce = opts.corroborateNonce ?? true;
  }

  /** Build from anything with an ethers-style .send(method, params). */
  static fromProvider(provider: { send: (m: string, p: unknown[]) => Promise<unknown> }, opts: StateWindowReaderOptions = {}): StateWindowReader {
    return new StateWindowReader((m, p) => provider.send(m, p), opts);
  }

  async head(): Promise<number> {
    const h = await this.send('eth_blockNumber', []);
    return Number.parseInt(String(h), 16);
  }

  /** The shallowest block this reader will accept right now. Useful for pinning a run. */
  async oldestServableBlock(): Promise<number> {
    const head = await this.head();
    return head - (this.windowBlocks - this.safetyMarginBlocks) + 1;
  }

  /**
   * True when the tag is servable right now. Symbolic tags are always servable.
   * Racy by nature; the reader re-checks on every call, so prefer the reads.
   */
  async isWithinWindow(tag: BlockTag): Promise<boolean> {
    if (!isNumericTag(tag)) return true;
    const head = await this.head();
    return head - tagToNumber(tag) < this.windowBlocks - this.safetyMarginBlocks;
  }

  /** Guard 1: pre-flight. Throws before the call is sent. */
  private async assertServable(method: string, tag: BlockTag): Promise<void> {
    if (!isNumericTag(tag)) return;
    const n = tagToNumber(tag);
    const head = await this.head();
    const depth = head - n;
    if (depth >= this.windowBlocks - this.safetyMarginBlocks) {
      throw new StateWindowError({
        reason: 'requested-block-outside-window',
        method,
        requestedBlock: n,
        head,
        depth,
        windowBlocks: this.windowBlocks,
        safetyMarginBlocks: this.safetyMarginBlocks,
      });
    }
  }

  /** Guard 2: post-flight. A null is a refusal, never a zero. */
  private assertPresent(method: string, tag: BlockTag, raw: unknown): void {
    if (!isAbsent(raw)) return;
    throw new StateWindowError({
      reason: 'node-returned-null',
      method,
      requestedBlock: isNumericTag(tag) ? tagToNumber(tag) : undefined,
      windowBlocks: this.windowBlocks,
      safetyMarginBlocks: this.safetyMarginBlocks,
      rawResult: raw,
    });
  }

  async getBalance(address: string, tag: BlockTag = 'latest'): Promise<bigint> {
    await this.assertServable('eth_getBalance', tag);
    const raw = await this.send('eth_getBalance', [address, toHexTag(tag)]);
    this.assertPresent('eth_getBalance', tag, raw);
    return BigInt(String(raw));
  }

  async getCode(address: string, tag: BlockTag = 'latest'): Promise<string> {
    await this.assertServable('eth_getCode', tag);
    const raw = await this.send('eth_getCode', [address, toHexTag(tag)]);
    // "0x" is a legitimate answer here (an account with no code), so only null counts as absent.
    if (raw === null || raw === undefined) {
      this.assertPresent('eth_getCode', tag, raw);
    }
    return String(raw);
  }

  async getStorageAt(address: string, slot: string, tag: BlockTag = 'latest'): Promise<string> {
    await this.assertServable('eth_getStorageAt', tag);
    const raw = await this.send('eth_getStorageAt', [address, slot, toHexTag(tag)]);
    this.assertPresent('eth_getStorageAt', tag, raw);
    return String(raw);
  }

  async call(tx: Record<string, unknown>, tag: BlockTag = 'latest'): Promise<string> {
    await this.assertServable('eth_call', tag);
    const raw = await this.send('eth_call', [tx, toHexTag(tag)]);
    this.assertPresent('eth_call', tag, raw);
    return String(raw);
  }

  /**
   * The dangerous one. On a numeric tag this issues a companion eth_getBalance at
   * the same block and discards the nonce if that companion comes back null,
   * because this endpoint answers a pruned nonce with 0x0 rather than an error.
   *
   * Guard 3. Without it, a caller that happens to race past the pre-flight check
   * gets a well formed 0 and believes it.
   */
  async getTransactionCount(address: string, tag: BlockTag = 'latest'): Promise<number> {
    await this.assertServable('eth_getTransactionCount', tag);
    const raw = await this.send('eth_getTransactionCount', [address, toHexTag(tag)]);
    this.assertPresent('eth_getTransactionCount', tag, raw);

    if (this.corroborateNonce && isNumericTag(tag)) {
      const witness = await this.send('eth_getBalance', [address, toHexTag(tag)]);
      if (isAbsent(witness)) {
        throw new StateWindowError({
          reason: 'nonce-not-corroborated',
          method: 'eth_getTransactionCount',
          requestedBlock: tagToNumber(tag),
          windowBlocks: this.windowBlocks,
          safetyMarginBlocks: this.safetyMarginBlocks,
          rawResult: raw,
        });
      }
    }
    return Number.parseInt(String(raw), 16);
  }

  /**
   * The question behind open finding D-001: has this address ever signed anything?
   *
   * Answered ONLY at latest, because that is the only height at which this
   * endpoint's nonce answer is trustworthy. Returns the evidence alongside the
   * verdict so the caller can quote it.
   */
  async hasEverSigned(address: string): Promise<{
    signed: boolean;
    nonce: number;
    atBlock: number;
    method: string;
  }> {
    const atBlock = await this.head();
    const nonce = await this.getTransactionCount(address, 'latest');
    return {
      signed: nonce > 0,
      nonce,
      atBlock,
      method: 'eth_getTransactionCount at latest; deep tags are refused because this endpoint answers 0x0 for pruned state',
    };
  }

  /**
   * Measure the real window instead of trusting the constant. Binary search on
   * depth using eth_getBalance, which is honest about missing state. Re-reads the
   * head at every step so the moving tip does not skew the result.
   *
   * Costs about 2 * log2(maxDepth) RPC calls. Read-only.
   */
  async measureWindow(address = '0x0000000000000000000000000000000000000000', maxDepth = 1_000_000): Promise<{
    head: number;
    deepestOkDepth: number;
    firstFailDepth: number;
  }> {
    const probe = async (depth: number): Promise<{ ok: boolean; head: number }> => {
      const head = await this.head();
      const raw = await this.send('eth_getBalance', [address, '0x' + (head - depth).toString(16)]).catch(() => null);
      return { ok: !isAbsent(raw), head };
    };

    let lo = 0;
    let hi = maxDepth;
    let head = await this.head();
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const r = await probe(mid);
      head = r.head;
      if (r.ok) lo = mid;
      else hi = mid;
    }
    return { head, deepestOkDepth: lo, firstFailDepth: hi };
  }
}

/**
 * Free function for callers that already have a block number and a head and just
 * want the guard. Throws StateWindowError; returns void on success.
 */
export function assertStateServable(
  method: string,
  requestedBlock: number,
  head: number,
  windowBlocks = DEFAULT_STATE_WINDOW_BLOCKS,
  safetyMarginBlocks = DEFAULT_SAFETY_MARGIN_BLOCKS,
): void {
  const depth = head - requestedBlock;
  if (depth >= windowBlocks - safetyMarginBlocks) {
    throw new StateWindowError({
      reason: 'requested-block-outside-window',
      method,
      requestedBlock,
      head,
      depth,
      windowBlocks,
      safetyMarginBlocks,
    });
  }
}
