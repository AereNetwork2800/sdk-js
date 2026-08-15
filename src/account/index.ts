// AereModularAccount SDK — ERC-7579-style modular smart accounts on AERE
// chain 2800: session keys + M-of-N social recovery, bound to AereEntryPointV2.
//
//   Factory   AereModularAccountFactory  0xE3f45Ed4a81f982fF25ad172A72456a1833a440E
//   Account   AereModularAccount         (CREATE2 per (rootOwner, salt))
//   Validator AereSessionKeyValidatorV2  0xC06EAe63Ed12307F56A1506917C48C027D8852ff (module type 1; audited, supersedes flawed V1 0x6e03A3D7…0D26)
//   Recovery  AereSocialRecoveryModule   0x077514DB2a85F239145537e8334CC99d42c9D812 (module type 2)
//   EntryPoint AereEntryPointV2          0x8D6f40598d552fF0Cb358b6012cF4227B86aF770
//
// Signature routing enforced by AereModularAccount:
//   0x00 || 65-byte ECDSA(personal_sign(userOpHash))          -> root owner
//   0x01 || validator(20) || 65-byte ECDSA                    -> validator module

export {
  ModularAccountClient,
  AERE_MODULAR_ADDRESSES,
  AERE_ACCOUNT_INIT_CODE_HASH,
  toChecksumAddress,
  routeRootSignature,
  routeValidatorSignature,
  eip1193PersonalSign,
  type ModularAccountAddresses,
  type ModularAccountClientOptions,
} from './ModularAccountClient.js';

export { SessionKeyClient, type ScopeCheck } from './SessionKeyClient.js';
export { SocialRecoveryClient, RECOVERY_DELAY_SECONDS } from './SocialRecoveryClient.js';

export {
  AerePQCSocialRecoveryClient,
  AERE_PQC_SOCIAL_RECOVERY_ABI,
  RECOVERY_DOMAIN as PQC_RECOVERY_DOMAIN,
  RECOVERY_DELAY_SECONDS as PQC_RECOVERY_DELAY_SECONDS,
  MODULE_TYPE_EXECUTOR as PQC_MODULE_TYPE_EXECUTOR,
  recoveryChallenge as pqcRecoveryChallenge,
  signRecoveryLeg as signPqcRecoveryLeg,
  encodeLegs as encodePqcRecoveryLegs,
  encodeGuardianInstallData as encodePqcGuardianInstallData,
  type Leg as PQCRecoveryLeg,
  type GuardianKey as PQCGuardianKey,
  type PendingRecovery as PQCPendingRecovery,
} from './AerePQCSocialRecoveryClient.js';

export {
  SEL as ACCOUNT_SELECTORS,
  encodeExecute,
  encodeExecuteBatch,
  encodeSessionScope,
  encodeRecoveryInit,
  computeUserOpHash,
  type CallStruct,
} from './abi.js';

export { keccak256Hex, keccak256Utf8 } from './hash.js';

export {
  MODULE_TYPE_VALIDATOR,
  MODULE_TYPE_EXECUTOR,
  SELECTOR_NATIVE_TRANSFER,
  type Eip1193Provider,
  type PackedUserOp,
  type GasParams,
  type SessionScope,
  type SessionPermission,
  type SessionInfo,
  type ActiveRecovery,
  type UserOpSigner,
} from './types.js';
