// The event decoders against events captured from real testnet transactions
// (scripts/e2e/e2e1-live.ts writes fixtures/testnet-events.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  VAULT_EVENT_TOPICS,
  asCredited,
  asWithdrawn,
  decodeGuardianEvent,
  decodeTransfer,
  decodeVaultEvent,
  rawEventFromJson,
  rawEventToJson,
  type RawEventJson,
} from '../src/index.ts';

const fx = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/testnet-events.json', import.meta.url)), 'utf8')) as {
  vault: string;
  guardian: string;
  tokens: { XLM: string; USDC: string };
  vaultEvents: RawEventJson[];
  wTransfers: RawEventJson[];
  guardianEvents: RawEventJson[];
};
const vaultEvents = fx.vaultEvents.map(rawEventFromJson).map((e) => {
  const d = decodeVaultEvent(e);
  assert.ok(d, `undecodable vault event ${e.id}`);
  return d;
});

test('fixtures are real captured events and round-trip through JSON', () => {
  assert.ok(fx.vaultEvents.length >= 20 && fx.wTransfers.length >= 10);
  for (const j of [...fx.vaultEvents, ...fx.wTransfers]) {
    assert.match(j.txHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(rawEventToJson(rawEventFromJson(j)), j);
  }
});

test('every vault event decodes to a known name from this vault', () => {
  for (const d of vaultEvents) {
    assert.ok(d.name in VAULT_EVENT_TOPICS);
    assert.equal(d.contractId, fx.vault);
  }
  const names = new Set(vaultEvents.map((d) => d.name));
  for (const n of ['sub_registered', 'credited', 'moved', 'withdrawn', 'unattributed', 'payout_to_claim', 'claimed', 'house_assigned', 'policy_set']) {
    assert.ok(names.has(n as never), `missing ${n}`);
  }
});

test('credited: typed fields, and each deposit is fully accounted for', () => {
  const credited = vaultEvents.map(asCredited).filter((c) => !!c);
  assert.ok(credited.length >= 10);
  for (const c of credited) {
    assert.equal(typeof c.subId, 'bigint');
    assert.ok([fx.tokens.XLM, fx.tokens.USDC].includes(c.token));
    assert.equal(c.toSubs + c.paidOut + c.toClaims + c.locked + c.kept, c.amount);
  }
});

test('keeper credits match the SAC transfer events to W addresses one to one', () => {
  const transfers = new Map(
    fx.wTransfers.map(rawEventFromJson).map((e) => {
      const t = decodeTransfer(e);
      assert.ok(t && t.muxedId !== undefined && t.to === fx.vault);
      return [t.eventId, t] as const;
    }),
  );
  const fromKeeper = [
    ...vaultEvents.map(asCredited).filter((c) => !!c && c.eventId !== 0n),
    ...vaultEvents.filter((d) => d.name === 'unattributed').map((d) => d.fields as { eventId: bigint; subId: bigint; amount: bigint; token: string }),
  ];
  // zero-amount / dust transfers are skipped on-chain (dust_skipped), never credited
  const skipped = vaultEvents.filter((d) => d.name === 'dust_skipped').map((d) => d.fields as { eventId: bigint; amount: bigint; token: string });
  assert.equal(fromKeeper.length + skipped.length, transfers.size);
  for (const k of skipped) {
    const t = transfers.get(k.eventId);
    assert.ok(t);
    assert.equal(t.amount, k.amount);
    assert.equal(t.token, k.token);
  }
  for (const c of fromKeeper) {
    const t = transfers.get(c!.eventId);
    assert.ok(t, `credit for unknown event ${c!.eventId}`);
    assert.equal(t.muxedId, c!.subId);
    assert.equal(t.amount, c!.amount);
    assert.equal(t.token, c!.token);
  }
});

test('W address payments carry the sub id the W address encodes', () => {
  const subs = vaultEvents.filter((d) => d.name === 'sub_registered').map((d) => d.fields.subId as bigint);
  for (const j of fx.wTransfers) {
    const t = decodeTransfer(rawEventFromJson(j))!;
    assert.ok(subs.includes(t.muxedId!) || t.muxedId === 999n);
  }
});

test('withdrawn and claim events', () => {
  const w = vaultEvents.map(asWithdrawn).filter((x) => !!x);
  assert.ok(w.length >= 3);
  for (const x of w) {
    assert.ok(x.amount > 0n);
    assert.equal(x.toMuxedId, null);
  }
  const claim = vaultEvents.find((d) => d.name === 'payout_to_claim')!;
  assert.equal(claim.fields.token, fx.tokens.USDC);
});

test('guardian events decode', () => {
  assert.ok(fx.guardianEvents.length > 0);
  for (const j of fx.guardianEvents) {
    const d = decodeGuardianEvent(rawEventFromJson(j));
    assert.ok(d);
    assert.equal(d.contractId, fx.guardian);
  }
});
