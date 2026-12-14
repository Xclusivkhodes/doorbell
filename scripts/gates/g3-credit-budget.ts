// Gate G3: measure what one keeper `credit()` batch costs on testnet for
// N = 1, 5, 10 real W-address payments into a sub-account with 4 rules
// (20% split to a savings sub, 2 external beneficiaries, a 30% time lock and
// a sweep over 5 XLM that fires on every deposit = worst case for payouts).
// Runs on a fresh vault; every number comes from real transactions.
//
//   G3_SCENARIO=rules4 (default)  the 4-rule case above, N from G3_SIZES (1,5,10)
//   G3_SCENARIO=maxpayout         MAX_ROUTES = 16 external payouts per deposit
//                                 (8 + 7 beneficiaries + a sweep), N from G3_SIZES
//   G3_EVIDENCE=day9-g3.json      evidence file (default day2-g3.json)
//   G3_KEEPER_N=10                then pay N more and hand them to the real Keeper
//                                 (batch 10), to show it adapts to the event budget
// The bench vault gets its own throwaway keeper key, so a running keeper
// daemon on the main vault is never disturbed.
import { Address, xdr } from '@stellar/stellar-sdk';
import { Chain, Keeper, batchScVal, txUrl, xlmSac, type Rule } from '@doorbell/sdk';
import { chainFor, loadOrCreateKeys, recordEvidence, requireDeployment } from '../lib/state.ts';
import { XLM, creditOp, deployBenchVault, newFundedKey, payW, registerSub, txSummary, waitForDeposits, wAddress } from '../lib/bench.ts';
import { vaultView } from '../lib/vault-admin.ts';

const SIZES = (process.env.G3_SIZES ?? '1,5,10').split(',').map(Number);
const AMOUNT = 25n * XLM;
const SCENARIO = process.env.G3_SCENARIO ?? 'rules4';
const EVIDENCE = process.env.G3_EVIDENCE ?? 'day2-g3.json';

async function networkLimits(chain: Chain): Promise<Record<string, string>> {
  const ids = [
    xdr.ConfigSettingId.configSettingContractComputeV0,
    xdr.ConfigSettingId.configSettingContractLedgerCostV0,
    xdr.ConfigSettingId.configSettingContractEventsV0,
    xdr.ConfigSettingId.configSettingContractBandwidthV0,
  ];
  const keys = ids.map((id) => xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: id })));
  const res = await chain.server.getLedgerEntries(...keys);
  const out: Record<string, string> = {};
  const walk = (o: unknown) => {
    if (o && typeof o === 'object') {
      for (const [k, v] of Object.entries(o)) {
        if (/^tx(Max|Memory)/.test(k) && (typeof v === 'number' || typeof v === 'bigint')) out[k] = String(v);
        else walk(v);
      }
    }
  };
  for (const e of res.entries) walk(e.val.toXdrObject());
  return out;
}

async function main(): Promise<void> {
  const keys = loadOrCreateKeys();
  const dep = requireDeployment();
  const chain = chainFor(keys);
  const token = xlmSac();
  const label = `g3-${Date.now()}`;
  const keeperKp = await newFundedKey(chain);
  const bench = await deployBenchVault(chain, { ...keys, keeper: keeperKp }, dep, label, token, 1_000_000n);
  console.log(`bench vault ${bench.vaultId} ${bench.deployTx ? txUrl(bench.deployTx) : ''}`);

  // Real, Friendbot-funded recipients (native XLM needs no trustline).
  const [payerKp, b1, b2, cold] = await Promise.all([newFundedKey(chain), newFundedKey(chain), newFundedKey(chain), newFundedKey(chain)]);
  const payer = new Chain(payerKp, { rpcUrl: process.env.DOORBELL_RPC_URL });
  const keeper = new Chain(keeperKp, { rpcUrl: process.env.DOORBELL_RPC_URL });

  const save = await registerSub(chain, keys, dep, bench.vaultId, payerKp.publicKey(), 'savings', []);
  const now = BigInt(Math.floor(Date.now() / 1000));
  let rules: Rule[] = [
    { kind: 'split', bps: 2_000, dest: { sub: save.subId } },
    { kind: 'beneficiaries', shares: [{ to: b1.publicKey(), bps: 1_000 }, { to: b2.publicKey(), bps: 500 }] },
    { kind: 'timeLock', bps: 3_000, releaseAt: now + 30n * 86_400n },
    { kind: 'sweepOver', threshold: 5n * XLM, dest: cold.publicKey() },
  ];
  if (SCENARIO === 'maxpayout') {
    // 16 external SAC transfers per deposit: the most the contract allows (MAX_ROUTES).
    const more = [b1, b2, cold];
    while (more.length < 15) more.push(await newFundedKey(chain));
    rules = [
      { kind: 'beneficiaries', shares: more.slice(0, 8).map((k) => ({ to: k.publicKey(), bps: 100 })) },
      { kind: 'beneficiaries', shares: more.slice(8, 15).map((k) => ({ to: k.publicKey(), bps: 100 })) },
      { kind: 'sweepOver', threshold: 1n * XLM, dest: payerKp.publicKey() },
    ];
  }
  const main = await registerSub(chain, keys, dep, bench.vaultId, payerKp.publicKey(), 'payroll', rules);
  const w = wAddress(bench.vaultId, main.subId);
  console.log(`sub ${main.subId} (4 rules) -> ${w}`);

  const runs = [];
  for (const n of SIZES) {
    const start = (await chain.server.getLatestLedger()).sequence;
    const payments = [];
    for (let i = 0; i < n; i++) payments.push(await payW(payer, token, w, AMOUNT));
    const deposits = (await waitForDeposits(chain, bench.vaultId, token, start, n)).slice(0, n);
    const prepared = await keeper.prepare(creditOp(bench.vaultId, keeperKp.publicKey(), batchScVal(deposits)));
    const res = await keeper.send(prepared.tx, prepared.cpuInstructions);
    const run = {
      n,
      payments: payments.map((p) => p.hash),
      credit: { ...txSummary({ ...res, resources: prepared.resources }) },
      cursorAfter: String(await vaultView(chain, bench.vaultId, 'cursor')),
      slackAfter: String(await vaultView(chain, bench.vaultId, 'slack', [Address.fromString(token).toScVal()])),
    };
    console.log(
      `${SCENARIO} N=${n}: credit ${txUrl(res.hash)} cpu=${prepared.resources.instructions} read=${prepared.resources.diskReadBytes}B write=${prepared.resources.writeBytes}B entries ro/rw=${prepared.resources.readOnlyEntries}/${prepared.resources.readWriteEntries} events=${res.contractEvents} (${res.contractEventBytes}B) ${res.status} fee=${res.feeCharged} slack=${run.slackAfter}`,
    );
    runs.push(run);
    if (res.status !== 'SUCCESS') break;
  }
  let keeperRun: Record<string, unknown> | undefined;
  const keeperN = Number(process.env.G3_KEEPER_N ?? 0);
  if (keeperN > 0) {
    const start = (await chain.server.getLatestLedger()).sequence;
    const payments = [];
    for (let i = 0; i < keeperN; i++) payments.push(await payW(payer, token, w, AMOUNT));
    const deposits = (await waitForDeposits(chain, bench.vaultId, token, start, keeperN)).slice(0, keeperN);
    const k = new Keeper({ chain: keeper, vaultId: bench.vaultId, floorLedger: start, log: (m, d) => console.log('  keeper:', m, d ? JSON.stringify(d) : '') });
    const result = { credited: [] as unknown[], quarantined: [] as unknown[], txs: [] as Awaited<ReturnType<Chain['send']>>[], raced: undefined as boolean | undefined };
    await k.process(deposits, result as never);
    keeperRun = {
      n: keeperN,
      payments: payments.map((p) => p.hash),
      credited: result.credited.length,
      quarantined: result.quarantined.length,
      raced: !!result.raced,
      learnedBatchSize: k.batchSize,
      txs: result.txs.map((t) => ({ hash: t.hash, status: t.status, opResult: t.opResult, events: t.contractEvents, eventBytes: t.contractEventBytes, fee: t.feeCharged })),
      cursorAfter: String(await vaultView(chain, bench.vaultId, 'cursor')),
    };
    console.log('keeper run', JSON.stringify({ ...keeperRun, payments: undefined }));
  }
  const limits = await networkLimits(chain);
  console.log('network limits', limits);
  recordEvidence(EVIDENCE, `${SCENARIO}-${SIZES.join('-')}`, {
    gate:
      SCENARIO === 'maxpayout'
        ? 'G3: keeper credit() budget at MAX_ROUTES = 16 external payouts per deposit (8 + 7 beneficiaries + sweep)'
        : 'G3: keeper credit() budget for N deposits into a sub-account with 4 rules (split, 2 beneficiaries, time lock, sweep on every deposit)',
    wasm: dep.vault?.wasmHash,
    keeper: keeperKp.publicKey(),
    at: new Date().toISOString(),
    vault: bench.vaultId,
    vaultDeployTx: bench.deployTx,
    subAccounts: { savings: String(save.subId), main: String(main.subId), w },
    registerTxs: [save.tx.hash, main.tx.hash],
    amountPerPaymentStroops: String(AMOUNT),
    runs,
    keeperRun,
    networkLimits: limits,
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
