// Seedless account descriptor construction + the "upgrade to post-quantum" flow.
//
// createSeedlessAccount(passkey)         -> descriptor with a passkey daily factor
// upgradeToPostQuantum(descriptor, ...)  -> fuses a Falcon-512 quantum-durable root
// predictPqcAccountAddress(...)          -> CREATE2 address of the Falcon-owned
//                                           AerePQCAccount (mirrors the live factory)
//
// The prediction is a pure mirror of AerePQCAccountFactory.predictAddress on chain
// 2800 and is proven byte-identical to the on-chain view in wallet.test.ts.

import { keccak256, AbiCoder, concat, getBytes, hexlify, getAddress } from 'ethers';
import { AERE_MAINNET } from '../addresses.js';
import { SCHEME, LENGTHS } from '../pqc/index.js';
import {
  WALLET_DESCRIPTOR_VERSION,
  type SeedlessAccountDescriptor,
  type PasskeyDailyFactor,
  type WalletAddresses,
  type CustodyMode,
  type FalconRoot,
  type EncryptedFalconKey,
} from './types.js';

/**
 * keccak256 of the AerePQCAccount creation bytecode — the CREATE2 init-code hash
 * every AerePQCAccountFactory account shares (the factory has no constructor
 * args; EntryPoint + verifier are factory immutables). Read live from
 * AerePQCAccountFactory.ACCOUNT_INIT_CODE_HASH() on chain 2800 (2026-07-12) and
 * re-verified against the on-chain predictAddress in wallet.test.ts.
 */
export const AERE_PQC_ACCOUNT_INIT_CODE_HASH =
  '0x05dd938d3980ee22354b9635703e916187d0323259d2c9468954382245bb10ce';

/** Default chain-2800 addresses the seedless wallet binds to. */
export const AERE_WALLET_ADDRESSES: WalletAddresses = {
  entryPoint: AERE_MAINNET.AereEntryPointV2,
  passkeyFactory: AERE_MAINNET.AerePasskeyAccountFactoryV2Fixed,
  pqcAccountFactory: AERE_MAINNET.AerePQCAccountFactory,
  falconVerifier: AERE_MAINNET.AereFalcon512Verifier,
  pqcAttestation: AERE_MAINNET.AerePQCAttestation,
  pqcAccountInitCodeHash: AERE_PQC_ACCOUNT_INIT_CODE_HASH,
};

export interface CreateSeedlessAccountOptions {
  chainId?: number;
  addresses?: WalletAddresses;
}

/**
 * Create a seedless account descriptor from a passkey daily factor. This is the
 * pre-upgrade state: an everyday passkey authority and NO Falcon root yet.
 * No seed phrase is generated or required.
 */
export function createSeedlessAccount(
  passkey: PasskeyDailyFactor,
  opts: CreateSeedlessAccountOptions = {},
): SeedlessAccountDescriptor {
  if (passkey.type !== 'passkey') throw new Error('descriptor: daily factor must be a passkey');
  getAddress(passkey.authorityAddress); // validate checksum/shape
  return {
    version: WALLET_DESCRIPTOR_VERSION,
    chainId: opts.chainId ?? AERE_MAINNET.chainId,
    daily: passkey,
    root: undefined,
    addresses: opts.addresses ?? AERE_WALLET_ADDRESSES,
    postQuantum: false,
  };
}

function assertFalcon512PubKey(pubKey: Uint8Array): void {
  if (pubKey.length !== LENGTHS.falcon512.pubKey || pubKey[0] !== LENGTHS.falcon512.pkHeader) {
    throw new Error(
      `descriptor: Falcon-512 pubKey must be ${LENGTHS.falcon512.pubKey} bytes with 0x09 header`,
    );
  }
}

/**
 * Pure mirror of AerePQCAccountFactory.predictAddress(falconPubKey, salt):
 *   saltMix = keccak256(abi.encode(bytes falconPubKey, uint256 salt))
 *   addr    = keccak256(0xff || factory || saltMix || initCodeHash)[12:]
 * Returns the counterfactual AerePQCAccount address (a checksummed address).
 */
export function predictPqcAccountAddress(
  falconPubKey: Uint8Array,
  salt: bigint,
  factory: string = AERE_WALLET_ADDRESSES.pqcAccountFactory,
  initCodeHash: string = AERE_PQC_ACCOUNT_INIT_CODE_HASH,
): string {
  assertFalcon512PubKey(falconPubKey);
  const saltMix = keccak256(
    AbiCoder.defaultAbiCoder().encode(['bytes', 'uint256'], [hexlify(falconPubKey), salt]),
  );
  const digest = keccak256(concat(['0xff', getAddress(factory), saltMix, initCodeHash]));
  return getAddress('0x' + digest.slice(26));
}

export interface UpgradeOptions {
  /** CREATE2 salt for the AerePQCAccount. Default 0. */
  salt?: bigint;
  /** How the Falcon secret key is custodied. Default 'client-encrypted'. */
  custody?: CustodyMode;
  /** Encrypted secret-key blob to embed when custody === 'client-encrypted'. */
  encryptedKey?: EncryptedFalconKey;
}

/**
 * The one-tap "upgrade my account to post-quantum" flow: fuse a Falcon-512
 * quantum-durable root onto an existing seedless descriptor. Returns a NEW
 * descriptor (does not mutate the input) whose `root` binds:
 *   - the Falcon-512 public key,
 *   - the counterfactual AerePQCAccount it solely owns,
 *   - the custody mode, and
 *   - (for 'client-encrypted') the encrypted key blob.
 *
 * This performs NO transaction. Deploying the AerePQCAccount and recording the
 * upgrade attestation are separate on-chain steps (founder-gated); this builds
 * the material and the counterfactual address only.
 */
export function upgradeToPostQuantum(
  descriptor: SeedlessAccountDescriptor,
  falconPublicKey: Uint8Array,
  opts: UpgradeOptions = {},
): SeedlessAccountDescriptor {
  assertFalcon512PubKey(falconPublicKey);
  const salt = opts.salt ?? 0n;
  const custody = opts.custody ?? 'client-encrypted';
  if (custody === 'client-encrypted') {
    if (!opts.encryptedKey) {
      throw new Error(
        "descriptor: custody 'client-encrypted' requires an encryptedKey blob " +
          '(encrypt the Falcon secret key with encryptFalconSecretKey first)',
      );
    }
    if (opts.encryptedKey.publicKey.toLowerCase() !== hexlify(falconPublicKey).toLowerCase()) {
      throw new Error('descriptor: encryptedKey.publicKey does not match the Falcon root public key');
    }
  }
  const pqcAccount = predictPqcAccountAddress(
    falconPublicKey,
    salt,
    descriptor.addresses.pqcAccountFactory,
    descriptor.addresses.pqcAccountInitCodeHash,
  );
  const root: FalconRoot = {
    scheme: SCHEME.FALCON512,
    publicKey: hexlify(falconPublicKey),
    pqcAccount,
    salt: salt.toString(),
    custody,
    ...(custody === 'client-encrypted' ? { encryptedKey: opts.encryptedKey } : {}),
  };
  return { ...descriptor, root, postQuantum: true };
}
