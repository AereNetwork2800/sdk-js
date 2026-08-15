// AERE seedless hybrid PQC wallet core (chain 2800).
//
// A wallet with NO seed phrase: a WebAuthn passkey is the everyday / daily factor
// (behind the Universal-Login / AerePasskeyAccountFactoryV2Fixed stack) and a NIST
// Falcon-512 co-owner is the quantum-durable root (an AerePQCAccount verified by
// the live on-chain AereFalcon512Verifier / AerePQCAttestation precompile).
//
//   createSeedlessAccount(passkey)        -> descriptor (pre-upgrade)
//   generateFalconRoot()                  -> Falcon-512 keypair
//   encryptFalconSecretKey(kp, passphrase)-> client-side-encrypted root key
//   upgradeToPostQuantum(descriptor, pk)  -> one-tap PQC upgrade (fuses the root)
//   buildUpgradeAttestation(...)          -> real Falcon sig binding root->account
//   signPqcAccountUserOp(...)             -> Falcon-signed ERC-4337 userOp
//   verify*Live(...)                      -> read-only precompile verification
//
// See docs/PQC-WALLET-DESIGN.md for the design + the custody recommendation.

export {
  WALLET_DESCRIPTOR_VERSION,
  type CustodyMode,
  type PasskeyDailyFactor,
  type FalconKeypair,
  type EncryptedFalconKey,
  type FalconRoot,
  type WalletAddresses,
  type SeedlessAccountDescriptor,
} from './types.js';

export {
  DEFAULT_PBKDF2_ITERATIONS,
  generateFalconRoot,
  encryptFalconSecretKey,
  decryptFalconSecretKey,
  falconPubKeyHex,
  type EncryptOptions,
} from './falconKeystore.js';

export {
  AERE_PQC_ACCOUNT_INIT_CODE_HASH,
  AERE_WALLET_ADDRESSES,
  createSeedlessAccount,
  predictPqcAccountAddress,
  upgradeToPostQuantum,
  type CreateSeedlessAccountOptions,
  type UpgradeOptions,
} from './descriptor.js';

export {
  UPGRADE_ATTESTATION_DOMAIN,
  upgradeMessageHash,
  buildUpgradeAttestation,
  verifyUpgradeAttestationLive,
  signPqcAccountUserOp,
  verifyPqcAccountUserOpLocal,
  verifyUserOpFalconLegLive,
  type UpgradeAttestation,
  type PqcUserOpSignature,
} from './hybridAuth.js';
