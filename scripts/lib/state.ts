// Local, gitignored state for this checkout: throwaway TESTNET keys and the
// current deployment. Nothing here is committed (see .gitignore).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { writeEvidence } from './evidence.ts';
import { Keypair } from '@stellar/stellar-sdk';
import { Chain, fromHex, newRecoverySeed, recoveryKeysFromSeed, toHex, type RecoveryKeys } from '@doorbell/sdk';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STATE_DIR = process.env.DOORBELL_STATE_DIR ?? join(ROOT, '.doorbell');
const KEYS = join(STATE_DIR, 'keys.json');
const DEPLOYMENT = join(STATE_DIR, 'deployment.json');

interface KeysFile {
  network: 'testnet';
  /** Pays fees and deploys contracts. */
  deployer: string;
  /** The guardian's primary signer (delegated, CAP-71). */
  primary: string;
  /** Keeper key: may only call vault.credit (added on day 2; created on demand). */
  keeper?: string;
  /** 32-byte ML-DSA-65 seed for the guardian recovery key. */
  recoverySeedHex: string;
  /** Bumped by `npm run redeploy` to get fresh contract addresses. */
  generation: number;
}

export interface Keys {
  deployer: Keypair;
  primary: Keypair;
  keeper: Keypair;
  recovery: RecoveryKeys;
  generation: number;
}

export interface Deployment {
  network: 'testnet';
  generation: number;
  deployer: string;
  primary: string;
  keeper?: string;
  guardian: { contractId: string; wasmHash: string; deployTx?: string; recoveryDelaySecs: number };
  vault?: { contractId: string; wasmHash: string; deployTx?: string; deployLedger?: number; tokens: Record<string, string> };
  updatedAt: string;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
}

/** Loads the local keys, creating throwaway testnet keys on first run. */
export function loadOrCreateKeys(): Keys {
  if (!existsSync(KEYS)) {
    const fresh: KeysFile = {
      network: 'testnet',
      deployer: Keypair.random().secret(),
      primary: Keypair.random().secret(),
      recoverySeedHex: toHex(newRecoverySeed()),
      generation: 1,
    };
    writeJson(KEYS, fresh);
  }
  const k = JSON.parse(readFileSync(KEYS, 'utf8')) as KeysFile;
  if (!k.keeper) {
    k.keeper = Keypair.random().secret();
    writeJson(KEYS, k);
  }
  return {
    deployer: Keypair.fromSecret(k.deployer),
    primary: Keypair.fromSecret(k.primary),
    keeper: Keypair.fromSecret(k.keeper),
    recovery: recoveryKeysFromSeed(fromHex(k.recoverySeedHex)),
    generation: k.generation,
  };
}

export function bumpGeneration(): number {
  loadOrCreateKeys();
  const k = JSON.parse(readFileSync(KEYS, 'utf8')) as KeysFile;
  k.generation += 1;
  writeJson(KEYS, k);
  return k.generation;
}

export function loadDeployment(): Deployment | undefined {
  return existsSync(DEPLOYMENT) ? (JSON.parse(readFileSync(DEPLOYMENT, 'utf8')) as Deployment) : undefined;
}

export function saveDeployment(d: Deployment): void {
  writeJson(DEPLOYMENT, d);
}

export function requireDeployment(): Deployment {
  const d = loadDeployment();
  if (!d) throw new Error('No deployment found. Run `npm run setup` first.');
  return d;
}

export const chainFor = (keys: Keys): Chain => new Chain(keys.deployer, { rpcUrl: process.env.DOORBELL_RPC_URL });

/**
 * Records a run (real tx hashes only): an immutable timestamped file in
 * docs/evidence/runs/ plus an index line, and the latest-per-key view in
 * docs/evidence/<file>.json. Re-runs never erase earlier records.
 */
export function recordEvidence(file: string, key: string, value: unknown): void {
  let commit: string | undefined;
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    commit = undefined;
  }
  const entry = writeEvidence(process.env.DOORBELL_EVIDENCE_DIR ?? join(ROOT, 'docs', 'evidence'), file, key, value, { commit });
  console.log(`evidence: ${entry.run} (+ runs/index.json, latest in ${file})`);
}

/**
 * Keeps a throwaway testnet key that a script created on the fly (e.g. the
 * issuer of a clawback-test asset) in the gitignored state dir, so the admin
 * can still act on that asset later (top up a shortfall, mint, unfreeze).
 */
export function saveThrowawayKey(name: string, kp: Keypair): void {
  const path = join(STATE_DIR, 'throwaway-keys.json');
  const existing = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) : {};
  existing[name] = { publicKey: kp.publicKey(), secret: kp.secret(), savedAt: new Date().toISOString() };
  writeJson(path, existing);
}

/** A throwaway key saved by saveThrowawayKey, if any. */
export function loadThrowawayKey(name: string): Keypair | undefined {
  const path = join(STATE_DIR, 'throwaway-keys.json');
  if (!existsSync(path)) return undefined;
  const e = (JSON.parse(readFileSync(path, 'utf8')) as Record<string, { secret?: string }>)[name];
  return e?.secret ? Keypair.fromSecret(e.secret) : undefined;
}

export function checkNode(): void {
  const [maj = 0, min = 0] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 12)) {
    throw new Error(`Node >= 22.12 is required (found ${process.versions.node}).`);
  }
}
