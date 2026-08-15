// AERE cryptographic-agility surface — the governed registry over AERE's five live
// native precompiles (Falcon-512/1024, ML-DSA-44, SLH-DSA-128s, SHAKE256). Integrate
// against this one stable surface and follow scheme deprecations / successors WITHOUT
// redeploying, by routing through resolveActive.

export {
  AereCryptoRegistryClient, AERE_CRYPTO_REGISTRY_ABI, CryptoStatus,
  type AereCryptoRegistryClientOptions, type AlgorithmRow,
} from './AereCryptoRegistryClient.js';

// AereHybridAuthorizer — the CONSUMER over the registry: authorize against "whatever
// scheme is currently ACTIVE" (routes via resolveActive), so a Foundation-governed scheme
// swap migrates every consumer with NO redeploy. Owner-governed default + per-account
// preference with a safe default.
export {
  AereHybridAuthorizerClient, AERE_HYBRID_AUTHORIZER_ABI,
  type AereHybridAuthorizerClientOptions,
} from './AereHybridAuthorizerClient.js';
