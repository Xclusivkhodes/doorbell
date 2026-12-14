// Live keeper-robustness drill on testnet (D10). A real regulated-style asset
// (fresh throwaway issuer with AUTH_REVOCABLE + AUTH_CLAWBACK_ENABLED, like
// USDC) is allow-listed on the setup vault. Then, for real:
//   P1 100 DBQ -> W, the issuer claws back 60 of it before the keeper runs;
//   P2 50 and P3 30 -> W; the 25% beneficiary's trustline is frozen.
// One keeper pass must quarantine P1 (attributed from the SAC clawback event,
// reason 100), still credit P2 and P3, and turn the frozen beneficiary's share into a claim. The admin
// then releases what is really left of P1 (40), and 41 is refused.
// Circle's testnet USDC can't be clawed back by us, so the drill issues its own
// asset; the vault code path is the same for any Stellar Asset Contract.
// Writes docs/evidence/day9-keeper.json -> "quarantine".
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
  xdr,
} from '@stellar/stellar-sdk';
import { Chain, Keeper, REASON_CLAWED_BACK, contractErrorCode, txUrl, unpackEventId, wAddress, type Rule, type TxResult } from '@doorbell/sdk';
import { chainFor, loadOrCreateKeys, recordEvidence, requireDeployment, saveThrowawayKey } from '../lib/state.ts';
import { XLM, must, newFundedKey, payW, registerSub, waitForDeposits } from '../lib/bench.ts';
import { asAdmin, ensureToken, vaultCall, vaultView } from '../lib/vault-admin.ts';

const DBQ = 10_000_000n; // 7 decimals
const addr = (a: string) => Address.fromString(a).toScVal();
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });
const u128 = (n: bigint) => nativeToScVal(n, { type: 'u128' });
let failures = 0;
const checks: Record<string, unknown> = {};
function check(name: string, ok: boolean, detail: unknown = {}): void {
  checks[name] = { ok, detail };
  if (!ok) failures++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}`);
}
const j = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)));

async function classic(c: Chain, ops: xdr.Operation[], signers: Keypair[] = []): Promise<TxResult> {
  const acct = await c.server.getAccount(c.source.publicKey());
  const b = new TransactionBuilder(acct, { fee: '100000', networkPassphrase: c.passphrase });
  ops.forEach((o) => b.addOperation(o));
  const tx = b.setTimeout(60).build();
  tx.sign(c.source, ...signers);
  return must(await c.send(tx), 'classic tx');
}

async function main(): Promise<void> {
  const keys = loadOrCreateKeys();
  const dep = requireDeployment();
  if (!dep.vault) throw new Error('run npm run setup first');
  const chain = chainFor(keys);
  const vaultId = dep.vault.contractId;
  const tx: Record<string, string> = {};

  const issuer = await newFundedKey(chain);
  const payer = await newFundedKey(chain);
  const frozen = await newFundedKey(chain);
  const ic = new Chain(issuer);
  const pc = new Chain(payer);
  const asset = new Asset('DBQ', issuer.publicKey());
  saveThrowawayKey(`drill-DBQ-issuer-¤{issuer.publicKey().slice(0, 6)}`, issuer);
  const sac = asset.contractId(chain.passphrase);
  console.log(`issuer ${issuer.publicKey()} asset DBQ sac ${sac}`);

  tx.issuerFlags = (await classic(ic, [Operation.setOptions({ setFlags: (AuthRevocableFlag | AuthClawbackEnabledFlag) as 10 })])).hash;
  tx.trustlines = (
    await classic(ic, [
      Operation.changeTrust({ asset, source: payer.publicKey() }),
      Operation.changeTrust({ asset, source: frozen.publicKey() }),
      Operation.payment({ destination: payer.publicKey(), asset, amount: '1000' }),
    ], [payer, frozen])
  ).hash;
  tx.sacDeploy = must(await ic.submitOp(Operation.createStellarAssetContract({ asset })), 'deploy SAC').hash;
  tx.allowToken = (await ensureToken(chain, keys, dep.guardian.contractId, vaultId, sac, DBQ / 10n))?.hash ?? 'already';

  const rules: Rule[] = [{ kind: 'beneficiaries', token: sac, shares: [{ to: frozen.publicKey(), bps: 2_500 }] }];
  const { subId, tx: reg } = await registerSub(chain, keys, dep, vaultId, keys.primary.publicKey(), 'Clawback drill (DBQ)', rules);
  tx.registerSub = reg.hash;
  const w = wAddress(vaultId, subId);
  tx.freezeBeneficiary = (await classic(ic, [Operation.setTrustLineFlags({ trustor: frozen.publicKey(), asset, flags: { authorized: false } })])).hash;

  const start = (await chain.server.getLatestLedger()).sequence;
  tx.p1 = (await payW(pc, sac, w, 100n * DBQ)).hash;
  tx.clawback = must(await ic.submitOp(vaultCall(sac, 'clawback', [addr(vaultId), i128(60n * DBQ)])), 'clawback from vault').hash;
  tx.p2 = (await payW(pc, sac, w, 50n * DBQ)).hash;
  tx.p3 = (await payW(pc, sac, w, 30n * DBQ)).hash;
  const deps = (await waitForDeposits(chain, vaultId, sac, start, 3)).filter((d) => d.token === sac);
  const [d1, d2, d3] = deps;
  if (!d1 || !d2 || !d3) throw new Error('payments not visible');

  const keeper = new Keeper({ chain: new Chain(keys.keeper), vaultId, floorLedger: dep.vault.deployLedger ?? 0, log: (m, d) => console.log('  keeper:', m, d ? JSON.stringify(d) : '') });
  const r = await keeper.tick();
  for (const t of r.txs) console.log(`  ${t.status} ${txUrl(t.hash)}`);
  const q = r.quarantined.find((x) => x.deposit.eventId === d1.eventId);
  check('P1 (clawed back) quarantined, reason 100 (attributed from the SAC clawback event)', !!q && q.reason === REASON_CLAWED_BACK && r.quarantined.length === 1, q && { hash: q.hash });
  check('P2 and P3 credited in the same keeper pass', [d2, d3].every((d) => r.credited.some((c) => c.eventId === d.eventId)));
  const cursor = BigInt((await vaultView(chain, vaultId, 'cursor')) as bigint);
  check('cursor moved past all three', cursor >= d3.eventId, { cursor: unpackEventId(cursor) });
  const entry = (await vaultView(chain, vaultId, 'quarantined', [u128(d1.eventId)])) as { amount: bigint; reason: number } | null;
  check('quarantine entry on-chain', !!entry && BigInt(entry.amount) === 100n * DBQ && Number(entry.reason) === REASON_CLAWED_BACK, entry);
  const claim1 = BigInt((await vaultView(chain, vaultId, 'claimable', [addr(frozen.publicKey()), addr(sac)])) as bigint);
  check('frozen beneficiary share became a claim (25% of 80 = 20)', claim1 === 20n * DBQ, { claim: claim1 });

  let refused: number | undefined;
  try {
    await asAdmin(chain, keys, dep.guardian.contractId, vaultCall(vaultId, 'release_quarantined', [u128(d1.eventId), i128(41n * DBQ)]));
  } catch (err) {
    refused = contractErrorCode(err);
  }
  check('releasing 41 (more than is left) is refused: #6 Insolvent', refused === 6, { code: refused });
  const rel = must(await asAdmin(chain, keys, dep.guardian.contractId, vaultCall(vaultId, 'release_quarantined', [u128(d1.eventId), i128(40n * DBQ)])), 'release 40');
  tx.release = rel.hash;
  const bal = (await vaultView(chain, vaultId, 'balance', [nativeToScVal(subId, { type: 'u64' }), addr(sac)])) as { free: bigint };
  const liab = BigInt((await vaultView(chain, vaultId, 'liabilities', [addr(sac)])) as bigint);
  const slack = BigInt((await vaultView(chain, vaultId, 'slack', [addr(sac)])) as bigint);
  const claim2 = BigInt((await vaultView(chain, vaultId, 'claimable', [addr(frozen.publicKey()), addr(sac)])) as bigint);
  check('after release: free 90, claims 30, liabilities 120 = vault balance (slack 0)', BigInt(bal.free) === 90n * DBQ && claim2 === 30n * DBQ && liab === 120n * DBQ && slack === 0n, { free: bal.free, claim2, liab, slack });

  recordEvidence('day9-keeper.json', 'quarantine', j({
    ranAt: new Date().toISOString(),
    vaultId,
    subId,
    w,
    asset: { code: 'DBQ', issuer: issuer.publicKey(), sac, flags: 'AUTH_REVOCABLE|AUTH_CLAWBACK_ENABLED' },
    frozenBeneficiary: frozen.publicKey(),
    payments: { p1: { eventId: unpackEventId(d1.eventId), amount: '100 DBQ' }, p2: { eventId: unpackEventId(d2.eventId), amount: '50 DBQ' }, p3: { eventId: unpackEventId(d3.eventId), amount: '30 DBQ' } },
    keeperTxs: r.txs.map((t) => ({ hash: t.hash, status: t.status })),
    quarantineTx: q?.hash,
    tx,
    checks,
  }));
  console.log(failures ? `${failures} check(s) FAILED` : 'all checks passed');
  void XLM;
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
