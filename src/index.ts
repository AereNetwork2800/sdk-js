export { AereClient, type AereClientOptions } from './client.js';
export { AERE_MAINNET, AERE_COREBOOK, type AereContractName, type CoreBookMarketSymbol } from './addresses.js';
export {
  ERC20_ABI, WAERE_ABI, STAKING_V2_ABI, STAKING_V1_ABI, LENDING_ABI, STABLE_ABI,
  IDENTITY_ABI, BRIDGE_ABI, FAUCET_ABI, SWAP_FACTORY_ABI, SWAP_PAIR_ABI, LIGHTNING_CHANNELS_ABI,
} from './abis.js';

// Week-1 flywheel clients — sAERE receipt vault + AereSink immutable router.
// Ship Q3 2026 (post audit contests).
export * from './sink/index.js';
export * from './saere/index.js';

// AereCoreBookV0 — native CLOB (R6-hardened: claim/sweepDust/protected entrypoints).
export * from './corebook/index.js';

// Wave-1 lending — isolated single-pair money markets + BadDebt insurance.
export { LendingMarketClient, AereInsuranceFundClient, RWATransferAdapterClient } from './lending/index.js';
export type { LendingMarketConfig } from './lending/index.js';

// Month 2-4 — Rollup-as-a-Service registry.
export { AereRaaSFactoryClient, AereRollupSettlementClient } from './raas/index.js';

// AERE402 agentic settlement — registry + facilitator + Express middleware.
export { AereAgentClient, AERE402SettlementClient, buildAuthTypedData,
         createAere402Middleware, buildAere402TypedData } from './agentic/index.js';
export type { Aere402MiddlewareConfig, PaymentAuth, AgentPaymentAuth, Eip1193Provider } from './agentic/index.js';

// Compliance primitives — AereProof v0 + ZKScreen + AIProof.
export { AereSanctionsRegistryClient, ChainalysisOracleWrapperClient,
         AereTravelRuleHashRegistryClient, AereForensicEventRegistryClient,
         AereZKScreenClient, AereAIProofClient } from './compliance/index.js';

// AereStateChannels — bidirectional payment channels + HTLC (Lightning-EVM).
export { AereStateChannelsClient } from './channels/index.js';
export type { ChannelState } from './channels/index.js';

// MiCA Article 78 best-execution receipts — on-chain CASP commitments.
export { BestExClient, OrderType, ClientClass } from './bestex/index.js';
export type { BestExConfig, Receipt as BestExReceipt, CaspRegistration } from './bestex/index.js';

// 2026-06-08 ship batch — agentic accountability + EU AI Act + portable memory.
export {
  AereAgentBondClient,
  AereAIReputationClient,
  AereInferNetClient,
  AereAgentMemoryVaultClient,
} from './agentic/index.js';
export type {
  BondInfo,
  AgentStats,
  MemoryVaultPermission,
  MemEntry,
} from './agentic/index.js';
export {
  AereAttestationGatewayClient,
  AereCompliancePoolClient,
} from './compliance/index.js';
