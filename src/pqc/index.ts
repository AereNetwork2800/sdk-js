// AERE PQC signing surface — the SDK helper for AERE's LIVE native post-quantum
// verification precompiles on chain 2800, via the AerePQCAttestation registry.
//
// Full pure-JS signing (keygen + internal-interface sign + local verify) for all
// four schemes, proven interoperable against the live precompiles:
//   1 = Falcon-512, 2 = Falcon-1024, 3 = ML-DSA-44, 4 = SLH-DSA-SHA2-128s.

export {
  SCHEME, SCHEME_NAME, JS_SIGNABLE, LENGTHS,
  keygen, signInternal, verifyLocal,
  type SchemeId, type PqcKeyPair,
} from './schemes.js';

export {
  FALCON_NONCE_LEN,
  falconDetachedHeader, falconEsigHeader,
  falconDetachedToEnvelope, falconEnvelopeToDetached,
  mldsaEnvelope, slhdsaEnvelope, assertPubKey,
} from './envelope.js';

export {
  AerePQCClient, AERE_PQC_ATTESTATION_ABI, CHALLENGE_DOMAIN,
  type AerePQCClientOptions, type RegisteredKey, type AttestationRecord, type SignAndAttestResult,
} from './AerePQCClient.js';

// AerePQCKeyRegistry — permissionless PQC public-key registry with on-chain
// proof-of-possession (registerKeyWithPoP reuses the src/pqc signer). Chain 2800.
export {
  AerePQCKeyRegistryClient, AERE_PQC_KEY_REGISTRY_ABI, POP_DOMAIN, KeyStatus,
  type AerePQCKeyRegistryClientOptions, type KeyRecord,
  type RegisterKeyPoP, type RegisterKeyResult,
} from './AerePQCKeyRegistryClient.js';

// AereAgentDID — Falcon-rooted AI-agent DID: Falcon-PoP-gated session issuance +
// secp256k1 session-key authorization. Chain 2800.
export {
  AereAgentDIDClient, AERE_AGENT_DID_ABI, SESSION_DOMAIN, ACTION_DOMAIN,
  type AereAgentDIDClientOptions, type AgentRecord, type SessionRecord, type SessionParams,
  type IssueSessionPoP, type IssueSessionResult, type ActionAuthorization, type AuthorizeResult,
} from './AereAgentDIDClient.js';

// AereAgentActionReceipt — PQC-anchored, publicly verifiable AI provenance: an agent
// commits an output hash signed by a DID session key, cross-wired to its AereAgentBond
// stake + AereAIReputation score. Chain 2800.
export {
  AereAgentActionReceiptClient, AERE_AGENT_ACTION_RECEIPT_ABI, RECEIPT_DOMAIN,
  type AereAgentActionReceiptClientOptions, type ReceiptRecord, type ReceiptVerification,
  type ReceiptProvenance, type ReceiptSignature, type EmitReceiptResult,
} from './AereAgentActionReceiptClient.js';
