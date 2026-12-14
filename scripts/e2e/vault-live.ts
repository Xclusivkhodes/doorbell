// Live e2e for the vault on testnet (fresh vault per run, real payments):
//  1. keeper path: plain SAC transfer to W -> getEvents -> credit -> split fires
//  2. atomic path: vault.deposit(from, XLM, W, amount) runs rules in one tx
//  3. unknown sub id -> house account
//  4. dust below min_credit -> skipped, cursor advances, stays as slack
//  5. replayed event id -> rejected ON-CHAIN
//  6. keeper over-credits an arrived payment -> rejected ON-CHAIN (solvency)
//  7. a non-keeper calls credit -> rejected ON-CHAIN
// Each rejected call reuses resources from an honest simulation so it is
// applied and fails on the ledger, not only in simulation.
import { Address, Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import { Chain, batchScVal, wAddress, xlmSac, type Deposit } from '@doorbell/sdk';
import { chainFor, loadOrCreateKeys, recordEvidence, requireDeployment } from '../lib/state.ts';
import { XLM, creditOp, deployBenchVault, must, newFundedKey, payW, registerSub, txSummary, waitForDeposits } from '../lib/bench.ts';
import { vaultCall, vaultView } from '../lib/vault-admin.ts';

const results: Record<string, unknown> = {};
let failures = 0;
function check(name: string, ok: boolean, detail: Record<string, unknown>): void {
  results[name] = { ok, ...detail };
  if (!ok) failures++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}`);
}

async function main(): Promise<void> {
  const keys = loadOrCreateKeys();
  const dep = requireDeployment();
  const chain = chainFor(keys);
  const token = xlmSac();
  const tokenVal = Address.fromString(token).toScVal();
  const bench = await deployBenchVault(chain, keys, dep, `e2e-${Date.now()}`, token, 1_000_000n); // dust floor 0.1 XLM
  console.log(`vault ${bench.vaultId}`);
  const vault = bench.vaultId;
  const payerKp = await newFundedKey(chain);
  const payer = new Chain(payerKp, { rpcUrl: process.env.DOORBELL_RPC_URL });
  const keeper = new Chain(keys.keeper, { rpcUrl: process.env.DOORBELL_RPC_URL });
  const bal = async (id: bigint) => (await vaultView(chain, vault, 'balance', [nativeToScVal(id, { type: 'u64' }), tokenVal])) as { free: bigint };
  const cursor = async () => BigInt((await vaultView(chain, vault, 'cursor')) as bigint);
  const slack = async () => BigInt((await vaultView(chain, vault, 'slack', [tokenVal])) as bigint);

  const save = await registerSub(chain, keys, dep, vault, payerKp.publicKey(), 'ama-savings', []);
  const ama = await registerSub(chain, keys, dep, vault, payerKp.publicKey(), 'ama', [
    { kind: 'split', bps: 2_500, dest: { sub: save.subId } },
  ]);
  const w = wAddress(vault, ama.subId);
  results.setup = { vault, vaultDeployTx: bench.deployTx, w, subs: { ama: String(ama.subId), save: String(save.subId) }, registerTxs: [save.tx.hash, ama.tx.hash] };

  // 1. keeper path
  let start = (await chain.server.getLatestLedger()).sequence;
  const pay1 = await payW(payer, token, w, 10n * XLM);
  const [d1] = await waitForDeposits(chain, vault, token, start, 1);
  const honest = await keeper.prepare(creditOp(vault, keys.keeper.publicKey(), batchScVal([d1!])));
  const c1 = must(await keeper.send(honest.tx), 'credit');
  check('keeper path: W payment credited, 25% split to savings', (await bal(ama.subId)).free === 75_000_000n && (await bal(save.subId)).free === 25_000_000n, {
    payment: pay1.hash,
    eventId: String(d1!.eventId),
    credit: txSummary(c1),
  });

  // 2. atomic deposit
  const cBefore = await cursor();
  const dep2 = must(
    await payer.submitOp(
      vaultCall(vault, 'deposit', [
        Address.fromString(payerKp.publicKey()).toScVal(),
        tokenVal,
        Address.fromString(w).toScVal(),
        nativeToScVal(4n * XLM, { type: 'i128' }),
      ]),
    ),
    'deposit',
  );
  check('atomic deposit(MuxedAddress): rules run in the sender tx, cursor untouched', (await bal(ama.subId)).free === 105_000_000n && (await bal(save.subId)).free === 35_000_000n && (await cursor()) === cBefore, {
    deposit: txSummary(dep2),
  });

  // 3 + 4. unknown id -> house, dust skipped (one batch)
  start = (await chain.server.getLatestLedger()).sequence;
  const pay3 = await payW(payer, token, wAddress(vault, 999n), 2n * XLM);
  const pay4 = await payW(payer, token, w, 500_000n); // 0.05 XLM < 0.1 floor
  const ds = await waitForDeposits(chain, vault, token, start, 2);
  const c34 = must(await keeper.submitOp(creditOp(vault, keys.keeper.publicKey(), batchScVal(ds))), 'credit house+dust');
  const last = ds[ds.length - 1]!;
  check('unknown sub id -> house account (id 0)', (await bal(0n)).free === 20_000_000n, { payment: pay3.hash, credit: txSummary(c34) });
  check('dust below min_credit skipped, cursor advanced, kept as slack', (await cursor()) === last.eventId && (await slack()) === 500_000n, {
    payment: pay4.hash,
    credit: c34.hash,
  });

  // 5. replay d1 on-chain
  const replayTx = await keeper.buildWithData(creditOp(vault, keys.keeper.publicKey(), batchScVal([d1!])), honest.sorobanData);
  const replay = await keeper.send(replayTx);
  check('replayed event id rejected on-chain', replay.status === 'FAILED', { tx: txSummary(replay) });

  // 6. over-credit a real arrival on-chain, then credit it honestly
  start = (await chain.server.getLatestLedger()).sequence;
  const pay6 = await payW(payer, token, w, 1n * XLM);
  const [d6] = await waitForDeposits(chain, vault, token, start, 1);
  const inflated: Deposit = { ...d6!, amount: 1_000n * XLM };
  const overTx = await keeper.buildWithData(creditOp(vault, keys.keeper.publicKey(), batchScVal([inflated])), honest.sorobanData);
  const over = await keeper.send(overTx);
  const fair = must(await keeper.submitOp(creditOp(vault, keys.keeper.publicKey(), batchScVal([d6!]))), 'honest credit');
  check('over-credit (1000 XLM claimed for a 1 XLM payment) rejected on-chain; honest credit then succeeds', over.status === 'FAILED' && fair.status === 'SUCCESS', {
    payment: pay6.hash,
    overCredit: txSummary(over),
    honestCredit: txSummary(fair),
  });

  // 7. stranger calls credit
  start = (await chain.server.getLatestLedger()).sequence;
  const pay7 = await payW(payer, token, w, 1n * XLM);
  const [d7] = await waitForDeposits(chain, vault, token, start, 1);
  const strangerKp = Keypair.random();
  await chain.ensureFunded(strangerKp.publicKey());
  const stranger = new Chain(strangerKp, { rpcUrl: process.env.DOORBELL_RPC_URL });
  const strangerTx = await stranger.buildWithData(creditOp(vault, strangerKp.publicKey(), batchScVal([d7!])), honest.sorobanData);
  const str = await stranger.send(strangerTx);
  const fair7 = must(await keeper.submitOp(creditOp(vault, keys.keeper.publicKey(), batchScVal([d7!]))), 'honest credit 7');
  check('non-keeper credit rejected on-chain; the real keeper then credits it', str.status === 'FAILED', {
    payment: pay7.hash,
    tx: txSummary(str),
    keeperCredit: fair7.hash,
  });

  // invariants
  const liab = BigInt((await vaultView(chain, vault, 'liabilities', [tokenVal])) as bigint);
  const internal = (await bal(ama.subId)).free + (await bal(save.subId)).free + (await bal(0n)).free;
  const sl = await slack();
  check('solvency: liabilities == sum of internal balances; slack == only the skipped dust', liab === internal && sl === 500_000n, {
    liabilities: String(liab),
    internalBalances: String(internal),
    slack: String(sl),
  });

  recordEvidence('day3-e2e.json', 'vault-live', { at: new Date().toISOString(), result: failures === 0 ? 'PASS' : 'FAIL', ...results });
  console.log(failures === 0 ? 'e2e PASS' : `e2e FAIL (${failures})`);
  if (failures) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
