import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import {
  ML_DSA_65,
  RECOVERY_CONTEXT,
  flipBit,
  fromHex,
  newRecoverySeed,
  primarySigScVal,
  recoveryKeysFromSeed,
  recoverySigScVal,
  signRecovery,
  toHex,
  verifyRecovery,
} from '../src/index.ts';

test('recovery keys and signatures have FIPS 204 ML-DSA-65 sizes', () => {
  const keys = recoveryKeysFromSeed(newRecoverySeed());
  assert.equal(keys.publicKey.length, ML_DSA_65.publicKey);
  const sig = signRecovery(new Uint8Array(32).fill(1), keys.secretKey);
  assert.equal(sig.length, ML_DSA_65.signature);
});

test('signatures verify only with the doorbell-guardian:v1 context', () => {
  assert.equal(RECOVERY_CONTEXT, 'doorbell-guardian:v1');
  const keys = recoveryKeysFromSeed(newRecoverySeed());
  const payload = crypto.getRandomValues(new Uint8Array(32));
  const sig = signRecovery(payload, keys.secretKey);
  assert.ok(verifyRecovery(sig, payload, keys.publicKey));
  // empty context (noble's default) must not verify
  assert.equal(ml_dsa65.verify(sig, payload, keys.publicKey), false);
  assert.equal(verifyRecovery(flipBit(sig), payload, keys.publicKey), false);
});

test('the same seed always derives the same key', () => {
  const seed = newRecoverySeed();
  assert.equal(toHex(recoveryKeysFromSeed(seed).publicKey), toHex(recoveryKeysFromSeed(seed).publicKey));
  assert.throws(() => recoveryKeysFromSeed(new Uint8Array(31)));
});

test('hex round-trip', () => {
  const b = crypto.getRandomValues(new Uint8Array(40));
  assert.deepEqual(fromHex(toHex(b)), b);
  assert.throws(() => fromHex('zz'));
});

test('GuardianSig ScVal shapes match the contract enum encoding', () => {
  assert.equal(JSON.stringify(primarySigScVal().toXdrObject()), '{"type":16,"vec":[{"type":15,"sym":"Primary"}]}');
  const r = recoverySigScVal(new Uint8Array(ML_DSA_65.signature)).toXdrObject() as unknown as {
    vec: [unknown, { bytes: Uint8Array }];
  };
  assert.equal(JSON.stringify(r.vec[0]), '{"type":15,"sym":"Recovery"}');
  assert.equal(r.vec[1].bytes.length, ML_DSA_65.signature);
});
