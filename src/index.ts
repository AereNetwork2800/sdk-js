export { AereClient, type AereClientOptions } from './client.js';
export { AERE_MAINNET, type AereContractName } from './addresses.js';
export {
  ERC20_ABI, WAERE_ABI, STAKING_V2_ABI, STAKING_V1_ABI, LENDING_ABI, STABLE_ABI,
  IDENTITY_ABI, BRIDGE_ABI, FAUCET_ABI, SWAP_FACTORY_ABI, SWAP_PAIR_ABI, LIGHTNING_CHANNELS_ABI,
} from './abis.js';

// Week-1 flywheel clients — sAERE receipt vault + AereSink immutable router.
// Ship Q3 2026 (post audit contests).
export * from './sink/index.js';
export * from './saere/index.js';
