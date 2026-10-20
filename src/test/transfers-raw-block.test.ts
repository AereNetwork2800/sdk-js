// Offline tests for transfersToFromRawBlock (0.16.14): watchTransfersTo reads the block as the node serves it, so a block carrying the
// post-quantum transaction type 0x50 (AIP-20) no longer throws, and a deposit made WITH such a transaction is credited.
// The first fixture is the real transaction of chain 2800 block 19,900,028 (2026-09-23), trimmed to the fields the function reads; on that
// block ethers' getBlock(n, true) throws "missing r", which is what made every deposit of the block disappear before 0.16.14.
//
// Run: npm run build && node --test dist/test/transfers-raw-block.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transfersToFromRawBlock } from '../client.js';

const REAL_0X50 = { hash: '0x7cb5bdaceb475a6fee881c6a68aadf69734e78c1fd5648865c4fdde243d602e5', from: '0xa5bd56abf32ab382678e311c12fe14b736153f0c',
  to: '0xa5bd56abf32ab382678e311c12fe14b736153f0c', value: '0x0', type: '0x50', algId: '0x2', nonce: '0x0' };
const USER = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';

test('the real 0x50 block of 2800 is read without throwing; its self-transfer of zero is not a deposit', () => {
  assert.deepEqual(transfersToFromRawBlock({ transactions: [REAL_0X50] }, REAL_0X50.to), []);
});

test('a deposit made WITH a post-quantum transaction (type 0x50) is credited, with its exact value and a checksummed sender', () => {
  const tx = { ...REAL_0X50, hash: '0x' + 'ab'.repeat(32), to: USER, value: '0xde0b6b3a7640000' };
  const got = transfersToFromRawBlock({ transactions: [tx] }, USER.toUpperCase().replace('0X', '0x'));
  assert.equal(got.length, 1);
  assert.equal(got[0].value, 10n ** 18n);
  assert.equal(got[0].from, '0xa5bD56abf32Ab382678e311C12FE14b736153f0c');
});

test('legacy and EIP-1559 deposits to the address are credited; other recipients, zero values and contract creations are not', () => {
  const txs = [
    { hash: '0x01', from: OTHER, to: USER, value: '0x5', type: '0x0' },
    { hash: '0x02', from: OTHER, to: USER, value: '0x7', type: '0x2' },
    { hash: '0x03', from: USER, to: OTHER, value: '0x9', type: '0x2' },
    { hash: '0x04', from: OTHER, to: USER, value: '0x0', type: '0x2' },
    { hash: '0x05', from: OTHER, to: null, value: '0x9', type: '0x2' },
  ];
  const got = transfersToFromRawBlock({ transactions: txs }, USER);
  assert.deepEqual(got.map((x) => [x.hash, x.value]), [['0x01', 5n], ['0x02', 7n]]);
});

test('a block with only transaction hashes (no full transactions) or none at all gives nothing, never throws', () => {
  assert.deepEqual(transfersToFromRawBlock({ transactions: ['0x01' as unknown as never] }, USER), []);
  assert.deepEqual(transfersToFromRawBlock({}, USER), []);
});
