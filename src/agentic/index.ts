export { AereAgentClient, AERE402SettlementClient, buildAuthTypedData } from './AereAgentClient.js';
export type { Eip1193Provider, PaymentAuth as AgentPaymentAuth } from './AereAgentClient.js';

// AERE402FacilitatorPQC — HTTP 402 agentic settlement rooted in a Falcon (post-quantum)
// identity: payments authorized by an AereAgentDID session; a rotated/revoked Falcon root
// instantly halts all downstream payments. Repo-only build (no mainnet default address).
export {
  AERE402FacilitatorPQCClient, AERE402_FACILITATOR_PQC_ABI, PAYMENT_DOMAIN,
} from './AERE402FacilitatorPQCClient.js';
export type {
  AERE402FacilitatorPQCClientOptions, PQCPaymentParams, PQCPaymentAuthorization, SettleResult,
} from './AERE402FacilitatorPQCClient.js';
export { createAere402Middleware, buildAere402TypedData } from './AERE402Middleware.js';
export type { Aere402MiddlewareConfig, PaymentAuth } from './AERE402Middleware.js';

// 2026-06-08 ship batch — accountability + AI Act + portable memory.
export {
  AereAgentBondClient,
  AereAIReputationClient,
  AereInferNetClient,
  AereAgentMemoryVaultClient,
} from './NewAgenticClients.js';
export type {
  BondInfo,
  AgentStats,
  Permission as MemoryVaultPermission,
  MemEntry,
} from './NewAgenticClients.js';
