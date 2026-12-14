// Gives the hosted keeper (GitHub Actions, .github/workflows/keeper.yml) its
// own testnet keeper key. Idempotent:
//   1. creates the key once and keeps it in .doorbell/throwaway-keys.json
//      (gitignored) under "ci-keeper";
//   2. funds it with Friendbot if the account doesn't exist;
//   3. adds it to the setup vault's keeper list (guardian-signed set_keepers),
//      keeping the existing keepers.
// The secret never leaves .doorbell/ except through:
//   npm run -s ops:ci-keeper -- --print-secret | gh secret set DOORBELL_KEEPER_SECRET
import { Address, Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { txUrl } from '@doorbell/sdk';
import { chainFor, loadOrCreateKeys, loadThrowawayKey, requireDeployment, saveThrowawayKey } from '../lib/state.ts';
import { asAdmin, vaultCall, vaultView } from '../lib/vault-admin.ts';

async function main(): Promise<void> {
  let kp = loadThrowawayKey('ci-keeper');
  if (!kp) {
    kp = Keypair.random();
    saveThrowawayKey('ci-keeper', kp);
  }
  if (process.argv.includes('--print-secret')) {
    process.stdout.write(kp.secret());
    return;
  }
  const keys = loadOrCreateKeys();
  const dep = requireDeployment();
  if (!dep.vault) throw new Error('run npm run setup first');
  const chain = chainFor(keys);
  const funded = await chain.ensureFunded(kp.publicKey());
  console.log(`ci keeper ${kp.publicKey()} ${funded ? 'funded by Friendbot ' + txUrl(funded) : 'already funded'}`);
  const cfg = (await vaultView(chain, dep.vault.contractId, 'config')) as { keepers: string[] };
  const keepers = cfg.keepers.map(String);
  if (keepers.includes(kp.publicKey())) {
    console.log('already a keeper of', dep.vault.contractId, keepers);
    return;
  }
  const next = [...keepers, kp.publicKey()];
  const res = await asAdmin(chain, keys, dep.guardian.contractId, vaultCall(dep.vault.contractId, 'set_keepers', [xdr.ScVal.scvVec(next.map((k) => Address.fromString(k).toScVal()))]));
  console.log(`set_keepers ${res.status} ${txUrl(res.hash)}`, next);
  if (res.status !== 'SUCCESS') process.exit(1);
}

void nativeToScVal;
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
