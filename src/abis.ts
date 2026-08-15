/**
 * Hand-curated ABI fragments — only the methods consumer-wallet-class integrations actually call.
 * Full ABIs are at https://aere.network/abis/<ContractName>.json
 */
export const ERC20_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function name() view returns (string)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
] as const;

export const WAERE_ABI = [
  ...ERC20_ABI,
  'function deposit() payable',
  'function withdraw(uint256 amount)',
] as const;

// AereLockedStaking — 4 fixed-term tiers (30d/10%, 90d/15%, 180d/22%, 365d/30% APY)
export const STAKING_V2_ABI = [
  'function stake(uint8 tier) external payable returns (uint256 lockId)',
  'function unstake(uint256 lockId) external',
  'function lockCount(address user) external view returns (uint256)',
  'function getLock(address user, uint256 lockId) external view returns (tuple(uint8 tier, uint256 amount, uint64 startTime, uint64 unlockTime, bool withdrawn))',
  'function pendingRewards(address user, uint256 lockId) external view returns (uint256)',
] as const;

export const STAKING_V1_ABI = [
  'function delegate(address validator) external payable',
  'function undelegate(address validator, uint256 amount) external',
  'function claimRewards(address validator) external',
  'function balanceOf(address user) external view returns (uint256)',
  'function pendingRewards(address user, address validator) external view returns (uint256)',
  'function currentAPR() external view returns (uint256)',                  // basis points
] as const;

// AereStakingV2 — delegated stake pool (native AERE). Bug-fix redeploy of AereStaking.
// Accurate to the deployed contract 0x1D95eF6D17aeAB732dF914Ba2d018c270BC155FC.
export const STAKING_DELEGATED_V2_ABI = [
  'function registerValidator(uint256 commissionBps) external payable',
  'function deregisterValidator() external',
  'function delegate(address validator) external payable',
  'function unbond(address validator, uint256 amount) external',
  'function claimUnbonded() external',
  'function claimRewards(address validator) external',
  'function claimCommission() external',
  'function pendingRewards(address validator, address delegator) external view returns (uint256)',
  'function rewardRateBps() external view returns (uint256)',
  'function setRewardRateBps(uint256 newRateBps) external',
  'function validatorCount() external view returns (uint256)',
  'function totalStaked() external view returns (uint256)',
  'function validators(address v) external view returns (bool active, bool exists, uint256 selfStake, uint256 totalDelegated, uint256 commissionBps, uint256 commissionAccrued)',
  'function delegations(address validator, address delegator) external view returns (uint256 amount, uint256 stakedAt, uint256 lastClaimTime, uint256 rewardAccrued)',
  'function unbondQueueLength(address account) external view returns (uint256)',
] as const;

export const LENDING_ABI = [
  'function supply(uint256 amount) external payable',
  'function withdraw(uint256 amount) external',
  'function lockCollateral(uint256 amount) external payable',
  'function borrow(uint256 amount) external',
  'function repay(uint256 amount) external payable',
  'function getAccount(address user) external view returns (tuple(uint256 supplied, uint256 borrowed, uint256 collateral))',
  'function supplyAPY() external view returns (uint256)',                   // basis points
  'function borrowAPY() external view returns (uint256)',
  'function ltvLimit() external view returns (uint256)',                    // basis points (e.g. 7500 = 75%)
] as const;

export const STABLE_ABI = [
  ...ERC20_ABI,
  'function depositCollateral() external payable',
  'function withdrawCollateral(uint256 amount) external',
  'function mint(uint256 amount) external',
  'function burn(uint256 amount) external',
  'function getVault(address user) external view returns (tuple(uint256 collateral, uint256 debt))',
  'function collateralRatio(address user) external view returns (uint256)', // basis points
  'function liquidationThreshold() external view returns (uint256)',
  'function minCollateralRatio() external view returns (uint256)',
] as const;

export const IDENTITY_ABI = [
  'function addClaim(address subject, bytes32 claimType, bytes32 valueHash, uint64 expires) external',
  'function revokeClaim(address subject, bytes32 claimType) external',
  'function getClaim(address subject, bytes32 claimType, address attestor) external view returns (tuple(bytes32 valueHash, uint64 issued, uint64 expires, bool revoked))',
  'function hasValidClaim(address subject, bytes32 claimType, address attestor) external view returns (bool)',
  'event ClaimAdded(address indexed subject, bytes32 indexed claimType, address indexed attestor, uint64 expires)',
  'event ClaimRevoked(address indexed subject, bytes32 indexed claimType, address indexed attestor)',
] as const;

export const BRIDGE_ABI = [
  'function lockAndBridge(uint256 toChainId, address recipient) external payable',
  'function release(uint256 srcChainId, uint256 nonce, address recipient, uint256 amount, bytes[] calldata signatures) external',
  'function isReleased(uint256 srcChainId, uint256 nonce) external view returns (bool)',
  'function threshold() external view returns (uint256)',
  'event Locked(uint256 indexed nonce, uint256 indexed toChainId, address indexed recipient, uint256 amount)',
  'event Released(uint256 indexed srcChainId, uint256 indexed nonce, address indexed recipient, uint256 amount)',
] as const;

export const FAUCET_ABI = [
  'function claim() external',
  'function lastClaim(address user) external view returns (uint64)',
  'function dripAmount() external view returns (uint256)',
  'function cooldown() external view returns (uint64)',
] as const;

export const SWAP_FACTORY_ABI = [
  'function getPair(address tokenA, address tokenB) external view returns (address)',
  'function createPair(address tokenA, address tokenB) external returns (address)',
  'function allPairsLength() external view returns (uint256)',
  'function allPairs(uint256) external view returns (address)',
] as const;

export const SWAP_PAIR_ABI = [
  'function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)',
  'function token0() external view returns (address)',
  'function token1() external view returns (address)',
  'function swap(uint256 amount0Out, uint256 amount1Out, address to, bytes calldata data) external',
] as const;

export const LIGHTNING_CHANNELS_ABI = [
  'function open(address counterparty) external payable returns (uint256 id)',
  'function fund(uint256 id) external payable',
  'function closeWithState(uint256 id, uint256 balanceA, uint256 balanceB, uint256 nonce, tuple(address payer, address payee, uint256 amount, bytes32 hashlock, uint64 timeout, uint8 status)[] htlcs, bytes sigA, bytes sigB) external',
  'function settle(uint256 id) external',
  'function channels(uint256) view returns (address partyA, address partyB, uint256 balanceA, uint256 balanceB, uint256 nonce, uint64 challengeDeadline, uint8 status)',
  'function getHTLCs(uint256 id) view returns (tuple(address payer, address payee, uint256 amount, bytes32 hashlock, uint64 timeout, uint8 status)[])',
] as const;
