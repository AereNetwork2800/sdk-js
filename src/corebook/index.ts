// AereCoreBookV0 — native CLOB, one contract per (base, quote) market.
// CoreBookClient is the full read/write client + off-chain lens (depth,
// open-order enumeration, event decoding, price/qty/lock math helpers).
// AereCoreBookClient is the lighter calldata-builder variant.
export * from './CoreBookClient.js';
export * from './AereCoreBookClient.js';
