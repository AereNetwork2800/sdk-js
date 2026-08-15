/**
 * state-window.test.ts
 *
 * The fake node below is not invented. It reproduces behaviour measured on
 * 2026-08-01 against https://rpc.aere.network and https://rpc2.aere.network:
 *
 *   depth  <  512   every state call answers
 *   depth >=  512   eth_getBalance   -> null
 *                   eth_getCode      -> null
 *                   eth_getStorageAt -> null
 *                   eth_getProof     -> error -32000 "World state unavailable"
 *                   eth_call         -> error -32603
 *                   eth_getTransactionCount -> "0x0"      <-- the false zero
 *
 * The address and nonce used here are the measured ones: address
 * 0xbeb33d20dfbbd49ec7ac1f617667f1f02dfd6465 signed a transaction with nonce
 * 123,063 in block 8,236,382, and both public endpoints answer 0x0 when asked
 * for its nonce at that block.
 *
 * Test 1 is the PLANTED FAILURE. It asserts that the naive call really does
 * return a well formed zero, so that the rest of the file is proving something
 * that is actually broken rather than guarding a hazard that never existed.
 *
 * Run:  npm run build && node --test dist/test/state-window.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  StateWindowReader,
  StateWindowError,
  assertStateServable,
  DEFAULT_STATE_WINDOW_BLOCKS,
} from '../state-window.js';

const HEAD = 11_804_000;
const WINDOW = 512;

/** Measured: this address signed with nonce 123,063 in block 8,236,382. */
const SIGNER = '0xbeb33d20dfbbd49ec7ac1f617667f1f02dfd6465';
const DEEP_BLOCK = 8_236_382;
const TRUE_NONCE_AT_DEEP_BLOCK = 123_063;

interface FakeNode {
  send: (method: string, params: unknown[]) => Promise<unknown>;
  calls: string[];
  head: number;
}

function fakeNode(opts: { head?: number; headAdvancesBy?: number } = {}): FakeNode {
  const node: FakeNode = { head: opts.head ?? HEAD, calls: [], send: null as never };

  const depthOf = (tag: unknown): number | null => {
    const s = String(tag);
    if (!/^0x[0-9a-fA-F]+$/.test(s)) return null; // latest / pending / earliest
    return node.head - Number.parseInt(s, 16);
  };

  node.send = async (method: string, params: unknown[]) => {
    node.calls.push(method);

    if (method === 'eth_blockNumber') {
      const h = node.head;
      node.head += opts.headAdvancesBy ?? 0; // simulates the tip moving mid-run
      return '0x' + h.toString(16);
    }

    const tagIndex = method === 'eth_getStorageAt' || method === 'eth_getProof' ? 2 : 1;
    const depth = depthOf(params[tagIndex]);
    const pruned = depth !== null && depth >= WINDOW;

    switch (method) {
      case 'eth_getBalance':
        return pruned ? null : '0x1bc16d674ec80000';
      case 'eth_getCode':
        return pruned ? null : '0x60806040';
      case 'eth_getStorageAt':
        return pruned ? null : '0x' + '00'.repeat(31) + '01';
      case 'eth_call':
        if (pruned) throw new Error('-32603 Internal error');
        return '0x' + '00'.repeat(31) + '08';
      case 'eth_getProof':
        if (pruned) throw new Error('-32000 World state unavailable');
        return { accountProof: [] };
      case 'eth_getTransactionCount':
        // THE MEASURED LIE: a well formed zero instead of an error.
        return pruned ? '0x0' : '0x' + TRUE_NONCE_AT_DEEP_BLOCK.toString(16);
      default:
        throw new Error(`unexpected method ${method}`);
    }
  };
  return node;
}

// ---------------------------------------------------------------------------
// 1. PLANTED FAILURE: prove the hazard is real before proving it is guarded.
// ---------------------------------------------------------------------------
test('planted failure: a raw eth_getTransactionCount at depth returns a false zero', async () => {
  const node = fakeNode();
  const raw = await node.send('eth_getTransactionCount', [SIGNER, '0x' + DEEP_BLOCK.toString(16)]);

  assert.equal(raw, '0x0', 'the endpoint under test must answer 0x0 for a pruned nonce');
  assert.equal(Number.parseInt(String(raw), 16), 0);
  assert.notEqual(
    Number.parseInt(String(raw), 16),
    TRUE_NONCE_AT_DEEP_BLOCK,
    'and that zero must be WRONG: the address signed with nonce 123063 in this very block',
  );

  // Contrast: at the same block, the honest calls admit ignorance.
  assert.equal(await node.send('eth_getBalance', [SIGNER, '0x' + DEEP_BLOCK.toString(16)]), null);
  await assert.rejects(() => node.send('eth_getProof', [SIGNER, [], '0x' + DEEP_BLOCK.toString(16)]));
});

// ---------------------------------------------------------------------------
// 2. The guard: a refusal, not a zero.
// ---------------------------------------------------------------------------
test('getTransactionCount at a deep block throws instead of returning 0', async () => {
  const node = fakeNode();
  const reader = new StateWindowReader(node.send);

  await assert.rejects(
    () => reader.getTransactionCount(SIGNER, DEEP_BLOCK),
    (e: unknown) => {
      assert.ok(e instanceof StateWindowError, `expected StateWindowError, got ${e}`);
      assert.equal(e.code, 'STATE_OUTSIDE_WINDOW');
      assert.equal(e.detail.method, 'eth_getTransactionCount');
      assert.equal(e.detail.requestedBlock, DEEP_BLOCK);
      assert.match(e.message, /NOT MEASURED/);
      return true;
    },
  );
});

test('the deep call is never even sent: pre-flight rejects it', async () => {
  const node = fakeNode();
  const reader = new StateWindowReader(node.send);
  await assert.rejects(() => reader.getTransactionCount(SIGNER, DEEP_BLOCK));
  assert.deepEqual(
    node.calls.filter((c) => c !== 'eth_blockNumber'),
    [],
    'no state call should reach a node that cannot answer it',
  );
});

test('every other state read refuses at depth too, none returns a placeholder', async () => {
  const node = fakeNode();
  const reader = new StateWindowReader(node.send);
  await assert.rejects(() => reader.getBalance(SIGNER, DEEP_BLOCK), StateWindowError);
  await assert.rejects(() => reader.getCode(SIGNER, DEEP_BLOCK), StateWindowError);
  await assert.rejects(() => reader.getStorageAt(SIGNER, '0x0', DEEP_BLOCK), StateWindowError);
  await assert.rejects(() => reader.call({ to: SIGNER, data: '0x' }, DEEP_BLOCK), StateWindowError);
});

// ---------------------------------------------------------------------------
// 3. Corroboration: the guard that survives a race past the pre-flight check.
// ---------------------------------------------------------------------------
test('corroboration catches a false zero that slipped past the pre-flight check', async () => {
  // A reader configured with a window far larger than the node really serves.
  // Pre-flight waves the call through; only the companion eth_getBalance saves it.
  const node = fakeNode();
  const reader = new StateWindowReader(node.send, { windowBlocks: 10_000_000, safetyMarginBlocks: 0 });

  await assert.rejects(
    () => reader.getTransactionCount(SIGNER, DEEP_BLOCK),
    (e: unknown) => {
      assert.ok(e instanceof StateWindowError);
      assert.equal(e.detail.reason, 'nonce-not-corroborated');
      assert.equal(e.detail.rawResult, '0x0', 'the refused value must be recorded, not hidden');
      return true;
    },
  );
  assert.ok(node.calls.includes('eth_getBalance'), 'the companion read must actually be issued');
});

test('with corroboration disabled the false zero comes straight back: the guard is load-bearing', async () => {
  const node = fakeNode();
  const reader = new StateWindowReader(node.send, {
    windowBlocks: 10_000_000, safetyMarginBlocks: 0, corroborateNonce: false,
  });
  assert.equal(await reader.getTransactionCount(SIGNER, DEEP_BLOCK), 0);
});

// ---------------------------------------------------------------------------
// 4. The window edge is a race, and the margin is what covers it.
// ---------------------------------------------------------------------------
test('a nominal depth of 511 is refused, because the head moves mid-call', async () => {
  const node = fakeNode();
  const reader = new StateWindowReader(node.send); // margin 8
  await assert.rejects(() => reader.getBalance(SIGNER, HEAD - 511), StateWindowError);
});

test('inside the margin the reader answers normally', async () => {
  const node = fakeNode();
  const reader = new StateWindowReader(node.send);
  assert.equal(await reader.getBalance(SIGNER, HEAD - 100), 2000000000000000000n);
  assert.equal(await reader.getTransactionCount(SIGNER, HEAD - 100), TRUE_NONCE_AT_DEEP_BLOCK);
});

test('symbolic tags are never blocked', async () => {
  const node = fakeNode();
  const reader = new StateWindowReader(node.send);
  assert.equal(await reader.getTransactionCount(SIGNER), TRUE_NONCE_AT_DEEP_BLOCK);
  assert.equal(await reader.getBalance(SIGNER, 'pending'), 2000000000000000000n);
});

// ---------------------------------------------------------------------------
// 5. hasEverSigned, the D-001 question, answered only where it can be answered.
// ---------------------------------------------------------------------------
test('hasEverSigned answers at latest and reports the height it answered at', async () => {
  const node = fakeNode();
  const reader = new StateWindowReader(node.send);
  const r = await reader.hasEverSigned(SIGNER);
  assert.equal(r.signed, true);
  assert.equal(r.nonce, TRUE_NONCE_AT_DEEP_BLOCK);
  assert.equal(r.atBlock, HEAD);
});

// ---------------------------------------------------------------------------
// 6. measureWindow finds the real edge instead of trusting the constant.
// ---------------------------------------------------------------------------
test('measureWindow recovers the 512-block edge from the node itself', async () => {
  const node = fakeNode();
  const reader = new StateWindowReader(node.send);
  const m = await reader.measureWindow(SIGNER, 100_000);
  assert.equal(m.deepestOkDepth, WINDOW - 1);
  assert.equal(m.firstFailDepth, WINDOW);
  assert.equal(DEFAULT_STATE_WINDOW_BLOCKS, WINDOW);
});

// ---------------------------------------------------------------------------
// 7. The free-function guard, for callers that already hold head and block.
// ---------------------------------------------------------------------------
test('assertStateServable throws on depth and stays quiet inside the window', () => {
  assert.throws(() => assertStateServable('eth_getTransactionCount', DEEP_BLOCK, HEAD), StateWindowError);
  assert.doesNotThrow(() => assertStateServable('eth_getBalance', HEAD - 10, HEAD));
});
