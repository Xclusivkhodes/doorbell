// Admin operations on the setup vault's quarantined payments (signed by the
// guardian's delegated primary from .doorbell/keys.json). Idempotent reads,
// explicit writes:
//
//   npm run ops:quarantine                       list open entries (+ credit room per token)
//   npm run ops:quarantine -- release <id> <amt> credit <amt> base units of entry <id> (solvency-checked)
//   npm run ops:quarantine -- drop <id>          forget entry <id>
//
// <id> is the packed event id (as printed by list). Prints tx links and
// appends what it did to docs/evidence/day11-cleanup.json.
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { txUrl, unpackEventId, vaultEvents } from '@doorbell/sdk';
import { chainFor, loadOrCreateKeys, recordEvidence, requireDeployment } from '../lib/state.ts';
import { asAdmin, vaultCall, vaultView } from '../lib/vault-admin.ts';

async function main(): Promise<void> {
  const keys = loadOrCreateKeys();
  const dep = requireDeployment();
  if (!dep.vault) throw new Error('run npm run setup first');
  const chain = chainFor(keys);
  const vaultId = dep.vault.contractId;
  const [cmd = 'list', idArg, amtArg] = process.argv.slice(2);

  if (cmd === 'list') {
    const health = await chain.server.getHealth();
    const start = Math.max(dep.vault.deployLedger ?? 0, health.oldestLedger);
    const { events } = await vaultEvents(chain.server, { vaultId, startLedger: start });
    const ids = [...new Set(events.filter((e) => e.name === 'quarantined').map((e) => BigInt(e.fields.eventId as bigint)))];
    const open = [];
    for (const id of ids) {
      const q = (await vaultView(chain, vaultId, 'quarantined', [nativeToScVal(id, { type: 'u128' })])) as
        | { token: string; sub_id: bigint; amount: bigint; reason: number }
        | undefined;
      if (!q) continue;
      const t = Address.fromString(String(q.token)).toScVal();
      const room = BigInt((await vaultView(chain, vaultId, 'slack', [t])) as bigint);
      open.push({ id: String(id), event: unpackEventId(id), token: String(q.token), sub: String(q.sub_id), amount: String(q.amount), reason: q.reason, creditRoom: String(room) });
    }
    console.log(JSON.stringify({ vaultId, open }, null, 2));
    return;
  }
  if (!idArg) throw new Error('usage: release <id> <amount> | drop <id>');
  const id = BigInt(idArg);
  const before = await vaultView(chain, vaultId, 'quarantined', [nativeToScVal(id, { type: 'u128' })]);
  if (!before) {
    console.log(`entry ${idArg} is not quarantined (already resolved?) - nothing to do`);
    return;
  }
  let args: xdr.ScVal[];
  if (cmd === 'release') {
    if (!amtArg) throw new Error('release needs an amount in base units');
    args = [nativeToScVal(id, { type: 'u128' }), nativeToScVal(BigInt(amtArg), { type: 'i128' })];
  } else if (cmd === 'drop') {
    args = [nativeToScVal(id, { type: 'u128' })];
  } else throw new Error(`unknown command ${cmd}`);
  const fn = cmd === 'release' ? 'release_quarantined' : 'drop_quarantined';
  const res = await asAdmin(chain, keys, dep.guardian.contractId, vaultCall(vaultId, fn, args));
  console.log(`${fn} ${unpackEventId(id)} ${amtArg ?? ''}: ${res.status} ${txUrl(res.hash)}`);
  recordEvidence('day11-cleanup.json', `${cmd}-${idArg}`, { at: new Date().toISOString(), vaultId, fn, eventId: unpackEventId(id), amount: amtArg, status: res.status, hash: res.hash, entryBefore: JSON.parse(JSON.stringify(before, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))) });
  if (res.status !== 'SUCCESS') process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
