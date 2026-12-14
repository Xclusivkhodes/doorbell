// npm run setup     -> idempotent: funds keys, uploads wasm, deploys the guardian once.
// npm run redeploy  -> same, but with fresh contract addresses (e.g. after a testnet reset).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { contractUrl, guardianConstructorArgs, txUrl, usdcSac, xlmSac } from '@doorbell/sdk';
import { ensureToken, ensureVault } from './lib/vault-admin.ts';
import {
  ROOT,
  bumpGeneration,
  chainFor,
  checkNode,
  loadDeployment,
  loadOrCreateKeys,
  saveDeployment,
} from './lib/state.ts';

const RECOVERY_DELAY_SECS = Number(process.env.DOORBELL_RECOVERY_DELAY_SECS ?? 120);
/** Dust floors (7-decimal units): 0.1 XLM, 0.01 USDC. */
const TOKENS: Record<string, { id: string; minCredit: bigint }> = {
  XLM: { id: xlmSac(), minCredit: 1_000_000n },
  USDC: { id: usdcSac(), minCredit: 100_000n },
};

function artifact(name: string): Uint8Array {
  const wasm = readFileSync(join(ROOT, 'artifacts', name));
  const sums = readFileSync(join(ROOT, 'artifacts', 'SHA256SUMS'), 'utf8');
  const expected = sums.split('\n').find((l) => l.trim().endsWith(name))?.split(/\s+/)[0];
  const actual = createHash('sha256').update(wasm).digest('hex');
  if (expected !== actual) throw new Error(`artifacts/${name} does not match SHA256SUMS; run npm run build:contracts`);
  return wasm;
}

async function main(): Promise<void> {
  checkNode();
  if (process.argv.includes('--redeploy')) console.log(`redeploy: generation -> ${bumpGeneration()}`);
  const keys = loadOrCreateKeys();
  const chain = chainFor(keys);

  for (const [label, kp] of [['deployer', keys.deployer], ['primary', keys.primary], ['keeper', keys.keeper]] as const) {
    const funded = await chain.ensureFunded(kp.publicKey());
    console.log(`${label} ${kp.publicKey()} ${funded ? `funded by Friendbot (${txUrl(funded)})` : 'already exists'}`);
  }

  const { wasmHash, upload } = await chain.ensureWasm(artifact('doorbell_guardian.wasm'));
  console.log(`guardian wasm ${wasmHash} ${upload ? `uploaded (${txUrl(upload.hash)})` : 'already on network'}`);

  // Deterministic salt => re-running setup finds the same contract instead of deploying again.
  const salt = createHash('sha256')
    .update(`doorbell-guardian|${keys.primary.publicKey()}|${wasmHash}|gen${keys.generation}`)
    .digest();
  const prev = loadDeployment();
  const { contractId, deploy } = await chain.ensureContract(
    wasmHash,
    salt,
    guardianConstructorArgs(keys.primary.publicKey(), keys.recovery.publicKey, BigInt(RECOVERY_DELAY_SECS)),
  );
  console.log(`guardian ${contractId} ${deploy ? `deployed (${txUrl(deploy.hash)})` : 'already deployed'}`);
  console.log(`  ${contractUrl(contractId)}`);

  // Vault: admin = guardian, keeper = keeper key. Deterministic salt -> idempotent.
  const vaultWasm = await chain.ensureWasm(artifact('doorbell_vault.wasm'));
  console.log(`vault wasm ${vaultWasm.wasmHash} ${vaultWasm.upload ? `uploaded (${txUrl(vaultWasm.upload.hash)})` : 'already on network'}`);
  const vault = await ensureVault(chain, vaultWasm.wasmHash, contractId, keys.keeper.publicKey(), `gen${keys.generation}`);
  console.log(`vault ${vault.contractId} ${vault.deploy ? `deployed (${txUrl(vault.deploy.hash)})` : 'already deployed'}`);
  console.log(`  ${contractUrl(vault.contractId)}`);
  for (const [name, t] of Object.entries(TOKENS)) {
    const tx = await ensureToken(chain, keys, contractId, vault.contractId, t.id, t.minCredit);
    console.log(`  token ${name} ${t.id} ${tx ? `allow-listed via guardian (${tx.status} ${txUrl(tx.hash)})` : 'already allow-listed'}`);
    if (tx && tx.status !== 'SUCCESS') throw new Error(`allow_token ${name} failed`);
  }
  const prevVault = prev?.vault?.contractId === vault.contractId ? prev.vault : undefined;

  saveDeployment({
    network: 'testnet',
    generation: keys.generation,
    deployer: keys.deployer.publicKey(),
    primary: keys.primary.publicKey(),
    keeper: keys.keeper.publicKey(),
    guardian: {
      contractId,
      wasmHash,
      deployTx: deploy?.hash ?? (prev?.guardian.contractId === contractId ? prev.guardian.deployTx : undefined),
      recoveryDelaySecs: RECOVERY_DELAY_SECS,
    },
    vault: {
      contractId: vault.contractId,
      wasmHash: vaultWasm.wasmHash,
      deployTx: vault.deploy?.hash ?? prevVault?.deployTx,
      deployLedger: vault.deploy?.ledger ?? prevVault?.deployLedger,
      tokens: Object.fromEntries(Object.entries(TOKENS).map(([k, v]) => [k, v.id])),
    },
    updatedAt: new Date().toISOString(),
  });
  console.log('setup complete -> .doorbell/deployment.json');
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
