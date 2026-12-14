// npm run setup     -> idempotent: funds keys, uploads wasm, deploys the guardian once.
// npm run redeploy  -> same, but with fresh contract addresses (e.g. after a testnet reset).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { contractUrl, guardianConstructorArgs, txUrl } from '@doorbell/sdk';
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

  for (const [label, kp] of [['deployer', keys.deployer], ['primary', keys.primary]] as const) {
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

  saveDeployment({
    network: 'testnet',
    generation: keys.generation,
    deployer: keys.deployer.publicKey(),
    primary: keys.primary.publicKey(),
    guardian: {
      contractId,
      wasmHash,
      deployTx: deploy?.hash ?? (prev?.guardian.contractId === contractId ? prev.guardian.deployTx : undefined),
      recoveryDelaySecs: RECOVERY_DELAY_SECS,
    },
    updatedAt: new Date().toISOString(),
  });
  console.log('setup complete -> .doorbell/deployment.json');
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
