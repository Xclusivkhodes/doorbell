// Writes ML-DSA-65 test vectors for the guardian's Rust unit tests
// (contracts/guardian/src/vectors/). A fresh random seed is used and then
// discarded: only the public key, the payload and the signatures are kept,
// so the vectors cannot authorize anything on any network.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from '@noble/post-quantum/utils.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { RECOVERY_CONTEXT, newRecoverySeed, recoveryKeysFromSeed, signRecovery } from '@doorbell/sdk';
import { ROOT } from './lib/state.ts';

const dir = join(ROOT, 'contracts', 'guardian', 'src', 'vectors');
mkdirSync(dir, { recursive: true });
const keys = recoveryKeysFromSeed(newRecoverySeed());
const payload = randomBytes(32);
const enc = new TextEncoder();
const files: Record<string, Uint8Array> = {
  'pk.bin': keys.publicKey,
  'payload.bin': payload,
  'sig.bin': signRecovery(payload, keys.secretKey),
  'sig_wrong_ctx.bin': ml_dsa65.sign(payload, keys.secretKey, { context: enc.encode('doorbell-guardian:v0') }),
  'sig_no_ctx.bin': ml_dsa65.sign(payload, keys.secretKey),
};
for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
console.log(`wrote ${Object.keys(files).length} vectors to ${dir} (context "${RECOVERY_CONTEXT}")`);
