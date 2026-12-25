export { AereClient, type AereClientOptions } from './client.js';
export { AERE_MAINNET, AERE_COREBOOK, type AereContractName, type CoreBookMarketSymbol } from './addresses.js';

// State-window guard. The public endpoints serve a bounded window of world state
// (measured 512 blocks, about 4m25s) and answer a pruned eth_getTransactionCount
// with 0x0 rather than an error. Read historical state through StateWindowReader
// and you get a value or an exception, never a placeholder.
export {
  StateWindowReader,
  StateWindowError,
  assertStateServable,
  DEFAULT_STATE_WINDOW_BLOCKS,
  DEFAULT_SAFETY_MARGIN_BLOCKS,
  MEASURED_BLOCK_INTERVAL_SECONDS,
} from './state-window.js';
export type {
  JsonRpcSend, BlockTag, StateWindowReaderOptions, StateWindowErrorDetail, StateWindowReason,
} from './state-window.js';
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

// AERE402FacilitatorPQC — HTTP 402 settlement rooted in a Falcon (post-quantum) identity;
// payments authorized by an AereAgentDID session, root lifecycle enforced.
export { AERE402FacilitatorPQCClient, AERE402_FACILITATOR_PQC_ABI,
         PAYMENT_DOMAIN as AERE402_PQC_PAYMENT_DOMAIN } from './agentic/index.js';
export type { AERE402FacilitatorPQCClientOptions, PQCPaymentParams,
              PQCPaymentAuthorization, SettleResult as AERE402PQCSettleResult } from './agentic/index.js';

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

// PQC signing surface — keygen + internal-interface signing + envelope builders
// + ethers v6 wrappers for AerePQCAttestation, AerePQCKeyRegistry (on-chain
// proof-of-possession key registry) and AereAgentDID (Falcon-rooted agent DID),
// driving AERE's LIVE native post-quantum precompiles (Falcon-512/1024, ML-DSA-44,
// SLH-DSA-SHA2-128s) on chain 2800. All four schemes have full pure-JS signing,
// proven interoperable against the live precompiles.
export * from './pqc/index.js';

// Cryptographic-agility — AereCryptoRegistry: the governed algorithmId ->
// {verifier, wire-format, status, gas, successor} table over the 5 live precompiles.
export * from './crypto-agility/index.js';

// PQC-authorized intents — Falcon/ML-DSA-signed ERC-7683 cross-chain orders for
// AereSpokePool.openForPQC: quantum-durable authorization routed through the
// crypto-agility registry (scheme migration with no redeploy). Order-builder + digest.
export * from './intents/index.js';

// Seedless hybrid PQC wallet core — passkey daily factor fused with a Falcon-512
// quantum-durable root (AerePQCAccount), client-side-encrypted key custody, and
// the one-tap "upgrade to post-quantum" attestation. Chain 2800.
export * from './wallet/index.js';

// ERC-7579 modular accounts — session keys + M-of-N social recovery, bound to
// AereEntryPointV2 (chain 2800). Deployed 2026-07-10.
export {
  ModularAccountClient,
  SessionKeyClient,
  SocialRecoveryClient,
  AERE_MODULAR_ADDRESSES,
  AERE_ACCOUNT_INIT_CODE_HASH,
  RECOVERY_DELAY_SECONDS,
  MODULE_TYPE_VALIDATOR,
  MODULE_TYPE_EXECUTOR,
  SELECTOR_NATIVE_TRANSFER,
  ACCOUNT_SELECTORS,
  routeRootSignature,
  routeValidatorSignature,
  eip1193PersonalSign,
  toChecksumAddress,
  encodeExecute as encodeAccountExecute,
  encodeExecuteBatch as encodeAccountExecuteBatch,
  computeUserOpHash,
} from './account/index.js';
export type {
  ModularAccountAddresses,
  ModularAccountClientOptions,
  PackedUserOp,
  GasParams,
  SessionScope,
  SessionPermission,
  SessionInfo,
  ActiveRecovery,
  UserOpSigner,
  ScopeCheck,
  CallStruct,
  Eip1193Provider as AccountEip1193Provider,
} from './account/index.js';

// AerePQCSocialRecoveryModule — quantum-durable M-of-N social recovery for AereModularAccount:
// each guardian is a NIST PQC key in AerePQCKeyRegistry, and a recovery is authorized by
// >= threshold DISTINCT guardians PQC-signing a domain-separated challenge. Repo contract +
// client; the module is not yet deployed to mainnet (see src/addresses.ts).
export {
  AerePQCSocialRecoveryClient,
  AERE_PQC_SOCIAL_RECOVERY_ABI,
  PQC_RECOVERY_DOMAIN,
  PQC_RECOVERY_DELAY_SECONDS,
  PQC_MODULE_TYPE_EXECUTOR,
  pqcRecoveryChallenge,
  signPqcRecoveryLeg,
  encodePqcRecoveryLegs,
  encodePqcGuardianInstallData,
  type PQCRecoveryLeg,
  type PQCGuardianKey,
  type PQCPendingRecovery,
} from './account/index.js';

// Non-custodial post-quantum t-of-n ERC-4337 account (contracts/mpc/AereThresholdAccount.sol).
export {
  AereThresholdAccountClient,
  createThresholdAccount,
  signLeg,
  encodeLegs,
  userOpChallenge as thresholdUserOpChallenge,
  execChallenge as thresholdExecChallenge,
  USEROP_DOMAIN as THRESHOLD_USEROP_DOMAIN,
  EXEC_DOMAIN as THRESHOLD_EXEC_DOMAIN,
  AERE_THRESHOLD_ACCOUNT_ABI,
  AERE_THRESHOLD_ACCOUNT_FACTORY_ABI,
  type Leg,
  type MemberKey,
} from './mpc/AereThresholdAccountClient.js';

// public testnet 28001: addresses, faucet, x402 facilitator, test dollar (2026-09-02)
export * from "./testnet.js";
