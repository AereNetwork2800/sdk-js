// AerePQCOrderBuilder — build and sign post-quantum-authorized ERC-7683 cross-chain
// orders for AereSpokePool.openForPQC (chain 2800).
//
// A PQC order is the same ERC-7683 gasless-order shape as the ECDSA path, except the
// authorization is a NIST post-quantum signature (Falcon-512/1024, ML-DSA-44,
// SLH-DSA-128s) over the EIP-712 order digest, verified on-chain by AERE's live native
// PQC precompiles routed through the governed AereCryptoRegistry. So the intent is
// quantum-durable end to end, and a Foundation scheme swap migrates the accepted scheme
// with NO redeploy (the on-chain resolveActive route does the migration).
//
// This module is PURE byte assembly + a signing call. The digest is computed byte-for-
// byte the way AerePQCOrderAuthorizer.orderDigest does (EIP-712, domain "AerePQCOrder"
// v1, verifyingContract = the SETTLER), so a signature this builder produces authorizes
// exactly the order the pool will open. Signing reuses the audited src/pqc signer, which
// returns the exact wire-format signature envelope the registry expects.

import {
  AbiCoder, concat, getBytes, hexlify, keccak256, toUtf8Bytes, zeroPadValue,
  type BytesLike,
} from 'ethers';
import { SCHEME, type SchemeId, signInternal, verifyLocal, keygen } from '../pqc/index.js';

const abi = AbiCoder.defaultAbiCoder();

/** The order-data discriminator AereSpokePool routes: keccak256("AereV3Order"). */
export const AERE_ORDER_DATA_TYPE = keccak256(toUtf8Bytes('AereV3Order'));

/** EIP-712 constants, identical to AerePQCOrderAuthorizer. */
const EIP712_DOMAIN_TYPEHASH = keccak256(
  toUtf8Bytes('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'),
);
const DOMAIN_NAME = keccak256(toUtf8Bytes('AerePQCOrder'));
const DOMAIN_VERSION = keccak256(toUtf8Bytes('1'));
export const PQC_ORDER_TYPEHASH = keccak256(
  toUtf8Bytes(
    'AerePQCOrder(address user,uint256 nonce,uint256 originChainId,uint32 openDeadline,uint32 fillDeadline,uint256 algorithmId,bytes32 orderDataType,bytes32 orderDataHash,bytes32 pubKeyHash)',
  ),
);

/** The AereV3Order intent payload carried in `orderData`. */
export interface AereV3OrderData {
  inputToken: string;
  inputAmount: bigint;
  outputToken: string;
  outputAmount: bigint;
  /** 20-byte destination recipient address (encoded left-padded to bytes32). */
  recipient: string;
  destinationChainId: bigint | number;
}

/** The PQCGaslessOrder the contract expects (struct field order preserved). */
export interface PQCGaslessOrder {
  user: string;
  nonce: bigint;
  originChainId: bigint;
  openDeadline: number;
  fillDeadline: number;
  /** requested crypto-agility registry id; 0 means "use the authorizer default". */
  algorithmId: bigint;
  orderDataType: string;
  orderData: string;
}

/** Inputs to assemble a PQCGaslessOrder. */
export interface BuildOrderParams {
  user: string;
  nonce: bigint | number;
  originChainId: bigint | number;
  openDeadline: number;
  fillDeadline: number;
  algorithmId?: bigint | number; // default 0 => authorizer default
  order: AereV3OrderData;
}

/** ABI-encode the AereV3Order `orderData` blob exactly as the pool decodes it. */
export function encodeAereV3OrderData(o: AereV3OrderData): string {
  return abi.encode(
    ['address', 'uint256', 'address', 'uint256', 'bytes32', 'uint64'],
    [o.inputToken, o.inputAmount, o.outputToken, o.outputAmount, zeroPadValue(o.recipient, 32), o.destinationChainId],
  );
}

/** Assemble a {@link PQCGaslessOrder} (no signing) from high-level inputs. */
export function buildPQCGaslessOrder(p: BuildOrderParams): PQCGaslessOrder {
  return {
    user: p.user,
    nonce: BigInt(p.nonce),
    originChainId: BigInt(p.originChainId),
    openDeadline: p.openDeadline,
    fillDeadline: p.fillDeadline,
    algorithmId: BigInt(p.algorithmId ?? 0),
    orderDataType: AERE_ORDER_DATA_TYPE,
    orderData: encodeAereV3OrderData(p.order),
  };
}

/**
 * Compute the EIP-712 order digest (the 32-byte message the PQC key signs), byte-for-
 * byte identical to AerePQCOrderAuthorizer.orderDigest.
 * @param settler  the consuming AereSpokePool address (EIP-712 verifyingContract).
 * @param chainId  the settler's chain id (block.chainid at verification time).
 * @param order    the PQCGaslessOrder.
 * @param pubKey   the authorized post-quantum public key.
 */
export function pqcOrderDigest(settler: string, chainId: bigint | number, order: PQCGaslessOrder, pubKey: BytesLike): string {
  const domainSeparator = keccak256(
    abi.encode(
      ['bytes32', 'bytes32', 'bytes32', 'uint256', 'address'],
      [EIP712_DOMAIN_TYPEHASH, DOMAIN_NAME, DOMAIN_VERSION, BigInt(chainId), settler],
    ),
  );
  const structHash = keccak256(
    abi.encode(
      ['bytes32', 'address', 'uint256', 'uint256', 'uint32', 'uint32', 'uint256', 'bytes32', 'bytes32', 'bytes32'],
      [
        PQC_ORDER_TYPEHASH,
        order.user,
        order.nonce,
        order.originChainId,
        order.openDeadline,
        order.fillDeadline,
        order.algorithmId,
        order.orderDataType,
        keccak256(order.orderData),
        keccak256(hexlify(pubKey)),
      ],
    ),
  );
  return keccak256(concat(['0x1901', domainSeparator, structHash]));
}

/** A signed PQC order, ready to submit to AereSpokePool.openForPQC(order, pubKey, signature). */
export interface SignedPQCOrder {
  order: PQCGaslessOrder;
  /** hex public key (the funder must have bound this via bindPQCKey). */
  pubKey: string;
  /** hex signature envelope in the registry wire format for `scheme`. */
  signature: string;
  /** the order digest that was signed. */
  digest: string;
  /** the scheme the signature was produced under. */
  scheme: SchemeId;
}

/**
 * A pluggable signer over the order digest, for HSM / keystore custody. It receives the
 * 32-byte digest and must return the registry wire-format signature envelope.
 */
export type PQCDigestSigner = (digest: Uint8Array) => Uint8Array | Promise<Uint8Array>;

/**
 * Build AND sign a PQC order with a raw secret key using the audited src/pqc signer.
 * Returns everything openForPQC needs. Locally verifies the envelope before returning
 * (fail-fast: a malformed key or scheme mismatch throws here, not on-chain).
 */
export function buildAndSignPQCOrder(args: {
  settler: string;
  chainId: bigint | number;
  scheme: SchemeId;
  publicKey: BytesLike;
  secretKey: BytesLike;
  params: BuildOrderParams;
}): SignedPQCOrder {
  const order = buildPQCGaslessOrder(args.params);
  const pubKey = hexlify(args.publicKey);
  const digest = pqcOrderDigest(args.settler, args.chainId, order, pubKey);
  const digestBytes = getBytes(digest);
  const sig = signInternal(args.scheme, digestBytes, getBytes(args.secretKey));
  if (!verifyLocal(args.scheme, digestBytes, sig, getBytes(args.publicKey))) {
    throw new Error('AerePQCOrderBuilder: locally-produced signature failed local verification');
  }
  return { order, pubKey, signature: hexlify(sig), digest, scheme: args.scheme };
}

/**
 * Build a PQC order and sign its digest with a pluggable {@link PQCDigestSigner}
 * (HSM / encrypted keystore). The signer must return a registry wire-format envelope.
 */
export async function buildAndSignPQCOrderWithSigner(args: {
  settler: string;
  chainId: bigint | number;
  scheme: SchemeId;
  publicKey: BytesLike;
  sign: PQCDigestSigner;
  params: BuildOrderParams;
}): Promise<SignedPQCOrder> {
  const order = buildPQCGaslessOrder(args.params);
  const pubKey = hexlify(args.publicKey);
  const digest = pqcOrderDigest(args.settler, args.chainId, order, pubKey);
  const sig = await args.sign(getBytes(digest));
  return { order, pubKey, signature: hexlify(sig), digest, scheme: args.scheme };
}

/** Convenience: a fresh keypair for `scheme` (deterministic from `seed` if given). */
export function generateOrderKey(scheme: SchemeId, seed?: Uint8Array) {
  return keygen(scheme, seed);
}

/** Re-export the scheme ids for callers building order-signing flows. */
export { SCHEME as PQC_SCHEME };
export type { SchemeId };
