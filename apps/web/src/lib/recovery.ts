import { hash } from '@stellar/stellar-sdk';
import { newRecoverySeed, recoveryKeysFromSeed, toHex, fromHex, type RecoveryKeys } from '@doorbell/sdk';

/** Backup file for the guardian's ML-DSA-65 recovery seed. Testnet only. */
export interface SeedFile {
  type: 'doorbell-recovery-seed';
  version: 1;
  network: 'testnet';
  scheme: 'ML-DSA-65 (FIPS 204), context doorbell-guardian:v1';
  guardian?: string;
  seed: string;
  publicKeySha256: string;
  createdAt: string;
}
export const fingerprint = (pk: Uint8Array) => toHex(hash(Buffer.from(pk)));

export function makeSeed(): { seed: Uint8Array; keys: RecoveryKeys; file: SeedFile } {
  const seed = newRecoverySeed();
  const keys = recoveryKeysFromSeed(seed);
  return { seed, keys, file: seedFile(seed, keys.publicKey) };
}
export const seedFile = (seed: Uint8Array, pk: Uint8Array, guardian?: string): SeedFile => ({
  type: 'doorbell-recovery-seed', version: 1, network: 'testnet', scheme: 'ML-DSA-65 (FIPS 204), context doorbell-guardian:v1',
  guardian, seed: toHex(seed), publicKeySha256: fingerprint(pk), createdAt: new Date().toISOString(),
});

export function downloadSeed(f: SeedFile) {
  const blob = new Blob([JSON.stringify(f, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'doorbell-recovery-' + (f.guardian ? f.guardian.slice(0, 8) : f.publicKeySha256.slice(0, 8)) + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function loadSeedFile(file: File): Promise<{ file: SeedFile; keys: RecoveryKeys }> {
  const f = JSON.parse(await file.text()) as SeedFile;
  if (f.type !== 'doorbell-recovery-seed' || !/^[0-9a-f]{64}$/.test(f.seed)) throw new Error('Not a Doorbell recovery seed file');
  const keys = recoveryKeysFromSeed(fromHex(f.seed));
  if (fingerprint(keys.publicKey) !== f.publicKeySha256) throw new Error('Seed file is corrupted: its key does not match its fingerprint');
  return { file: f, keys };
}
