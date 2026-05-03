/**
 * Canonical AERE Network mainnet contract addresses (chain 2800).
 * Last updated: 2026-05-03. Source of truth: https://aere.network/docs.html
 */
export const AERE_MAINNET = {
  chainId: 2800,
  rpc: 'https://rpc.aere.network',
  ws: 'wss://wss.aere.network',
  explorer: 'https://explorer.aere.network',
  indexer: 'https://api.aere.network',

  // Core
  WAERE:                       '0x805193E3d03AFbffced984f43C10b56D7F7E0b35',
  AereToken:                   '0xf0A13823A4bFa86358Fe30aaf1f44A36AcbCf399',
  AereGovernance:              '0x3280518e571fBaB2eF9C7138c1251a89A849f773',
  AereGovernanceV2:            '0xc0F76914d1538c079f07BDeBDd00Ce5b9f791d83',
  AereTreasury:                '0x658dD2CD1F798AAb19fEc8FF69A270B2d192CaD1',
  AereSecurity:                '0x687933AE7ea4927867AC227F1b60d476003e6119',
  AereConsensus:               '0xf0a8df7BDc25721892475B21271e52D77B0e84DC',

  // Staking
  AereStaking:                 '0x78a72669a8C48FaC02E7BD8C76baEca6e6a809A7',
  AereStakingV2:               '0x1d4444AaD20Beb034c0A97D2E32cdAD06E80e28D',
  AereYieldFarm:               '0xf7C78Cfad1c2CB92051CB1fF7afeaae1A96A7D62',

  // DeFi
  AereSwapFactory:             '0xDdBe942aD9eB0F3E7C541BdCF7CC2cfA29d35aE4',
  AereLending:                 '0xdAd25D2163187dF8aaecf9eA31b6355315bb69F1',
  AereStable:                  '0xa44178085387bcCED29C8d51b05976D5e04D5C0E',
  AereOracle:                  '0xebFb8BBc2955719bb11AC460b6fc47f46F3356EB',

  // Identity / KYC attestation
  AereIdentity:                '0xfd8dF7fc2FB7bA2019c5ef7df31c204589B6DAEe',

  // Bridge
  AereBridge:                  '0x71944DD6A57B9e0530ea86aC577a4F8F57037D7E',
  AereBridgeCounterparty:      '0xda6F00570090eC7759582f0b574269F1d96a7613',
  WAEREForeign:                '0xd7190f47FA7e8D95E5f09f249E479E836CcC1b3f',

  // Faucet / Mining
  AereFaucet:                  '0xaD305e4D91e0a9160Bd338Fd1ecb2Ee1645daC44',
  AereMiningSubscription:      '0x267035e16f6F34633fC91f8a410d21A24EB1403E',
  AereMiningPool:              '0x772089A61E9d0C7745bA98487159C688CD9aED5C',

  // Burn / supply
  AereFeeBurnVault:            '0xF0a90fEA2FDA12CC2545ddAa817F5C253F348801',
  AereDAOBurner:               '0x31642bD7901A0405950026072c121bC3Cf25F4fC',

  // NFT
  AereNFT:                     '0xeb5420EdabD616499acD037E812cbb6911a890bC',
  AereNFTMarketplace:          '0xF8bDDad4aDACF9d38711e8f9aFC8a2697aBF0d47',

  // Layer 2
  AerePaymentChannels:         '0xAbDb01d9A4f41792129b2654Fb6DDB9689360DEc',
  AereLightningChannels:       '0xc58Fc171C962C1C8AC356538FdFd2E3f04c15B62',
  AereChannelRegistry:         '0x8Eba6a0E0875FE5b02A75cfF09E0fB7ACa9CeDfE',
  AereHTLC:                    '0x71851094e5bAaC3e70Ca76A399510B2Ed9100988',
  AereShardCoordinator:        '0x852e07F2619F7F4Ad10D9F2AC681310301d99528',

  // ZK
  AereZKVerifierGroth16:       '0x94AF0740ad4b149F0bb860b0Dda61027322Bc29F',
  AereZKCommitments:           '0x34F7b38dDC6b9d4f2ADC165AcF2b22B2349AA299',
  AereZKRollup8Verifier:       '0xC6936869D0F2eA227d92e0DdC709c6BCB1Cf4548',
  AereZKRollup8:               '0x74cdEbdd929A430037f68CBDB85EC04a89cb623e',
  AereZKRollup:                '0x6F5c279A3436d8b21AF6f8f7E48174A12D4a94a1',
  AereZKRollupVerifier:        '0x99fe69077B3DDaA81B94D0F95f6724F6819CC320',

  // Plasma — 6 production chains
  AerePlasmaChain1:            '0xFBd34Ad45ef07b0B7616E77a8a6cef2cb62f98d4',
  AerePlasmaChain2:            '0xE4E53a1eb1F6C40bbD334C191901dBF99BCb8af0',
  AerePlasmaChain3:            '0x584b89a91445BD69F214d30F040E09cA6db9c5c8',
  AerePlasmaChain4:            '0xb5456D48Bfda70635c13b6cBE1ad0310Dc0171aD',
  AerePlasmaChain5:            '0x9CA479c8c52c0EBb4599319a36a5a017BCC70628',
  AerePlasmaChain6:            '0xA6BFECa9f5d6E7728883e71A10006Cd522Fe40b3',
} as const;

export type AereContractName = keyof Omit<typeof AERE_MAINNET, 'chainId' | 'rpc' | 'ws' | 'explorer' | 'indexer'>;
