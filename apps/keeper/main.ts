// doorbell keeper daemon: polls getEvents for W-address payments into the
// vault and credits them in batches of 10 (the measured G3 limit is 13).
// Stateless: every tick starts from the vault's on-chain cursor, so it can be
// stopped, restarted or run twice without crediting anything twice.
//
//   npm run keeper            # poll every 5 s until Ctrl-C
//   npm run keeper -- --once  # one pass, then exit
//
// Config (env overrides .doorbell/): DOORBELL_KEEPER_SECRET, DOORBELL_VAULT_ID,
// DOORBELL_FLOOR_LEDGER, DOORBELL_RPC_URL, DOORBELL_KEEPER_INTERVAL_MS.
import { Keypair } from '@stellar/stellar-sdk';
import { Chain, Keeper, txUrl, unpackEventId } from '@doorbell/sdk';
import { loadDeployment, loadOrCreateKeys } from '../../scripts/lib/state.ts';

const ts = () => new Date().toISOString();

async function main(): Promise<void> {
  const dep = loadDeployment();
  const secret = process.env.DOORBELL_KEEPER_SECRET;
  const keeperKp = secret ? Keypair.fromSecret(secret) : loadOrCreateKeys().keeper;
  const vaultId = process.env.DOORBELL_VAULT_ID ?? dep?.vault?.contractId;
  if (!vaultId) throw new Error('no vault: run npm run setup or set DOORBELL_VAULT_ID');
  const sameVault = dep?.vault?.contractId === vaultId;
  const floorLedger = Number(process.env.DOORBELL_FLOOR_LEDGER ?? (sameVault ? dep?.vault?.deployLedger : undefined) ?? 0);
  const chain = new Chain(keeperKp, { rpcUrl: process.env.DOORBELL_RPC_URL });
  const keeper = new Keeper({
    chain,
    vaultId,
    floorLedger,
    log: (msg, data) => console.log(`${ts()} ${msg}${data ? ' ' + JSON.stringify(data) : ''}`),
  });
  console.log(`${ts()} keeper ${keeperKp.publicKey()} vault ${vaultId} batch ${keeper.batchSize} floor ledger ${floorLedger}`);
  const report = (r: Awaited<ReturnType<Keeper['tick']>>) => {
    if (r.found === 0) return;
    for (const t of r.txs) console.log(`${ts()}   ${t.status} ${txUrl(t.hash)}`);
    console.log(`${ts()} cursor ${unpackEventId(r.cursorBefore)} -> ${unpackEventId(r.cursorAfter)} (${r.credited.length}/${r.found} credited${r.raced ? ', raced' : ''})`);
  };
  if (process.argv.includes('--once')) {
    report(await keeper.tick());
    return;
  }
  const ac = new AbortController();
  process.on('SIGINT', () => ac.abort());
  process.on('SIGTERM', () => ac.abort());
  await keeper.run({ intervalMs: Number(process.env.DOORBELL_KEEPER_INTERVAL_MS ?? 5_000), signal: ac.signal, onTick: report });
  console.log(`${ts()} keeper stopped`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
