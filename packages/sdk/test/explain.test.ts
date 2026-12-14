// doorbell verify's report, checked on events captured from real testnet
// transactions (fixtures/testnet-events.json, E2E #1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { explainEvents, fmtUnits, parseUnits, formatReport, parseW, rawEventFromJson, type RawEventJson } from '../src/index.ts';

const fx = JSON.parse(readFileSync(new URL('./fixtures/testnet-events.json', import.meta.url), 'utf8')) as {
  vault: string;
  guardian: string;
  vaultEvents: RawEventJson[];
  wTransfers: RawEventJson[];
};
const all = [...fx.wTransfers, ...fx.vaultEvents].map(rawEventFromJson);
const byTx = (h: string) => all.filter((e) => e.txHash === h);

test('fmtUnits', () => {
  assert.equal(fmtUnits(25_000_000n), '2.5');
  assert.equal(fmtUnits(1n), '0.0000001');
  assert.equal(fmtUnits(0n), '0');
  assert.equal(fmtUnits(-30_000_000n), '-3');
  assert.equal(fmtUnits(123_456_789_000n), '12345.6789');
});

test('parseUnits', () => {
  assert.equal(parseUnits('2.5'), 25_000_000n);
  assert.equal(parseUnits('0.0000001'), 1n);
  assert.equal(parseUnits('10'), 100_000_000n);
  for (const bad of ['-1', '1.12345678', 'abc', '', '1e3', '.5']) assert.throws(() => parseUnits(bad));
  for (const v of [0n, 1n, 25_000_000n, 123_456_789_000n]) assert.equal(parseUnits(fmtUnits(v)), v);
});

test('every W payment in the capture decodes to its sub-account and W-address', () => {
  const r = explainEvents(fx.wTransfers.map(rawEventFromJson), [fx.vault]);
  assert.ok(r.payments.length > 0);
  for (const p of r.payments) {
    assert.deepEqual(parseW(p.w), { vaultId: fx.vault, subId: p.subId });
    assert.ok(p.amount >= 0n);
  }
});

test('each keeper credit tx: every deposit is balanced and matches a W payment one to one', () => {
  const r = explainEvents(fx.vaultEvents.map(rawEventFromJson), [fx.vault]);
  const keeper = r.credits.filter((c) => c.via === 'keeper');
  assert.ok(keeper.length > 0);
  assert.ok(r.credits.every((c) => c.balanced));
  const pays = new Map(explainEvents(fx.wTransfers.map(rawEventFromJson), [fx.vault]).payments.map((p) => [p.eventId, p]));
  for (const c of keeper) {
    const p = pays.get(c.eventId);
    assert.ok(p, 'credit without a payment ' + c.eventId);
    assert.equal(p.amount, c.amount);
    assert.equal(p.subId, c.subId);
    assert.equal(p.token, c.token);
  }
});

test('report lines for one real credit transaction', () => {
  const tx = fx.vaultEvents.map(rawEventFromJson).find((e) => explainEvents([e], [fx.vault]).credits.some((c) => c.via === 'keeper' && c.paidOut + c.toSubs > 0n))!.txHash;
  const r = explainEvents(byTx(tx), [fx.vault]);
  const lines = formatReport(r, () => 'XLM').join('\n');
  assert.match(lines, /credited .* to sub-account \d+ \(keeper credit of event /);
  assert.match(lines, /to other sub-accounts/);
  assert.match(lines, /balanced: the parts add up/);
});

test('events of other contracts are ignored when vault ids are given', () => {
  const r = explainEvents(all, [fx.guardian]); // the guardian emits no vault events and receives no W payments
  assert.equal(r.payments.length + r.credits.length + r.notes.length, 0);
});
