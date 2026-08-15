#!/usr/bin/env node
// aere — the AERE Network developer CLI.
//
// A small, dependency-light read-only CLI over the @aere/sdk TypeScript SDK
// (chain 2800). It reuses AereClient / the SDK's pqc module and ethers v6 —
// no new runtime dependency, no arg-parsing framework (argv is parsed here).
//
// SAFETY: every command is READ-ONLY or purely LOCAL. The CLI never signs a
// real transaction, never takes a private key, and never persists anything.
// `pqc keygen` generates a keypair in-process and, by default, prints ONLY the
// public key + sizes — the secret key is withheld unless --show-secret is passed.
//
// Honesty contract: values are read live from the RPC and printed verbatim.
// Nothing is fabricated. On an RPC/connection error the CLI writes a clear
// message to stderr and exits non-zero.
//
//   node dist/cli/aere-cli.js <command> [args] [--rpc <url>]
//
// Commands: chain · block <n|latest> · tx <hash> · addr <address>
//           pqc schemes · pqc keygen --scheme <1|2|3|4> [--show-secret]

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { formatEther, formatUnits, isAddress, getAddress, hexlify, type JsonRpcProvider } from 'ethers';
import { AereClient } from '../client.js';
import {
  SCHEME, SCHEME_NAME, JS_SIGNABLE, LENGTHS, keygen, type SchemeId,
} from '../pqc/index.js';

// ─────────────────────────── static scheme metadata ───────────────────────────

/**
 * Native PQC verification precompile per scheme, mirroring the on-chain PURE
 * function AerePQCAttestation.precompileFor(scheme) (documented in
 * src/pqc/AerePQCClient.ts). Deterministic: scheme 1→0x0aE1 … 4→0x0aE4.
 * Cross-checkable on-chain via `AerePQCClient.precompileFor`.
 */
const PRECOMPILE: Record<SchemeId, string> = {
  [SCHEME.FALCON512]:  '0x0000000000000000000000000000000000000aE1',
  [SCHEME.FALCON1024]: '0x0000000000000000000000000000000000000aE2',
  [SCHEME.MLDSA44]:    '0x0000000000000000000000000000000000000aE3',
  [SCHEME.SLHDSA128S]: '0x0000000000000000000000000000000000000aE4',
};

/** Public-key byte length per scheme, sourced from the SDK's pqc LENGTHS table. */
function pubKeySize(scheme: SchemeId): number {
  switch (scheme) {
    case SCHEME.FALCON512:  return LENGTHS.falcon512.pubKey;
    case SCHEME.FALCON1024: return LENGTHS.falcon1024.pubKey;
    case SCHEME.MLDSA44:    return LENGTHS.mldsa44.pubKey;
    case SCHEME.SLHDSA128S: return LENGTHS.slhdsa128s.pubKey;
  }
}

/** Human description of the signature size per scheme (fixed for lattice/hash, variable for Falcon). */
function sigSizeDesc(scheme: SchemeId): string {
  switch (scheme) {
    case SCHEME.FALCON512:
    case SCHEME.FALCON1024:
      return 'variable (compressed; envelope = 40B nonce + 1B header + body)';
    case SCHEME.MLDSA44:    return `${LENGTHS.mldsa44.signature} bytes (fixed)`;
    case SCHEME.SLHDSA128S: return `${LENGTHS.slhdsa128s.signature} bytes (fixed)`;
  }
}

// ───────────────────────────────── tiny helpers ────────────────────────────────

const DEFAULT_RPC = 'https://rpc.aere.network';

interface Parsed {
  _: string[];
  rpc: string;
  scheme?: string;
  showSecret: boolean;
  help: boolean;
  version: boolean;
}

function parseArgs(args: string[]): Parsed {
  const p: Parsed = { _: [], rpc: DEFAULT_RPC, showSecret: false, help: false, version: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--help' || a === '-h') p.help = true;
    else if (a === '--version' || a === '-V') p.version = true;
    else if (a === '--rpc') p.rpc = req(args[++i], '--rpc');
    else if (a.startsWith('--rpc=')) p.rpc = a.slice('--rpc='.length);
    else if (a === '--scheme') p.scheme = req(args[++i], '--scheme');
    else if (a.startsWith('--scheme=')) p.scheme = a.slice('--scheme='.length);
    else if (a === '--show-secret') p.showSecret = true;
    else if (a.startsWith('-')) throw new UsageError(`unknown option: ${a}`);
    else p._.push(a);
  }
  return p;
}

function req(v: string | undefined, flag: string): string {
  if (v === undefined) throw new UsageError(`option ${flag} requires a value`);
  return v;
}

/** Thrown for bad CLI usage (missing arg, unknown command). Prints usage + exits 2. */
class UsageError extends Error {}

/** Fixed-width "  label  value" line. */
function kv(label: string, value: string | number): string {
  return `  ${label.padEnd(16)}${value}`;
}

function gwei(v: bigint | null | undefined): string {
  return v == null ? 'n/a' : `${formatUnits(v, 'gwei')} gwei  (${v.toString()} wei)`;
}

function readVersion(): string {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
    return (JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string }).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

// ───────────────────────────────── commands ────────────────────────────────────

async function cmdChain(p: Parsed): Promise<void> {
  const client = new AereClient({ rpcUrl: p.rpc });
  // AereClient always builds a JsonRpcProvider; cast to reach send() for the
  // raw JSON-RPC methods (eth_chainId, net_peerCount) the Provider interface omits.
  const provider = client.provider as JsonRpcProvider;

  // Core reads — a failure here means we could not talk to the node; let it throw.
  const chainId = parseInt(await provider.send('eth_chainId', []), 16);
  const blockNumber = await client.getBlockNumber();
  const latest = await provider.getBlock('latest');

  // Auxiliary reads — a node may not expose every method; report honestly, never fake.
  let gasPrice: bigint | null = null;
  try { gasPrice = (await provider.getFeeData()).gasPrice; } catch { /* leave null */ }

  let validators: string[] | null = null;
  try { validators = await client.getValidators(); } catch { /* method unsupported */ }

  let peerCount: number | null = null;
  try { peerCount = parseInt(await provider.send('net_peerCount', []), 16); } catch { /* unsupported */ }

  console.log(`AERE chain — ${p.rpc}`);
  console.log(kv('Chain ID', `${chainId}  (0x${chainId.toString(16)})`));
  console.log(kv('Block height', blockNumber));
  console.log(kv('Base fee', gwei(latest?.baseFeePerGas ?? null)));
  console.log(kv('Gas price', gwei(gasPrice)));
  console.log(kv('Validators', validators == null ? 'unavailable (qbft_getValidatorsByBlockNumber not supported)' : validators.length));
  if (validators && validators.length && validators.length <= 12) {
    for (const v of validators) console.log(`    - ${v}`);
  }
  console.log(kv('Peers', peerCount == null ? 'unavailable (net_peerCount not supported)' : peerCount));
}

async function cmdBlock(p: Parsed): Promise<void> {
  const tagArg = p._[1];
  if (!tagArg) throw new UsageError('block requires <number|latest>');
  const tag = tagArg === 'latest' ? 'latest' : Number(tagArg);
  if (tag !== 'latest' && !Number.isInteger(tag)) throw new UsageError(`invalid block: ${tagArg}`);

  const client = new AereClient({ rpcUrl: p.rpc });
  const block = await client.provider.getBlock(tag);
  if (!block) {
    fail(`block ${tagArg} not found`);
    return;
  }

  console.log(`Block ${block.number} — ${p.rpc}`);
  console.log(kv('Hash', block.hash ?? 'n/a'));
  console.log(kv('Parent', block.parentHash));
  console.log(kv('Timestamp', `${block.timestamp}  (${new Date(block.timestamp * 1000).toISOString()})`));
  console.log(kv('Proposer', block.miner));
  console.log(kv('Tx count', block.transactions.length));
  console.log(kv('Gas used', `${block.gasUsed.toString()} / ${block.gasLimit.toString()}`));
  console.log(kv('Base fee', gwei(block.baseFeePerGas)));
}

async function cmdTx(p: Parsed): Promise<void> {
  const hash = p._[1];
  if (!hash) throw new UsageError('tx requires <hash>');

  const client = new AereClient({ rpcUrl: p.rpc });
  const provider = client.provider;
  const tx = await provider.getTransaction(hash);
  if (!tx) {
    fail(`transaction ${hash} not found`);
    return;
  }
  const receipt = await provider.getTransactionReceipt(hash);

  console.log(`Transaction ${tx.hash} — ${p.rpc}`);
  console.log(kv('From', tx.from));
  console.log(kv('To', tx.to ?? '(contract creation)'));
  console.log(kv('Value', `${formatEther(tx.value)} AERE  (${tx.value.toString()} wei)`));
  console.log(kv('Nonce', tx.nonce));
  console.log(kv('Type', tx.type ?? 0));
  console.log(kv('Gas limit', tx.gasLimit.toString()));
  console.log(kv('Max fee', gwei(tx.maxFeePerGas ?? tx.gasPrice)));
  console.log(kv('Input size', `${(tx.data.length - 2) / 2} bytes`));

  if (!receipt) {
    console.log(kv('Status', 'pending (no receipt yet)'));
    return;
  }
  console.log(kv('Status', receipt.status === 1 ? 'success (1)' : receipt.status === 0 ? 'reverted (0)' : 'unknown'));
  console.log(kv('Block', receipt.blockNumber));
  console.log(kv('Gas used', receipt.gasUsed.toString()));
  console.log(kv('Eff. gas price', gwei(receipt.gasPrice)));
  console.log(kv('Logs', receipt.logs.length));
  if (receipt.contractAddress) console.log(kv('Deployed', receipt.contractAddress));
}

async function cmdAddr(p: Parsed): Promise<void> {
  const raw = p._[1];
  if (!raw) throw new UsageError('addr requires <address>');
  if (!isAddress(raw)) throw new UsageError(`invalid address: ${raw}`);
  const addr = getAddress(raw);

  const client = new AereClient({ rpcUrl: p.rpc });
  const provider = client.provider;
  const [balance, nonce, code] = await Promise.all([
    client.getNativeBalance(addr),
    provider.getTransactionCount(addr),
    provider.getCode(addr),
  ]);
  const codeSize = (code.length - 2) / 2;

  console.log(`Address ${addr} — ${p.rpc}`);
  console.log(kv('Balance', `${formatEther(balance)} AERE  (${balance.toString()} wei)`));
  console.log(kv('Nonce', nonce));
  console.log(kv('Code size', `${codeSize} bytes`));
  console.log(kv('Type', codeSize > 0 ? 'contract' : 'EOA (no code)'));
}

function cmdPqcSchemes(): void {
  console.log('AERE native PQC verification precompiles (chain 2800):');
  console.log('');
  const ids = [SCHEME.FALCON512, SCHEME.FALCON1024, SCHEME.MLDSA44, SCHEME.SLHDSA128S] as const;
  for (const id of ids) {
    console.log(`  [${id}] ${SCHEME_NAME[id]}`);
    console.log(kv('  precompile', PRECOMPILE[id]));
    console.log(kv('  public key', `${pubKeySize(id)} bytes`));
    console.log(kv('  signature', sigSizeDesc(id)));
    console.log(kv('  js signing', JS_SIGNABLE[id] ? 'yes (pure-JS keygen + sign in this SDK)' : 'no'));
    console.log('');
  }
  console.log('Verify a signature on-chain for free via AerePQCClient.verifySignature (eth_call).');
}

function cmdPqcKeygen(p: Parsed): void {
  if (p.scheme === undefined) throw new UsageError('pqc keygen requires --scheme <1|2|3|4>');
  const n = Number(p.scheme);
  if (![1, 2, 3, 4].includes(n)) throw new UsageError(`invalid --scheme ${p.scheme} (expected 1=Falcon-512, 2=Falcon-1024, 3=ML-DSA-44, 4=SLH-DSA-128s)`);
  const scheme = n as SchemeId;

  const kp = keygen(scheme);

  console.log(`Generated ${SCHEME_NAME[scheme]} keypair (local, ephemeral — nothing persisted):`);
  console.log(kv('Scheme', `${scheme} (${SCHEME_NAME[scheme]})`));
  console.log(kv('Precompile', PRECOMPILE[scheme]));
  console.log(kv('Public size', `${kp.publicKey.length} bytes`));
  console.log(kv('Secret size', `${kp.secretKey.length} bytes`));
  console.log(kv('Public key', hexlify(kp.publicKey)));

  if (p.showSecret) {
    process.stderr.write('WARNING: printing the SECRET key. Anyone who sees it can forge signatures for this key. Never share, log, or commit it.\n');
    console.log(kv('Secret key', hexlify(kp.secretKey)));
  } else {
    console.log('  [secret key withheld — pass --show-secret to reveal it (DANGER)]');
  }
}

// ─────────────────────────────── help / dispatch ───────────────────────────────

const USAGE = `aere — AERE Network developer CLI (read-only, chain 2800)

Usage:
  aere <command> [args] [options]

Commands:
  chain                        Chain id, block height, base fee, gas price, validators, peers
  block <number|latest>        Block summary (hash, parent, timestamp, txs, gas, proposer)
  tx <hash>                    Transaction + receipt summary
  addr <address>               Balance, nonce, and code size for an address
  pqc schemes                  List the supported PQC schemes, precompiles, and key/sig sizes
  pqc keygen --scheme <1-4>    Generate a PQC keypair locally (public key only, unless --show-secret)

Options:
  --rpc <url>                  RPC endpoint (default: ${DEFAULT_RPC})
  --scheme <1|2|3|4>           PQC scheme: 1=Falcon-512, 2=Falcon-1024, 3=ML-DSA-44, 4=SLH-DSA-128s
  --show-secret                (pqc keygen) also print the secret key — DANGEROUS
  --version, -V                Print the SDK version
  --help, -h                   Show this help

All commands are read-only or purely local. The CLI never signs a real
transaction and never accepts a private key.`;

function fail(msg: string): never {
  process.stderr.write(`aere: ${msg}\n`);
  process.exit(1);
}

async function main(): Promise<void> {
  const p = parseArgs(process.argv.slice(2));
  const cmd = p._[0];

  if (p.version && !cmd) { console.log(readVersion()); return; }
  if (p.help || !cmd || cmd === 'help') { console.log(USAGE); return; }

  switch (cmd) {
    case 'chain':
      if (p.help) { console.log('aere chain [--rpc <url>] — chain id, height, base fee, gas price, validators, peers'); return; }
      await cmdChain(p);
      return;
    case 'block':
      if (p.help) { console.log('aere block <number|latest> [--rpc <url>] — block summary'); return; }
      await cmdBlock(p);
      return;
    case 'tx':
      if (p.help) { console.log('aere tx <hash> [--rpc <url>] — transaction + receipt summary'); return; }
      await cmdTx(p);
      return;
    case 'addr':
      if (p.help) { console.log('aere addr <address> [--rpc <url>] — balance, nonce, code size'); return; }
      await cmdAddr(p);
      return;
    case 'pqc': {
      const sub = p._[1];
      if (p.help || !sub) {
        console.log('aere pqc schemes — list PQC schemes/precompiles/sizes\naere pqc keygen --scheme <1|2|3|4> [--show-secret] — generate a keypair locally');
        return;
      }
      if (sub === 'schemes') { cmdPqcSchemes(); return; }
      if (sub === 'keygen') { cmdPqcKeygen(p); return; }
      throw new UsageError(`unknown pqc subcommand: ${sub}`);
    }
    default:
      throw new UsageError(`unknown command: ${cmd}`);
  }
}

main().catch((err: unknown) => {
  if (err instanceof UsageError) {
    process.stderr.write(`aere: ${err.message}\n\n${USAGE}\n`);
    process.exit(2);
  }
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`aere: ${msg}\n`);
  process.exit(1);
});
