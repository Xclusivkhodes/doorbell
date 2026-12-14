// Keeper soak on live testnet (D10): real payments trickle into the setup
// vault's W addresses for --minutes (default 35) while the keeper daemon runs
// separately (`npm run keeper`). Mix: single XLM payments at random gaps,
// two bursts of 12 parallel payments (more than one credit batch), dust below
// the 0.1 XLM floor, a payment to an unknown sub id (house), and one payment
// of a clawback-enabled asset that the issuer claws back right after it lands.
// The clawback races the keeper: if it lands first the payment is quarantined
// (reason 100); if the keeper credited it first the vault is short for that
// token by the clawed amount (negative slack, the dashboard's shortfall
// warning). Both are accepted outcomes; the summary says which one happened. Afterwards it checks every payment against the vault's own
// events and writes docs/evidence/day9-keeper.json -> "soak".
//
//   npm run keeper > keeper.log &   # in another terminal
//   npm run soak -- --minutes 35
import {
  Address,
  Asset,
  AuthClawbackEnabledFlag,
  AuthRevocableFlag,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  type xdr,
} from '@stellar/stellar-sdk';
import { Chain, findDeposits, unpackEventId, vaultEvents, wAddress, xlmSac, type Rule, type TxResult } from '@doorbell/sdk';
import { chainFor, loadOrCreateKeys, recordEvidence, requireDeployment, saveThrowawayKey } from '../lib/state.ts';
import { XLM, must, newFundedKey, payW, registerSub } from '../lib/bench.ts';
import { ensureToken, vaultCall, vaultView } from '../lib/vault-admin.ts';

const arg = (name: string, dflt: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : dflt;
};
const MINUTES = arg('minutes', 35);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const ts = () => new Date().toISOString();
const j = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)));

interface Paid { kind: 'pay' | 'burst' | 'dust' | 'unknown' | 'clawback'; token: string; subId: bigint; amount: bigint; hash: string; at: string; ledger: number }

async function classic(c: Chain, ops: xdr.Operation[], signers: Keypair[] = []): Promise<TxResult> {
  const acct = await c.server.getAccount(c.source.publicKey());
  const b = new TransactionBuilder(acct, { fee: '100000', networkPassphrase: c.passphrase });
  ops.forEach((o) => b.addOperation(o));
  const tx = b.setTimeout(60).build();
  tx.sign(c.source, ...signers);
  return must(await c.send(tx), 'classic tx');
}

async function ensureSub(chain: Chain, keys: ReturnType<typeof loadOrCreateKeys>, dep: ReturnType<typeof requireDeployment>, label: string, rules: Rule[]): Promise<bigint> {
  const vaultId = dep.vault!.contractId;
  const cfg = (await vaultView(chain, vaultId, 'config')) as { next_sub_id: bigint };
  for (let id = 1n; id < BigInt(cfg.next_sub_id); id++) {
    const s = (await vaultView(chain, vaultId, 'sub', [nativeToScVal(id, { type: 'u64' })])) as { label: string } | null;
    if (s && s.label === label) return id;
  }
  return (await registerSub(chain, keys, dep, vaultId, keys.primary.publicKey(), label, rules)).subId;
}

async function main(): Promise<void> {
  const keys = loadOrCreateKeys();
  const dep = requireDeployment();
  if (!dep.vault) throw new Error('run npm run setup first');
  const chain = chainFor(keys);
  const vaultId = dep.vault.contractId;
  const xlm = xlmSac();

  const savings = await ensureSub(chain, keys, dep, 'Soak savings', []);
  const now = BigInt(Math.floor(Date.now() / 1000));
  const shop = await ensureSub(chain, keys, dep, 'Soak shop', [
    { kind: 'split', bps: 2_000, dest: { sub: savings } },
    { kind: 'beneficiaries', shares: [{ to: keys.deployer.publicKey(), bps: 500 }] },
    { kind: 'timeLock', bps: 3_000, releaseAt: now + 86_400n },
    { kind: 'sweepOver', threshold: 300n * XLM, dest: keys.deployer.publicKey() },
  ]);
  console.log(`${ts()} vault ${vaultId} subs: shop ${shop}, savings ${savings}`);

  console.log(`${ts()} funding 13 throwaway payers with Friendbot...`);
  const payers: Chain[] = [];
  for (let i = 0; i < 13; i++) payers.push(new Chain(await newFundedKey(chain)));

  // Clawback-enabled asset (fresh throwaway issuer) for one mid-run clawback.
  const issuer = await newFundedKey(chain);
  const ic = new Chain(issuer);
  const asset = new Asset('DBS', issuer.publicKey());
  saveThrowawayKey(`soak-DBS-issuer-${issuer.publicKey().slice(0, 6)}`, issuer); // to top up the vault after the clawback
  const sac = asset.contractId(chain.passphrase);
  await classic(ic, [Operation.setOptions({ setFlags: (AuthRevocableFlag | AuthClawbackEnabledFlag) as 10 })]);
  await classic(ic, [Operation.changeTrust({ asset, source: payers[0]!.source.publicKey() }), Operation.payment({ destination: payers[0]!.source.publicKey(), asset, amount: '500' })], [payers[0]!.source]);
  must(await ic.submitOp(Operation.createStellarAssetContract({ asset })), 'deploy DBS SAC');
  await ensureToken(chain, keys, dep.guardian.contractId, vaultId, sac, XLM / 10n);

  const startLedger = (await chain.server.getLatestLedger()).sequence;
  const paid: Paid[] = [];
  const pay = async (p: Chain, kind: Paid['kind'], token: string, subId: bigint, amount: bigint) => {
    const r = await payW(p, token, wAddress(vaultId, subId), amount);
    paid.push({ kind, token, subId, amount, hash: r.hash, at: ts(), ledger: r.ledger });
    console.log(`${ts()} ${kind} ${Number(amount) / 1e7} -> sub ${subId} ${r.hash}`);
  };
  const deadline = Date.now() + MINUTES * 60_000;
  const t0 = Date.now();
  const done = new Set<string>();
  const once = (k: string, atMin: number) => !done.has(k) && Date.now() - t0 >= atMin * 60_000 && done.add(k);
  let n = 0;
  while (Date.now() < deadline - 60_000) {
    try {
      if (once('burst1', 8) || once('burst2', 22)) {
        await Promise.all(payers.slice(1, 13).map((p, i) => pay(p, 'burst', xlm, i % 3 === 0 ? savings : shop, BigInt(Math.round(rand(2, 40) * 1e7)))));
      } else if (once('clawback', 15)) {
        await pay(payers[0]!, 'clawback', sac, shop, 80n * XLM);
        const c = must(await ic.submitOp(vaultCall(sac, 'clawback', [Address.fromString(vaultId).toScVal(), nativeToScVal(80n * XLM, { type: 'i128' })])), 'clawback');
        console.log(`${ts()} issuer clawed back 80 DBS from the vault ${c.hash}`);
      } else if (once('dust1', 5) || once('dust2', 18)) {
        await pay(payers[1 + (n % 12)]!, 'dust', xlm, shop, 500_000n); // 0.05 XLM < 0.1 floor
      } else if (once('unknown', 12)) {
        await pay(payers[1 + (n % 12)]!, 'unknown', xlm, 9_999n, 3n * XLM);
      } else {
        await pay(payers[1 + (n % 12)]!, 'pay', xlm, Math.random() < 0.75 ? shop : savings, BigInt(Math.round(rand(0.5, 60) * 1e7)));
      }
    } catch (err) {
      console.log(`${ts()} payment error (continuing): ${err instanceof Error ? err.message : String(err)}`);
    }
    n++;
    await sleep(rand(15_000, 60_000));
  }
  console.log(`${ts()} stopped paying; giving the keeper 90 s to catch up`);
  await sleep(90_000);

  // ---- verify every payment against the vault's own events
  const { transfers } = await findDeposits(chain.server, { vaultId, tokens: [xlm, sac], startLedger, cursor: 0n });
  const byTx = new Map(transfers.map((t) => [t.txHash, t]));
  const { events } = await vaultEvents(chain.server, { vaultId, startLedger });
  const outcome = new Map<string, { name: string; txHash: string; ledger: number; reason?: number }>();
  for (const e of events) {
    const id = e.fields.eventId as bigint | undefined;
    if (id === undefined || id === 0n) continue;
    if (['credited', 'dust_skipped', 'unattributed', 'quarantined'].includes(e.name)) {
      outcome.set(String(id), { name: e.name, txHash: e.txHash, ledger: e.ledger, reason: e.fields.reason as number | undefined });
    }
  }
  const closeTime = new Map<string, number>();
  const timeOf = async (hash: string) => {
    if (!closeTime.has(hash)) {
      const g = await chain.server.getTransaction(hash);
      closeTime.set(hash, 'createdAt' in g && g.createdAt ? Number(g.createdAt) : NaN);
    }
    return closeTime.get(hash)!;
  };
  const rows: (Paid & { eventId?: string; outcome?: string; reason?: number; keeperTx?: string; latencySecs?: number; ok: boolean })[] = [];
  const expect: Record<Paid['kind'], string> = { pay: 'credited', burst: 'credited', dust: 'dust_skipped', unknown: 'unattributed', clawback: 'quarantined' };
  for (const p of paid) {
    const t = byTx.get(p.hash);
    const o = t ? outcome.get(String(t.eventId)) : undefined;
    const lat = o ? (await timeOf(o.txHash)) - (await timeOf(p.hash)) : undefined;
    const ok = o?.name === expect[p.kind] || (p.kind === 'clawback' && o?.name === 'credited'); // keeper won the race
    rows.push({ ...p, eventId: t ? unpackEventId(t.eventId) : undefined, outcome: o?.name, reason: o?.reason, keeperTx: o?.txHash, latencySecs: lat, ok });
  }
  const keeperTxs = [...new Set(rows.map((r) => r.keeperTx).filter((h): h is string => !!h))];
  let fee = 0n;
  for (const h of keeperTxs) {
    const g = await chain.server.getTransaction(h);
    if ('resultXdr' in g && g.resultXdr) fee += BigInt(g.resultXdr.feeCharged.toString());
  }
  const lats = rows.map((r) => r.latencySecs).filter((x): x is number => typeof x === 'number' && !Number.isNaN(x)).sort((a, b) => a - b);
  const pct = (q: number) => lats[Math.min(lats.length - 1, Math.floor(q * lats.length))];
  const cursor = BigInt((await vaultView(chain, vaultId, 'cursor')) as bigint);
  const liab = BigInt((await vaultView(chain, vaultId, 'liabilities', [Address.fromString(xlm).toScVal()])) as bigint);
  const slack = BigInt((await vaultView(chain, vaultId, 'slack', [Address.fromString(xlm).toScVal()])) as bigint);
  const sacLiab = BigInt((await vaultView(chain, vaultId, 'liabilities', [Address.fromString(sac).toScVal()])) as bigint);
  const sacSlack = BigInt((await vaultView(chain, vaultId, 'slack', [Address.fromString(sac).toScVal()])) as bigint);
  const claw = rows.find((r) => r.kind === 'clawback');
  const summary = {
    ranFrom: new Date(t0).toISOString(),
    ranTo: ts(),
    minutes: MINUTES,
    vaultId,
    subs: { shop: String(shop), savings: String(savings) },
    payments: rows.length,
    byKind: Object.fromEntries((['pay', 'burst', 'dust', 'unknown', 'clawback'] as const).map((k) => [k, rows.filter((r) => r.kind === k).length])),
    allAsExpected: rows.every((r) => r.ok),
    notAsExpected: rows.filter((r) => !r.ok).map((r) => ({ hash: r.hash, kind: r.kind, outcome: r.outcome })),
    keeperTxs: keeperTxs.length,
    keeperFeeXlm: Number(fee) / 1e7,
    latencySecs: { min: lats[0], p50: pct(0.5), p90: pct(0.9), max: lats[lats.length - 1] },
    cursor: unpackEventId(cursor),
    xlm: { liabilities: String(liab), slack: String(slack) },
    clawback: {
      outcome: claw?.outcome === 'quarantined' ? 'clawback landed first: payment quarantined' : claw?.outcome === 'credited' ? 'keeper credited first: vault short for this token (negative slack)' : claw?.outcome,
      token: sac,
      liabilities: String(sacLiab),
      slack: String(sacSlack),
    },
  };
  console.log(JSON.stringify(j(summary), null, 2));
  recordEvidence('day9-keeper.json', 'soak', j({ summary, rows }));
  process.exit(summary.allAsExpected ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
