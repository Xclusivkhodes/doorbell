import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Address } from '@stellar/stellar-sdk';
import { batchScVal, bpsOf, packEventId, parseW, ruleScVal, unpackEventId, wAddress } from '../src/index.ts';

// Captured from the live G3 run on testnet (docs/evidence/day2-g3.json): the
// vault credited payments sent to this W address to sub-account 2.
const G3_VAULT = 'CAYN4MDWT76U7RSW5XIZ5L7E5XJA7SEB5CALTOMQBXCVQSJBB7E5Q5II';
const G3_W_SUB2 = 'WAYN4MDWT76U7RSW5XIZ5L7E5XJA7SEB5CALTOMQBXCVQSJBB7E5QAAAAAAAAAAAALYVM';

test('W address encodes vault + sub id (SEP-23 muxed contract)', () => {
  assert.equal(wAddress(G3_VAULT, 2n), G3_W_SUB2);
  assert.deepEqual(parseW(G3_W_SUB2), { vaultId: G3_VAULT, subId: 2n });
  assert.equal(Address.fromString(G3_W_SUB2).toString(), G3_W_SUB2);
  const max = 0xffff_ffff_ffff_ffffn;
  assert.equal(parseW(wAddress(G3_VAULT, max)).subId, max);
  assert.throws(() => wAddress(G3_VAULT, -1n));
  assert.throws(() => parseW(G3_VAULT));
});

test('RPC event ids pack into strictly increasing u128s', () => {
  const ids = ['0026831846109089792-0000000000', '0026831846109089792-0000000001', '0026831846109093888-0000000000'];
  const packed = ids.map(packEventId);
  for (let i = 1; i < packed.length; i++) assert.ok(packed[i]! > packed[i - 1]!);
  assert.deepEqual(packed.map(unpackEventId), ids);
  assert.throws(() => packEventId('nope'));
});

test('bpsOf floors like the contract', () => {
  assert.equal(bpsOf(1_001n, 2_000), 200n);
  assert.equal(bpsOf(651n, 5_000), 325n);
  assert.equal(bpsOf(9n, 10_000), 9n);
});

test('contract-type encoders produce the enum/struct shapes', () => {
  const r = JSON.parse(JSON.stringify(ruleScVal({ kind: 'split', bps: 2_000, dest: { sub: 1n } }).toXdrObject(), (_k, v) => (typeof v === 'bigint' ? String(v) : v)));
  assert.equal(r.vec[0].sym, 'Split');
  assert.deepEqual(r.vec[1].map.map((e: { key: { sym: string } }) => e.key.sym), ['bps', 'dest', 'token']);
  assert.equal(r.vec[1].map[2].val.type, 1 /* scvVoid = None */);
  const b = JSON.parse(JSON.stringify(batchScVal([{ eventId: 5n, token: G3_VAULT, subId: 2n, amount: 10n }]).toXdrObject(), (_k, v) => (typeof v === 'bigint' ? String(v) : v)));
  assert.deepEqual(b.vec[0].map.map((e: { key: { sym: string } }) => e.key.sym), ['amount', 'event_id', 'sub_id', 'token']);
});
