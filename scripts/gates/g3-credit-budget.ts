// Gate G3: measure what one keeper `credit()` batch costs on testnet for
// N = 1, 5, 10 real W-address payments into a sub-account with 4 rules
// (20% split to a savings sub, 2 external beneficiaries, a 30% time lock and
// a sweep over 5 XLM that fires on every deposit = worst case for payouts).
// Runs on a fresh vault; every number comes from real transactions.
import { Address, xdr } from '@stellar/stellar-sdk';
import { Chain, batchScVal, txUrl, xlmSac, type Rule } from '@doorbell/sdk';
import { chainFor, loadOrCreateKeys, recordEvidence, requireDeployment } from '../lib/state.ts';
import { XLM, creditOp, deployBenchVault, newFundedKey, payW, registerSub, txSummary, waitForDeposits, wAddress } from '../lib/bench.ts';
import { vaultView } from '../lib/vault-admin.ts';

const SIZES = (process.env.G3_SIZES ?? '1,5,10').split(',').map(Number);
const AMOUNT = 25n * XLM;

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
  const bench = await deployBenchVault(chain, keys, dep, label, token, 1_000_000n);
  console.log(`bench vault ${bench.vaultId} ${bench.deployTx ? txUrl(bench.deployTx) : ''}`);

  // Real, Friendbot-funded recipients (native XLM needs no trustline).
  const [payerKp, b1, b2, cold] = await Promise.all([newFundedKey(chain), newFundedKey(chain), newFundedKey(chain), newFundedKey(chain)]);
  const payer = new Chain(payerKp, { rpcUrl: process.env.DOORBELL_RPC_URL });
  const keeper = new Chain(keys.keeper, { rpcUrl: process.env.DOORBELL_RPC_URL });

  const save = await registerSub(chain, keys, dep, bench.vaultId, payerKp.publicKey(), 'savings', []);
  const now = BigInt(Math.floor(Date.now() / 1000));
  const rules: Rule[] = [
    { kind: 'split', bps: 2_000, dest: { sub: save.subId } },
    { kind: 'beneficiaries', shares: [{ to: b1.publicKey(), bps: 1_000 }, { to: b2.publicKey(), bps: 500 }] },
    { kind: 'timeLock', bps: 3_000, releaseAt: now + 30n * 86_400n },
    { kind: 'sweepOver', threshold: 5n * XLM, dest: cold.publicKey() },
  ];
  const main = await registerSub(chain, keys, dep, bench.vaultId, payerKp.publicKey(), 'payroll', rules);
  const w = wAddress(bench.vaultId, main.subId);
  console.log(`sub ${main.subId} (4 rules) -> ${w}`);

  const runs = [];
  for (const n of SIZES) {
    const start = (await chain.server.getLatestLedger()).sequence;
    const payments = [];
    for (let i = 0; i < n; i++) payments.push(await payW(payer, token, w, AMOUNT));
    const deposits = (await waitForDeposits(chain, bench.vaultId, token, start, n)).slice(0, n);
    const prepared = await keeper.prepare(creditOp(bench.vaultId, keys.keeper.publicKey(), batchScVal(deposits)));
    const res = await keeper.send(prepared.tx, prepared.cpuInstructions);
    const run = {
      n,
      payments: payments.map((p) => p.hash),
      credit: { ...txSummary({ ...res, resources: prepared.resources }) },
      cursorAfter: String(await vaultView(chain, bench.vaultId, 'cursor')),
      slackAfter: String(await vaultView(chain, bench.vaultId, 'slack', [Address.fromString(token).toScVal()])),
    };
    console.log(
      `N=${n}: credit ${txUrl(res.hash)} cpu=${prepared.resources.instructions} read=${prepared.resources.diskReadBytes}B write=${prepared.resources.writeBytes}B entries ro/rw=${prepared.resources.readOnlyEntries}/${prepared.resources.readWriteEntries} events=${res.contractEvents} (${res.contractEventBytes}B) ${res.status} fee=${res.feeCharged} slack=${run.slackAfter}`,
    );
    runs.push(run);
    if (res.status !== 'SUCCESS') break;
  }
  const limits = await networkLimits(chain);
  console.log('network limits', limits);
  recordEvidence('day2-g3.json', process.env.G3_SIZES ? `G3-probe-${SIZES.join('-')}` : 'G3', {
    gate: 'G3: keeper credit() budget for N=1,5,10 deposits into a sub-account with 4 rules (split, 2 beneficiaries, time lock, sweep on every deposit)',
    at: new Date().toISOString(),
    vault: bench.vaultId,
    vaultDeployTx: bench.deployTx,
    subAccounts: { savings: String(save.subId), main: String(main.subId), w },
    registerTxs: [save.tx.hash, main.tx.hash],
    amountPerPaymentStroops: String(AMOUNT),
    runs,
    networkLimits: limits,
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
