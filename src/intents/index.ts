// AERE PQC-authorized intents — Falcon/ML-DSA-signed ERC-7683 cross-chain orders for
// AereSpokePool.openForPQC. Quantum-durable authorization, verified on-chain by AERE's
// live native PQC precompiles routed through the governed crypto-agility registry, so
// scheme migration needs no redeploy. See AerePQCOrderBuilder for the digest + signer.

export {
  AERE_ORDER_DATA_TYPE, PQC_ORDER_TYPEHASH, PQC_SCHEME,
  encodeAereV3OrderData, buildPQCGaslessOrder, pqcOrderDigest,
  buildAndSignPQCOrder, buildAndSignPQCOrderWithSigner, generateOrderKey,
} from './AerePQCOrderBuilder.js';

export type {
  AereV3OrderData, PQCGaslessOrder, BuildOrderParams,
  SignedPQCOrder, PQCDigestSigner,
} from './AerePQCOrderBuilder.js';
