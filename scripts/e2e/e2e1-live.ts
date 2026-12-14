// Live E2E #1 on testnet: several sub-accounts, XLM and real Circle testnet
// USDC (bought on the testnet DEX, no faucet form), the keeper engine, withdraw
// with SpendPolicy, owner-only tightening, house reassignment and claims.
// Fresh vault per run (admin = the setup guardian), fresh throwaway keys.
// Every number is checked against an independent model of the rule math and
// against the vault's books; every rejection is a transaction that FAILED on
// the ledger. Writes docs/evidence/day4-e2e1.json and real-event fixtures to
// packages/sdk/test/fixtures/.
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  Address,
  Asset,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  Chain,
  KEEPER_BATCH,
  Keeper,
  TESTNET_USDC,
  bpsOf,
  findDeposits,
  decodeGuardianEvent,
  decodeTransfer,
  policyScVal,
  primaryAuthorizer,
  rawEvent,
  rawEventToJson,
  usdcSac,
  vaultEvents,
  wAddress,
  xlmSac,
  type RawEvent,
  type SpendPolicy,
  type TxResult,
} from '@doorbell/sdk';
import { ROOT, chainFor, loadOrCreateKeys, recordEvidence, requireDeployment } from '../lib/state.ts';
import { XLM, deployBenchVault, must, newFundedKey, payW, registerSub, txSummary } from '../lib/bench.ts';
import { asAdmin, ensureToken, vaultCall, vaultView } from '../lib/vault-admin.ts';

const results: Record<string, unknown> = {};
let failures = 0;
function check(name: string, ok: boolean, detail: Record<string, unknown> = {}): void {
  results[name] = { ok, ...detail };
  if (!ok) failures++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}`);
  if (!ok) console.log(JSON.stringify(detail, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const u64 = (n: bigint) => nativeToScVal(n, { type: 'u64' });
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });
const addr = (a: string) => Address.fromString(a).toScVal();
const USDC = 10_000_000n; // 7 decimals on Stellar

/** Classic tx: add a USDC trustline and buy USDC with XLM on the testnet DEX. */
async function buyUsdc(c: Chain, sendXlm: string, minUsdc: string): Promise<TxResult> {
  const acct = await c.server.getAccount(c.source.publicKey());
  const tx = new TransactionBuilder(acct, { fee: '100000', networkPassphrase: c.passphrase })
    .addOperation(Operation.changeTrust({ asset: TESTNET_USDC }))
    .addOperation(
      Operation.pathPaymentStrictSend({
        sendAsset: Asset.native(),
        sendAmount: sendXlm,
        destination: c.source.publicKey(),
        destAsset: TESTNET_USDC,
        destMin: minUsdc,
        path: [],
      }),
    )
    .setTimeout(60)
    .build();
  tx.sign(c.source);
  return must(await c.send(tx), 'buy USDC on the testnet DEX');
}

async function addTrustline(c: Chain): Promise<TxResult> {
  const acct = await c.server.getAccount(c.source.publicKey());
  const tx = new TransactionBuilder(acct, { fee: '100000', networkPassphrase: c.passphrase })
    .addOperation(Operation.changeTrust({ asset: TESTNET_USDC }))
    .setTimeout(60)
    .build();
  tx.sign(c.source);
  return must(await c.send(tx), 'changeTrust');
}

/**
 * Submits `op` authorized only by the tx source (no other signatures), with
 * resources from an honest simulation of a sibling call. Used for calls the
 * contract must refuse, so they fail on the ledger instead of in simulation.
 */
async function forceAsSource(c: Chain, op: xdr.Operation, template: xdr.SorobanTransactionData): Promise<TxResult> {
  const body = op.body;
  if (body.type !== 'invokeHostFunction') throw new Error('not a contract call');
  const hf = body.invokeHostFunctionOp.hostFunction;
  if (hf.type !== 'hostFunctionTypeInvokeContract') throw new Error('not invokeContract');
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(hf.invokeContract),
      subInvocations: [],
    }),
  });
  const r = template.resources;
  const data = new SorobanDataBuilder(template)
    .setResources(r.instructions + 2_000_000, r.diskReadBytes, r.writeBytes + 1_000)
    .setResourceFee(BigInt(template.resourceFee.toString()) + 1_000_000n)
    .build();
  return c.send(await c.buildWithData(Operation.invokeHostFunction({ func: hf, auth: [entry] }), data));
}

/** Independent model of the vault's rule math for the rules used below. */
class Model {
  free = new Map<string, bigint>();
  locked = new Map<string, bigint>();
  ext = new Map<string, bigint>();
  claims = new Map<string, bigint>();
  private add(m: Map<string, bigint>, k: string, v: bigint) {
    m.set(k, (m.get(k) ?? 0n) + v);
  }
  f(sub: bigint, token: string) {
    return this.free.get(`${sub}|${token}`) ?? 0n;
  }
  l(sub: bigint, token: string) {
    return this.locked.get(`${sub}|${token}`) ?? 0n;
  }
  credit(sub: bigint, token: string, amount: bigint, rules: ModelRules) {
    let rest = amount;
    for (const s of rules.splits ?? []) {
      if (s.token && s.token !== token) continue;
      const x = bpsOf(amount, s.bps);
      this.add(this.free, `${s.toSub}|${token}`, x);
      rest -= x;
    }
    for (const b of rules.shares ?? []) {
      if (b.token && b.token !== token) continue;
      const x = bpsOf(amount, b.bps);
      if (b.canReceive(token)) this.add(this.ext, `${b.to}|${token}`, x);
      else this.add(this.claims, `${b.to}|${token}`, x);
      rest -= x;
    }
    if (rules.lock && (!rules.lock.token || rules.lock.token === token)) {
      const x = bpsOf(rest, rules.lock.bps);
      this.add(this.locked, `${sub}|${token}`, x);
      rest -= x;
    }
    this.add(this.free, `${sub}|${token}`, rest);
    if (rules.sweep && (!rules.sweep.token || rules.sweep.token === token)) {
      const fr = this.f(sub, token);
      if (fr > rules.sweep.threshold) {
        this.free.set(`${sub}|${token}`, rules.sweep.threshold);
        this.add(this.ext, `${rules.sweep.to}|${token}`, fr - rules.sweep.threshold);
      }
    }
  }
  withdraw(sub: bigint, token: string, amount: bigint) {
    this.add(this.free, `${sub}|${token}`, -amount);
  }
}
interface ModelRules {
  splits?: { token?: string; bps: number; toSub: bigint }[];
  shares?: { token?: string; to: string; bps: number; canReceive: (token: string) => boolean }[];
  lock?: { token?: string; bps: number };
  sweep?: { token?: string; threshold: bigint; to: string };
}

async function main(): Promise<void> {
  const keys = loadOrCreateKeys();
  const dep = requireDeployment();
  const chain = chainFor(keys);
  const rpcUrl = process.env.DOORBELL_RPC_URL;
  const xlm = xlmSac();
  const usdc = usdcSac();
  const startLedger = (await chain.server.getLatestLedger()).sequence;

  // ---------------------------------------------------------------- setup
  const bench = await deployBenchVault(chain, keys, dep, `e2e1-${Date.now()}`, xlm, 1_000_000n);
  const vault = bench.vaultId;
  const usdcAllow = await ensureToken(chain, keys, dep.guardian.contractId, vault, usdc, 100_000n);
  console.log(`vault ${vault}`);
  const [payerA, payerB, usdcPayer, amaOwner, kofiOwner, family, cold, keeper2] = await Promise.all(
    Array.from({ length: 8 }, () => newFundedKey(chain)),
  );
  const ch = (kp: Keypair) => new Chain(kp, { rpcUrl });
  const buy = await buyUsdc(ch(usdcPayer!), '60', '50');
  const now = Number((await chain.server.getLedgers({ startLedger: (await chain.server.getLatestLedger()).sequence, pagination: { limit: 1 } })).ledgers[0]!.ledgerCloseTime);
  const lockUntil = BigInt(now + 420);
  const amaPolicy: SpendPolicy = { perTxMax: 50n * XLM, periodMax: 80n * XLM, periodSecs: 3_600n, allowedDests: [amaOwner!.publicKey(), cold!.publicKey()] };

  const save = await registerSub(chain, keys, dep, vault, amaOwner!.publicKey(), 'ama-savings', []);
  const ama = await registerSub(
    chain, keys, dep, vault, amaOwner!.publicKey(), 'ama',
    [
      { kind: 'split', bps: 2_000, dest: { sub: save.subId } },
      { kind: 'beneficiaries', shares: [{ to: family!.publicKey(), bps: 1_000 }] },
    ],
    { controller: 'Owner', policy: amaPolicy },
  );
  const kofi = await registerSub(chain, keys, dep, vault, kofiOwner!.publicKey(), 'kofi-shop', [
    { kind: 'timeLock', token: xlm, bps: 2_500, releaseAt: lockUntil },
    { kind: 'sweepOver', token: xlm, threshold: 30n * XLM, dest: cold!.publicKey() },
  ]);
  const remit = await registerSub(chain, keys, dep, vault, amaOwner!.publicKey(), 'remit-usdc', [
    { kind: 'split', token: usdc, bps: 5_000, dest: { sub: save.subId } },
    { kind: 'beneficiaries', token: usdc, shares: [{ to: family!.publicKey(), bps: 1_000 }] },
  ]);
  const famHasUsdc = { v: false };
  const rules = new Map<bigint, ModelRules>([
    [save.subId, {}],
    [ama.subId, { splits: [{ bps: 2_000, toSub: save.subId }], shares: [{ to: family!.publicKey(), bps: 1_000, canReceive: (t) => t === xlm || famHasUsdc.v }] }],
    [kofi.subId, { lock: { token: xlm, bps: 2_500 }, sweep: { token: xlm, threshold: 30n * XLM, to: cold!.publicKey() } }],
    [remit.subId, { splits: [{ token: usdc, bps: 5_000, toSub: save.subId }], shares: [{ token: usdc, to: family!.publicKey(), bps: 1_000, canReceive: (t) => t === xlm || famHasUsdc.v }] }],
  ]);
  const UNKNOWN = 999n;
  results.setup = {
    vault,
    vaultDeployTx: bench.deployTx,
    usdcAllowTx: usdcAllow?.hash,
    usdcPurchaseTx: buy.hash,
    subs: Object.fromEntries([['save', save], ['ama', ama], ['kofi', kofi], ['remit', remit]].map(([k, s]) => {
      const x = s as { subId: bigint; tx: TxResult };
      return [k, { id: String(x.subId), w: wAddress(vault, x.subId), registerTx: x.tx.hash }];
    })),
    unknownW: wAddress(vault, UNKNOWN),
    amaPolicy: { ...amaPolicy, perTxMax: String(amaPolicy.perTxMax), periodMax: String(amaPolicy.periodMax), periodSecs: String(amaPolicy.periodSecs) },
  };
  const model = new Model();
  const xbal = async (token: string, who: string) => BigInt(scValToNative((await chain.simulateOp(Operation.invokeContractFunction({ contract: token, function: 'balance', args: [addr(who)] })))!) as bigint);
  const vbal = async (sub: bigint, token: string) => {
    const b = (await vaultView(chain, vault, 'balance', [u64(sub), addr(token)])) as { free: bigint; locked: { amount: bigint }[] };
    return { free: BigInt(b.free), locked: b.locked.reduce((n, t) => n + BigInt(t.amount), 0n) };
  };
  let famXlm0 = await xbal(xlm, family!.publicKey());
  const coldXlm0 = await xbal(xlm, cold!.publicKey());

  // ---------------------------------------------------------------- 14 real payments, 3 senders in parallel
  const plan: { payer: Keypair; token: string; sub: bigint; amount: bigint }[] = [
    ...[30n, 25n, 20n, 35n, 15n].map((a, i) => ({ payer: i % 2 ? payerB! : payerA!, token: xlm, sub: ama.subId, amount: a * XLM })),
    ...[25n, 18n, 11n, 9n].map((a, i) => ({ payer: i % 2 ? payerA! : payerB!, token: xlm, sub: kofi.subId, amount: a * XLM })),
    ...[6n, 7n].map((a) => ({ payer: payerA!, token: xlm, sub: save.subId, amount: a * XLM })),
    { payer: payerB!, token: xlm, sub: UNKNOWN, amount: 4n * XLM },
    ...[20n, 13n].map((a) => ({ payer: usdcPayer!, token: usdc, sub: remit.subId, amount: a * USDC })),
  ];
  const bySender = new Map<string, typeof plan>();
  for (const p of plan) bySender.set(p.payer.publicKey(), [...(bySender.get(p.payer.publicKey()) ?? []), p]);
  const payTxs: Record<string, string> = {};
  await Promise.all(
    [...bySender.values()].map(async (list) => {
      const c = ch(list[0]!.payer);
      for (const p of list) {
        const r = await payW(c, p.token, wAddress(vault, p.sub), p.amount);
        payTxs[r.hash] = `${p.token === xlm ? 'XLM' : 'USDC'} ${p.amount} -> sub ${p.sub}`;
      }
    }),
  );
  results.payments = payTxs;

  // ---------------------------------------------------------------- keeper engine (stateless, batch 10)
  const keeperChain = new Chain(keys.keeper, { rpcUrl });
  const k1 = new Keeper({ chain: keeperChain, vaultId: vault, floorLedger: startLedger });
  async function waitFound(n: number): Promise<void> {
    for (let i = 0; i < 30; i++) {
      const cursor = BigInt((await vaultView(chain, vault, 'cursor')) as bigint);
      const { deposits } = await findDeposits(chain.server, { vaultId: vault, tokens: [xlm, usdc], startLedger, cursor });
      if (deposits.length >= n) return;
      await sleep(2_000);
    }
    throw new Error(`RPC did not show ${n} deposits`);
  }
  await waitFound(plan.length);
  const t1 = await k1.tick();
  // the model, in the order the keeper credited (event order)
  for (const d of t1.credited) {
    if (d.subId === UNKNOWN) model.free.set(`0|${d.token}`, model.f(0n, d.token) + d.amount);
    else model.credit(d.subId, d.token, d.amount, rules.get(d.subId)!);
  }
  const batchSizes = t1.txs.map((t) => t.contractEvents);
  check(`keeper credits all ${plan.length} payments in batches of ${KEEPER_BATCH}`, t1.credited.length === plan.length && t1.txs.length === Math.ceil(plan.length / KEEPER_BATCH) && t1.txs.every((t) => t.status === 'SUCCESS'), {
    credits: t1.txs.map(txSummary),
    batches: t1.txs.length,
    eventsPerTx: batchSizes,
    cursorAfter: String(t1.cursorAfter),
  });

  async function booksMatch(label: string): Promise<boolean> {
    const rows: Record<string, unknown> = {};
    let ok = true;
    for (const [name, sub] of [['house', 0n], ['save', save.subId], ['ama', ama.subId], ['kofi', kofi.subId], ['remit', remit.subId]] as const) {
      for (const [tn, t] of [['XLM', xlm], ['USDC', usdc]] as const) {
        const b = await vbal(sub, t);
        const want = { free: model.f(sub, t), locked: model.l(sub, t) };
        if (b.free !== want.free || b.locked !== want.locked) ok = false;
        if (b.free || b.locked || want.free || want.locked) rows[`${name}.${tn}`] = { chain: { free: String(b.free), locked: String(b.locked) }, model: { free: String(want.free), locked: String(want.locked) } };
      }
    }
    const famX = (await xbal(xlm, family!.publicKey())) - famXlm0;
    const coldX = (await xbal(xlm, cold!.publicKey())) - coldXlm0;
    const famClaim = BigInt((await vaultView(chain, vault, 'claimable', [addr(family!.publicKey()), addr(usdc)])) as bigint);
    const wantFam = model.ext.get(`${family!.publicKey()}|${xlm}`) ?? 0n;
    const wantCold = model.ext.get(`${cold!.publicKey()}|${xlm}`) ?? 0n;
    const wantClaim = model.claims.get(`${family!.publicKey()}|${usdc}`) ?? 0n;
    if (famX !== wantFam || coldX !== wantCold || famClaim !== wantClaim) ok = false;
    rows.external = { familyXlm: [String(famX), String(wantFam)], coldXlm: [String(coldX), String(wantCold)], familyUsdcClaim: [String(famClaim), String(wantClaim)] };
    results[`books: ${label}`] = rows;
    return ok;
  }
  check('balances match the independent rule model (5 subs x 2 tokens + payouts + claim)', await booksMatch('after keeper'));

  // ---------------------------------------------------------------- restart idempotency + racing keepers
  const k2 = new Keeper({ chain: keeperChain, vaultId: vault, floorLedger: startLedger });
  const t2 = await k2.tick();
  check('restarted keeper (new instance, no local state) finds nothing to credit', t2.found === 0 && t2.txs.length === 0 && t2.cursorAfter === t1.cursorAfter, {
    scannedFrom: t2.scannedFrom,
    cursor: String(t2.cursorAfter),
  });
  const rot = must(
    await asAdmin(chain, keys, dep.guardian.contractId, vaultCall(vault, 'set_keepers', [xdr.ScVal.scvVec([addr(keys.keeper.publicKey()), addr(keeper2!.publicKey())])])),
    'set_keepers',
  );
  const racePays: string[] = [];
  for (const a of [3n, 4n, 5n]) racePays.push((await payW(ch(payerA!), xlm, wAddress(vault, ama.subId), a * XLM)).hash);
  await waitFound(3);
  const kA = new Keeper({ chain: keeperChain, vaultId: vault, floorLedger: startLedger });
  const kB = new Keeper({ chain: new Chain(keeper2!, { rpcUrl }), vaultId: vault, floorLedger: startLedger });
  const [ra, rb] = await Promise.all([kA.tick(), kB.tick()]);
  const creditedOnce = [...ra.credited, ...rb.credited];
  const winners = [ra, rb].filter((r) => r.txs.some((t) => t.status === 'SUCCESS')).length;
  // whichever keeper landed, each payment is in the books exactly once
  const seen = new Set<string>();
  for (const d of creditedOnce) seen.add(String(d.eventId));
  for (const d of creditedOnce) model.credit(d.subId, d.token, d.amount, rules.get(d.subId)!);
  check('two keepers racing on the same 3 payments: credited exactly once', seen.size === 3 && creditedOnce.length === 3 && winners >= 1 && (await booksMatch('after race')), {
    setKeepersTx: rot.hash,
    payments: racePays,
    keeperA: { found: ra.found, credited: ra.credited.length, raced: !!ra.raced, txs: ra.txs.map(txSummary) },
    keeperB: { found: rb.found, credited: rb.credited.length, raced: !!rb.raced, txs: rb.txs.map(txSummary) },
  });

  // ---------------------------------------------------------------- the keeper daemon CLI (separate process)
  // A zero-amount transfer (anyone can send one) must be skipped, not stall the queue.
  let zeroPay: string | undefined;
  try {
    zeroPay = (await payW(ch(payerA!), xlm, wAddress(vault, ama.subId), 0n)).hash;
  } catch (e) {
    zeroPay = undefined;
    console.log('zero-amount transfer not accepted by the SAC:', e instanceof Error ? e.message : e);
  }
  const cliPay = await payW(ch(payerB!), xlm, wAddress(vault, save.subId), 2n * XLM);
  await waitFound(zeroPay ? 2 : 1);
  const env = { ...process.env, DOORBELL_VAULT_ID: vault, DOORBELL_FLOOR_LEDGER: String(startLedger) };
  const run1 = spawnSync('npx', ['tsx', 'apps/keeper/main.ts', '--once'], { cwd: ROOT, env, encoding: 'utf8' });
  const run2 = spawnSync('npx', ['tsx', 'apps/keeper/main.ts', '--once'], { cwd: ROOT, env, encoding: 'utf8' });
  model.credit(save.subId, xlm, 2n * XLM, {});
  const cliTx = /SUCCESS https:\/\/\S+\/tx\/([0-9a-f]{64})/.exec(run1.stdout)?.[1];
  check(zeroPay ? 'keeper daemon CLI: a zero-amount W transfer is skipped and the next payment is credited in the same batch; a restarted run credits nothing' : 'keeper daemon CLI credits a new payment; a restarted run credits nothing', run1.status === 0 && !!cliTx && run2.status === 0 && !/credited/.test(run2.stdout) && (await booksMatch('after CLI')), {
    payment: cliPay.hash,
    zeroAmountPayment: zeroPay ?? null,
    creditTx: cliTx,
    run1: run1.stdout.trim().split('\n'),
    run2: run2.stdout.trim().split('\n'),
  });

  // ---------------------------------------------------------------- withdraw + SpendPolicy (owner-controlled sub)
  const owner = ch(amaOwner!);
  const w = (amount: bigint, to: string) => vaultCall(vault, 'withdraw', [u64(ama.subId), addr(xlm), addr(to), i128(amount)]);
  const ok1 = must(await owner.submitOp(w(10n * XLM, amaOwner!.publicKey())), 'withdraw');
  model.withdraw(ama.subId, xlm, 10n * XLM);
  check('owner withdraws 10 XLM within policy', (await booksMatch('after withdraw')), txSummary(ok1));
  const template = (await owner.prepare(w(1n * XLM, amaOwner!.publicKey()))).sorobanData;
  const overTx = await forceAsSource(owner, w(51n * XLM, amaOwner!.publicKey()), template);
  check('over per_tx_max (51 > 50 XLM) rejected on-chain', overTx.status === 'FAILED', txSummary(overTx));
  const stranger = Keypair.random().publicKey();
  const destTx = await forceAsSource(owner, w(1n * XLM, stranger), template);
  check('destination not on allowed_dests rejected on-chain', destTx.status === 'FAILED', txSummary(destTx));
  const ok2 = must(await owner.submitOp(w(40n * XLM, cold!.publicKey())), 'withdraw 2');
  model.withdraw(ama.subId, xlm, 40n * XLM);
  model.ext.set(`${cold!.publicKey()}|${xlm}`, (model.ext.get(`${cold!.publicKey()}|${xlm}`) ?? 0n) + 40n * XLM);
  const spent = (await vaultView(chain, vault, 'spent', [u64(ama.subId), addr(xlm)])) as { spent: bigint };
  const periodTx = await forceAsSource(owner, w(31n * XLM, amaOwner!.publicKey()), template);
  const freeNow = (await vbal(ama.subId, xlm)).free;
  check('period cap (50 + 31 > 80 XLM per hour) rejected on-chain, with enough free balance', periodTx.status === 'FAILED' && BigInt(spent.spent) === 50n * XLM && freeNow > 31n * XLM, {
    secondWithdraw: txSummary(ok2),
    spentInWindow: String(spent.spent),
    freeBalance: String(freeNow),
    rejected: txSummary(periodTx),
  });
  const ownerOnly = new Map<string, number>();
  // tighten alone
  const tighter: SpendPolicy = { ...amaPolicy, perTxMax: 40n * XLM };
  // Positive control for forceAsSource: the same hand-built, source-only path
  // succeeds when the contract allows the call, so its rejections above and
  // below are the contract's decisions, not a bad footprint.
  const tightenOp = vaultCall(vault, 'set_policy', [u64(ama.subId), policyScVal(tighter)]);
  const tightenTx = must(await forceAsSource(owner, tightenOp, (await owner.prepare(tightenOp)).sorobanData), 'tighten (hand-built, owner-only)');
  ownerOnly.set('tighten', 1);
  // loosen alone -> fails on-chain
  const looser: SpendPolicy = { ...amaPolicy, perTxMax: 100n * XLM };
  const loosenOp = vaultCall(vault, 'set_policy', [u64(ama.subId), policyScVal(looser)]);
  const loosenTemplate = (await owner.prepare(loosenOp)).sorobanData;
  const loosenAlone = await forceAsSource(owner, loosenOp, loosenTemplate);
  const afterAlone = ((await vaultView(chain, vault, 'sub', [u64(ama.subId)])) as { policy: { per_tx_max: bigint } }).policy.per_tx_max;
  // loosen with the admin (guardian) co-signing -> ok
  const loosenBoth = must(await owner.submitOp(loosenOp, primaryAuthorizer(owner, dep.guardian.contractId, keys.primary)), 'loosen with admin');
  const afterBoth = ((await vaultView(chain, vault, 'sub', [u64(ama.subId)])) as { policy: { per_tx_max: bigint } }).policy.per_tx_max;
  check('owner tightens alone (hand-built owner-only tx); loosening alone fails on-chain; loosening with the admin co-signing works', BigInt(afterAlone) === 40n * XLM && BigInt(afterBoth) === 100n * XLM && loosenAlone.status === 'FAILED', {
    tightenOwnerOnly: txSummary(tightenTx),
    loosenOwnerOnly: txSummary(loosenAlone),
    loosenOwnerPlusGuardian: txSummary(loosenBoth),
  });

  // ---------------------------------------------------------------- house reassignment
  const house = await vbal(0n, xlm);
  const assign = must(await asAdmin(chain, keys, dep.guardian.contractId, vaultCall(vault, 'assign_house', [addr(xlm), u64(kofi.subId), i128(house.free)])), 'assign_house');
  model.free.set(`0|${xlm}`, 0n);
  model.credit(kofi.subId, xlm, house.free, rules.get(kofi.subId)!);
  check('admin reassigns the unknown-id payment from house to kofi; kofi rules run', house.free === 4n * XLM && (await booksMatch('after house')), txSummary(assign));

  // ---------------------------------------------------------------- USDC claim (payout failed: no trustline)
  const famChain = ch(family!);
  const famXlmBeforeClaim = await xbal(xlm, family!.publicKey());
  const trust = await addTrustline(famChain);
  const claimTx = must(await famChain.submitOp(vaultCall(vault, 'claim', [addr(family!.publicKey()), addr(usdc)])), 'claim');
  const famUsdc = await xbal(usdc, family!.publicKey());
  const wantClaim = model.claims.get(`${family!.publicKey()}|${usdc}`) ?? 0n;
  model.claims.set(`${family!.publicKey()}|${usdc}`, 0n);
  check('USDC beneficiary without a trustline got a claim; after changeTrust it claims the exact amount', famUsdc === wantClaim && wantClaim > 0n, {
    claimAmount: String(wantClaim),
    changeTrust: trust.hash,
    claim: txSummary(claimTx),
  });
  // the family paid fees for changeTrust + claim: shift its XLM baseline by them
  famXlm0 -= famXlmBeforeClaim - (await xbal(xlm, family!.publicKey()));

  // ---------------------------------------------------------------- locked tranche: excluded, then matures
  const kofiChain = ch(kofiOwner!);
  const kb = await vbal(kofi.subId, xlm);
  const kw = (amount: bigint) => vaultCall(vault, 'withdraw', [u64(kofi.subId), addr(xlm), addr(kofiOwner!.publicKey()), i128(amount)]);
  const kTemplate = (await kofiChain.prepare(kw(1n))).sorobanData;
  const lockedTx = await forceAsSource(kofiChain, kw(kb.free + 1n), kTemplate);
  for (;;) {
    const seq = (await chain.server.getLatestLedger()).sequence;
    const t = Number((await chain.server.getLedgers({ startLedger: seq, pagination: { limit: 1 } })).ledgers[0]!.ledgerCloseTime);
    if (t > Number(lockUntil) + 5) break;
    await sleep(10_000);
  }
  const all = kb.free + kb.locked;
  const matured = must(await kofiChain.submitOp(kw(all)), 'withdraw matured');
  model.free.set(`${kofi.subId}|${xlm}`, 0n);
  model.locked.set(`${kofi.subId}|${xlm}`, 0n);
  check('locked tranche excluded from withdraw (on-chain), withdrawable after release_at', lockedTx.status === 'FAILED' && (await vbal(kofi.subId, xlm)).free === 0n && (await vbal(kofi.subId, xlm)).locked === 0n, {
    free: String(kb.free),
    locked: String(kb.locked),
    releaseAt: String(lockUntil),
    rejected: txSummary(lockedTx),
    afterRelease: txSummary(matured),
  });

  // ---------------------------------------------------------------- solvency per token
  const solvency: Record<string, unknown> = {};
  let solvent = true;
  for (const [tn, t] of [['XLM', xlm], ['USDC', usdc]] as const) {
    let internal = 0n;
    for (const sub of [0n, save.subId, ama.subId, kofi.subId, remit.subId]) {
      const b = await vbal(sub, t);
      internal += b.free + b.locked;
    }
    const claims = BigInt((await vaultView(chain, vault, 'claimable', [addr(family!.publicKey()), addr(t)])) as bigint);
    const liab = BigInt((await vaultView(chain, vault, 'liabilities', [addr(t)])) as bigint);
    const held = await xbal(t, vault);
    if (liab !== internal + claims || held !== liab) solvent = false;
    solvency[tn] = { liabilities: String(liab), internal: String(internal), claims: String(claims), held: String(held) };
  }
  check('books: liabilities == internal balances + claims == tokens held (XLM and USDC)', solvent && (await booksMatch('final')), solvency);

  // ---------------------------------------------------------------- fixtures from these real transactions
  const ev = await vaultEvents(chain.server, { vaultId: vault, startLedger });
  const transfers: RawEvent[] = [];
  let cur: string | undefined;
  for (let page = 0; page < 10; page++) {
    const req = { filters: [{ type: 'contract' as const, contractIds: [xlm, usdc], topics: [[xdr.ScVal.scvSymbol('transfer').toXDR('base64'), '*', addr(vault).toXDR('base64'), '*']] }], limit: 100 };
    const res = await chain.server.getEvents(cur ? { ...req, cursor: cur } : { ...req, startLedger });
    for (const e of res.events) {
      const r = rawEvent(e);
      if (r && decodeTransfer(r)?.muxedId !== undefined) transfers.push(r);
    }
    if (res.events.length < req.limit) break;
    cur = res.cursor;
  }
  const g = await chain.server.getEvents({ startLedger: Math.max(startLedger - 2_000, (await chain.server.getHealth()).oldestLedger), filters: [{ type: 'contract', contractIds: [dep.guardian.contractId] }], limit: 50 });
  const guardianRaw = g.events.map(rawEvent).filter((x): x is RawEvent => !!x && !!decodeGuardianEvent(x));
  const dir = join(ROOT, 'packages', 'sdk', 'test', 'fixtures');
  mkdirSync(dir, { recursive: true });
  const fixture = {
    source: 'Captured from real Stellar testnet transactions by scripts/e2e/e2e1-live.ts',
    capturedAt: new Date().toISOString(),
    vault,
    guardian: dep.guardian.contractId,
    tokens: { XLM: xlm, USDC: usdc },
    vaultEvents: ev.raw.map(rawEventToJson),
    wTransfers: transfers.map(rawEventToJson),
    guardianEvents: guardianRaw.map(rawEventToJson),
  };
  writeFileSync(join(dir, 'testnet-events.json'), JSON.stringify(fixture, null, 2) + '\n');
  const names = new Map<string, number>();
  for (const e of ev.events) names.set(e.name, (names.get(e.name) ?? 0) + 1);
  results.fixtures = { vaultEvents: Object.fromEntries(names), wTransfers: transfers.length, guardianEvents: guardianRaw.length };
  console.log('fixtures', JSON.stringify(results.fixtures));

  recordEvidence('day4-e2e1.json', 'E2E1', {
    result: failures === 0 ? 'PASS' : 'FAIL',
    at: new Date().toISOString(),
    ...JSON.parse(JSON.stringify(results, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))),
  });
  console.log(`E2E #1: ${failures === 0 ? 'PASS' : `${failures} FAILED`}`);
  if (failures) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
