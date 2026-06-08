export { AereAgentClient, AERE402SettlementClient, buildAuthTypedData } from './AereAgentClient.js';
export type { Eip1193Provider, PaymentAuth as AgentPaymentAuth } from './AereAgentClient.js';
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
