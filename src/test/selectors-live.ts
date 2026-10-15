/**
 * selectors-live.ts — prove the repaired SDK clients against the REAL contracts on chain 2800 (D-512).
 *
 * On 2026-10-15 a site page showed "0 rollups" because the SDK's RaaS client called rollupCount() with a selector that
 * no contract has; the call reverted and the caller printed a zero. The same day ~130 selectors across ten clients were
 * found wrong, none of them even matching the signature written next to it. The offline gate
 * (aerenew/scripts/deschise/sdk-selectori-corecti.cjs) now checks every selector against keccak and the compiled ABI;
 * this file checks the other half: that the clients, as shipped, get an ANSWER from the deployed contracts.
 *
 * Every read below must return without a revert. Values are printed, not asserted, except where the chain fixes them
 * (RaaS bond, sink floor, list of sanctions epochs). Negative control: the same RaaS read with the pre-repair selector
 * must revert, otherwise this file could not tell a broken client from a working one.
 *
 *   node dist/test/selectors-live.js [rpc]      (network; not part of `npm test`)
 * Read-only. No keys, no transactions.
 */
import { AereRaaSFactoryClient } from '../raas/index.js';
import { AereSinkClient } from '../sink/AereSinkClient.js';
import { LendingMarketClient, AereInsuranceFundClient } from '../lending/index.js';
import { AereSanctionsRegistryClient, ChainalysisOracleWrapperClient, AereTravelRuleHashRegistryClient, AereForensicEventRegistryClient } from '../compliance/index.js';
import { AereCompliancePoolClient } from '../compliance/NewComplianceClients.js';

const RPC = process.argv[2] ?? 'https://rpc.aere.network';
const provider = {
  async request({ method, params }: { method: string; params: unknown[] }): Promise<unknown> {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const j = (await r.json()) as { result?: unknown; error?: { message: string } };
    if (j.error) throw new Error(j.error.message);
    return j.result;
  },
};

let failures = 0;
async function check(label: string, f: () => Promise<unknown>, expect?: (v: unknown) => boolean): Promise<void> {
  try {
    const v = await f();
    const shown = typeof v === 'bigint' ? v.toString() : JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
    if (expect && !expect(v)) { failures++; console.log(`  FAIL  ${label}: unexpected ${shown}`); }
    else console.log(`  PASS  ${label}: ${shown}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL  ${label}: ${(e as Error).message}`);
  }
}

async function main(): Promise<void> {
  console.log(`selector live proof against ${RPC}\n`);
  const raas = new AereRaaSFactoryClient(provider, '0xB7F8c754AC3155197d76f01857172bBd5a5F39Ab');
  await check('RaaS V2 rollupCount()', () => raas.rollupCount());
  await check('RaaS V2 REGISTRATION_BOND() = 1000 AERE', () => raas.getRegistrationBond(), (v) => v === 1000n * 10n ** 18n);
  await check('RaaS V2 MIN_SINK_BPS() = 1000', () => raas.getMinSinkBps(), (v) => v === 1000);
  await check('RaaS V2 SINK()', () => raas.getSink(), (v) => typeof v === 'string' && /^0x[0-9a-f]{40}$/i.test(v));

  // negative control: the pre-repair rollupCount selector must revert, or this file proves nothing
  await provider.request({ method: 'eth_call', params: [{ to: '0xB7F8c754AC3155197d76f01857172bBd5a5F39Ab', data: '0xff19a3a4' }, 'latest'] }).then(
    () => { failures++; console.log('  FAIL  negative control: the old selector 0xff19a3a4 answered; this proof cannot tell broken from working'); },
    () => console.log('  PASS  negative control: the old selector 0xff19a3a4 reverts, as it did on the site'),
  );

  const sink = new AereSinkClient({ provider: provider as never, address: '0x69581B86A48161b067Ff4E01544780625B231676' });
  await check('AereSink readConfig()', () => sink.readConfig());

  const market = new LendingMarketClient({ provider: provider as never, address: '0x2C2d39dB711C0A33De04Dc74b1E22f4760FD4bb0' });
  await check('AereLendingMarket getLtvBps()', () => market.getLtvBps());
  await check('AereLendingMarket totalSuppliedCurrent()', () => market.totalSuppliedCurrent());
  await check('AereLendingMarket borrowPaused()', () => market.borrowPaused());

  const fund = new AereInsuranceFundClient(provider as never, '0x5Ab95C549c2A2b07913Df7edD4a16fd108B7CAAC');
  await check('AereInsuranceFund FOUNDATION()', () => fund.getFoundation());

  const sanctions = new AereSanctionsRegistryClient(provider, '0xb7d235718D99560F6EA4Fc5eAea2F8a306A3Cacf');
  await check('AereSanctionsRegistry latestEpoch()', () => sanctions.latestEpoch(), (v) => typeof v === 'bigint' && v > 0n);
  await check('AereSanctionsRegistry currentRoot()', () => sanctions.currentRoot(), (v) => typeof v === 'string' && /^0x[0-9a-f]{64}$/i.test(v));

  const chainalysis = new ChainalysisOracleWrapperClient(provider, '0x1B7Be82C80f368f75Cb3807B1bc05E86A498f85c');
  await check('ChainalysisOracleWrapper upstreamOracle()', () => chainalysis.upstreamOracle());

  const travel = new AereTravelRuleHashRegistryClient(provider, '0xcF0E2e010E6e4506672019b1e570874AEeBC4c84');
  await check('AereTravelRuleHashRegistry nextCommitmentId()', () => travel.nextCommitmentId());

  const forensic = new AereForensicEventRegistryClient(provider, '0x4a7526A068e5DDE9788f6571E4A99095b14C6fff');
  await check('AereForensicEventRegistry subjectAlertCount()', () => forensic.subjectAlertCount('0x0000000000000000000000000000000000000001'));

  const pool = new AereCompliancePoolClient(provider as never, '0xB144c923572E5Ac1B6B961C4ccfec36917173465');
  await check('AereCompliancePoolV2 depositCount()', () => pool.depositCount());
  await check('AereCompliancePoolV2 nextLeafIndex()', () => pool.nextLeafIndex());
  await check('AereCompliancePoolV2 getLastRoot()', () => pool.getLastRoot());

  console.log(`\n${failures === 0 ? 'RESULT: PASS' : `RESULT: FAIL, ${failures} check(s)`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('live proof aborted:', e); process.exit(2); });
