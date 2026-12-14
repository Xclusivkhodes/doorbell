// doorbell CLI (testnet):
//
//   npm run doorbell -- pay <W-address> <amount> [--asset XLM|USDC|C…] [--atomic]
//       Plain SAC transfer to the W-address (the keeper path; what any contract
//       or CLI sender does). --atomic calls vault.deposit instead, so the rules
//       run in this transaction. Payer: DOORBELL_PAYER_SECRET, else a throwaway
//       key kept in .doorbell/throwaway-keys.json ("cli-payer", Friendbot-funded).
//
//   npm run doorbell -- verify <tx-hash>
//       Decodes the transaction's events: W payments (which sub-account), and
//       for every credited deposit the split (to other sub-accounts, paid out,
//       to claims, locked, kept). For a plain payment it also finds the keeper's
//       credit, if there is one yet.
//
// DOORBELL_RPC_URL overrides the RPC (default: SDF testnet RPC).
import { Address, Keypair, StrKey, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
const xdrNs = xdr;
import {
  Chain,
  TESTNET,
  explainEvents,
  formatReport,
  fmtUnits,
  parseUnits,
  parseW,
  rawEvent,
  txUrl,
  unpackEventId,
  usdcSac,
  vaultEvents,
  xlmSac,
  type RawEvent,
} from '@doorbell/sdk';
import { loadThrowawayKey, saveThrowawayKey } from '../../scripts/lib/state.ts';

const RPC = process.env.DOORBELL_RPC_URL ?? TESTNET.rpcUrl;
const server = new rpc.Server(RPC);
const SYMBOLS: Record<string, string> = { [xlmSac()]: 'XLM', [usdcSac()]: 'USDC' };
const symbol = (t: string) => SYMBOLS[t] ?? t.slice(0, 4) + '…' + t.slice(-4);

function usage(): never {
  console.error('usage: doorbell pay <W-address> <amount> [--asset XLM|USDC|C…] [--atomic]\n       doorbell verify <tx-hash>');
  process.exit(2);
}

function payer(): Keypair {
  if (process.env.DOORBELL_PAYER_SECRET) return Keypair.fromSecret(process.env.DOORBELL_PAYER_SECRET);
  let kp = loadThrowawayKey('cli-payer');
  if (!kp) {
    kp = Keypair.random();
    saveThrowawayKey('cli-payer', kp);
  }
  return kp;
}

async function pay(args: string[]): Promise<void> {
  const [w, amt] = args.filter((a) => !a.startsWith('--'));
  if (!w || !amt) usage();
  const { vaultId, subId } = parseW(w);
  const ai = args.indexOf('--asset');
  const asset = ai >= 0 ? args[ai + 1] ?? 'XLM' : 'XLM';
  const token = asset.toUpperCase() === 'XLM' ? xlmSac() : asset.toUpperCase() === 'USDC' ? usdcSac() : asset;
  if (!StrKey.isValidContract(token)) throw new Error(`--asset must be XLM, USDC or a token contract id (C…), got ${asset}`);
  const amount = parseUnits(amt);
  const kp = payer();
  const chain = new Chain(kp, { rpcUrl: RPC });
  const funded = await chain.ensureFunded(kp.publicKey());
  console.log(`payer    ${kp.publicKey()}${funded ? ' (funded by Friendbot ' + txUrl(funded) + ')' : ''}`);
  console.log(`paying   ${fmtUnits(amount)} ${symbol(token)} to sub-account ${subId} of vault ${vaultId}`);
  const atomic = args.includes('--atomic');
  const res = await chain.submitOp(
    atomic
      ? (await import('@stellar/stellar-sdk')).Operation.invokeContractFunction({
          contract: vaultId,
          function: 'deposit',
          args: [Address.fromString(kp.publicKey()).toScVal(), Address.fromString(token).toScVal(), Address.fromString(w).toScVal(), nativeToScVal(amount, { type: 'i128' })],
        })
      : (await import('@stellar/stellar-sdk')).Operation.invokeContractFunction({
          contract: token,
          function: 'transfer',
          args: [Address.fromString(kp.publicKey()).toScVal(), Address.fromString(w).toScVal(), nativeToScVal(amount, { type: 'i128' })],
        }),
  );
  console.log(`${res.status.padEnd(8)} ${txUrl(res.hash)}`);
  if (res.status !== 'SUCCESS') process.exit(1);
  console.log(atomic ? 'The rules ran in this transaction.' : 'A keeper credits it: the hosted keeper runs about every 5 minutes (GitHub can delay it), or run npm run keeper -- --once.');
  console.log(`Check it: npm run doorbell -- verify ${res.hash}`);
}

/** Read-only contract call (simulation only; the source account need not exist). */
async function view(contract: string, fn: string): Promise<unknown> {
  const sdk = await import('@stellar/stellar-sdk');
  const tx = new sdk.TransactionBuilder(new sdk.Account(Keypair.random().publicKey(), '0'), { fee: '100', networkPassphrase: TESTNET.passphrase })
    .addOperation(sdk.Operation.invokeContractFunction({ contract, function: fn, args: [] }))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) throw new Error(`${fn}() simulation failed`);
  return scValToNative(sim.result.retval);
}

/** Every contract event of one transaction, with real RPC event ids. */
async function txEvents(hash: string): Promise<{ ledger: number; events: RawEvent[] }> {
  const got = await server.getTransaction(hash);
  if (got.status === rpc.Api.GetTransactionStatus.NOT_FOUND) throw new Error(`${hash} is not known to the RPC (wrong network, or older than its retention window)`);
  if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
    console.log(`FAILED on-chain: ${txUrl(hash)} (${got.resultXdr.result.type})`);
    return { ledger: got.ledger, events: [] };
  }
  const ids = [...new Set((got.events?.contractEventsXdr ?? []).flat().map((e: xdr.ContractEvent) => e.contractId).filter((c): c is NonNullable<typeof c> => !!c).map((c) => Address.fromScAddress(xdrNs.ScAddress.scAddressTypeContract(c)).toString()))];
  const events: RawEvent[] = [];
  for (let i = 0; i < ids.length; i += 5) {
    const res = await server.getEvents({ startLedger: got.ledger, endLedger: got.ledger + 1, filters: [{ type: 'contract', contractIds: ids.slice(i, i + 5) }], limit: 1000 });
    for (const e of res.events) if (e.txHash === hash) { const r = rawEvent(e); if (r) events.push(r); }
  }
  events.sort((a, b) => (a.id < b.id ? -1 : 1));
  return { ledger: got.ledger, events };
}

async function verify(args: string[]): Promise<void> {
  const hash = args[0];
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) usage();
  const { events } = await txEvents(hash.toLowerCase());
  const report = explainEvents(events);
  console.log(`tx       ${txUrl(hash)}`);
  if (!report.payments.length && !report.credits.length && !report.notes.length) {
    console.log('no Doorbell payment or credit in this transaction');
    return;
  }
  for (const l of formatReport(report, symbol)) console.log(l);
  // Plain W payments: was it credited yet, and how was it split?
  for (const p of report.payments) {
    if (report.credits.some((c) => c.eventId === p.eventId)) continue;
    const cursor = BigInt((await view(p.vaultId, 'cursor')) as bigint);
    if (cursor < p.eventId) {
      console.log(`pending  not credited yet (vault cursor ${unpackEventId(cursor)}); a keeper will pick it up`);
      continue;
    }
    const ledger = Number(p.eventId >> 64n);
    const { events: vev } = await vaultEvents(server, { vaultId: p.vaultId, startLedger: ledger, maxPages: 10 });
    const c = vev.find((e) => (e.name === 'credited' || e.name === 'dust_skipped' || e.name === 'unattributed' || e.name === 'quarantined') && BigInt(e.fields.eventId as bigint) === p.eventId);
    if (!c) {
      console.log(`credited the vault cursor is past this payment; its credit is outside the RPC window`);
      continue;
    }
    console.log(`keeper   ${c.name} in ${txUrl(c.txHash)}`);
    const later = await txEvents(c.txHash);
    const one = explainEvents(later.events.filter((e) => e.contractId === p.vaultId), [p.vaultId]);
    one.credits = one.credits.filter((x) => x.eventId === p.eventId);
    for (const l of formatReport({ payments: [], credits: one.credits, notes: [] }, symbol)) console.log(l);
  }
}

const [cmd, ...rest] = process.argv.slice(2);
(cmd === 'pay' ? pay(rest) : cmd === 'verify' ? verify(rest) : Promise.resolve(usage())).catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
