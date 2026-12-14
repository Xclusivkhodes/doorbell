// ML-DSA-65 (FIPS 204) recovery keys for the Doorbell guardian.
// The guardian verifies these on-chain with the CAP-87 host function
// (Protocol 30) using the same context string.
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { randomBytes } from '@noble/post-quantum/utils.js';

/** Must equal RECOVERY_CONTEXT in contracts/guardian/src/lib.rs. */
export const RECOVERY_CONTEXT = 'doorbell-guardian:v1';
const CONTEXT_BYTES = new TextEncoder().encode(RECOVERY_CONTEXT);

export const ML_DSA_65 = { publicKey: 1952, secretKey: 4032, signature: 3309, seed: 32 } as const;

export interface RecoveryKeys {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

/** A fresh 32-byte recovery seed. Keep it offline; it is the whole recovery key. */
export const newRecoverySeed = (): Uint8Array => randomBytes(ML_DSA_65.seed);

/** Derives the ML-DSA-65 key pair from a 32-byte seed. */
export function recoveryKeysFromSeed(seed: Uint8Array): RecoveryKeys {
  if (seed.length !== ML_DSA_65.seed) throw new Error(`recovery seed must be ${ML_DSA_65.seed} bytes`);
  return ml_dsa65.keygen(seed);
}

/** Signs a 32-byte Soroban auth payload with the guardian's context string. */
export function signRecovery(payload: Uint8Array, secretKey: Uint8Array): Uint8Array {
  return ml_dsa65.sign(payload, secretKey, { context: CONTEXT_BYTES });
}

export function verifyRecovery(sig: Uint8Array, payload: Uint8Array, publicKey: Uint8Array): boolean {
  return ml_dsa65.verify(sig, payload, publicKey, { context: CONTEXT_BYTES });
}

/** Returns a copy with one bit flipped (used to prove a forged signature fails). */
export function flipBit(bytes: Uint8Array, index = 100): Uint8Array {
  const copy = bytes.slice();
  copy[index] = (copy[index] ?? 0) ^ 0x01;
  return copy;
}

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export function fromHex(h: string): Uint8Array {
  if (!/^([0-9a-f]{2})*$/i.test(h)) throw new Error('invalid hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
