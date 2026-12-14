import { unpackEventId } from '@doorbell/sdk';
import { tokenById } from './net.ts';
import { fmtAmount, trunc } from './format.ts';
import type { Activity } from './vault.ts';

export type ItemKind = 'in' | 'rule' | 'lock' | 'sweep' | 'warn' | 'danger' | 'neutral';
export interface Item {
  key: string;
  kind: ItemKind;
  title: string;
  detail?: string;
  subIds: bigint[];
  token?: string;
  amount?: bigint;
  sign?: 1 | -1;
  legs?: { label: string; amount: bigint; color?: string }[];
  txHash: string;
  ledger: number;
  closedAt: number;
  order: string;
}

const big = (v: unknown) => BigInt((v as bigint) ?? 0n);

/** Turns real vault, guardian and token events into one newest-first timeline. */
export function buildItems(act: Activity, cursor: bigint, subLabel: (id: bigint) => string): Item[] {
  const items: Item[] = [];
  const houseTx = new Set(act.vault.filter((e) => e.ev.name === 'house_assigned').map((e) => e.ev.txHash));
  for (const { ev, closedAt } of act.vault) {
    const f = ev.fields;
    const base = { key: ev.id, txHash: ev.txHash, ledger: ev.ledger, closedAt, order: ev.id };
    const sym = (t: unknown) => tokenById(String(t)).symbol;
    switch (ev.name) {
      case 'credited': {
        const atomic = big(f.eventId) === 0n;
        const legs = [
          { label: 'To other sub-accounts', amount: big(f.toSubs), color: 'var(--rule-savings)' },
          { label: 'Paid out to beneficiaries / sweeps', amount: big(f.paidOut), color: 'var(--rule-split-a)' },
          { label: 'Held as claims (recipient could not receive)', amount: big(f.toClaims), color: 'var(--warning-600)' },
          { label: 'Time-locked', amount: big(f.locked), color: 'var(--rule-lock)' },
          { label: 'Kept as free balance', amount: big(f.kept), color: 'var(--rule-remain)' },
        ].filter((l) => l.amount !== 0n);
        items.push({ ...base, kind: 'in', title: houseTx.has(ev.txHash) ? 'House funds assigned' : atomic ? 'Payment received through /pay' : 'Payment credited by the keeper', detail: subLabel(big(f.subId)) + (atomic ? '' : ' · event ' + unpackEventId(big(f.eventId))), subIds: [big(f.subId)], token: String(f.token), amount: big(f.amount), sign: 1, legs });
        break;
      }
      case 'moved':
        items.push({ ...base, kind: 'rule', title: 'Split to ' + subLabel(big(f.toSub)), detail: 'from ' + subLabel(big(f.fromSub)) + ' by its rules', subIds: [big(f.toSub), big(f.fromSub)], token: String(f.token), amount: big(f.amount) });
        break;
      case 'withdrawn':
        items.push({ ...base, kind: 'sweep', title: 'Withdrawal', detail: 'to ' + trunc(String(f.to)) + (f.toMuxedId !== null && f.toMuxedId !== undefined ? ' (id ' + String(f.toMuxedId) + ')' : ''), subIds: [big(f.subId)], token: String(f.token), amount: big(f.amount), sign: -1 });
        break;
      case 'payout_to_claim':
        items.push({ ...base, kind: 'warn', title: 'Payout held as a claim', detail: trunc(String(f.to)) + ' could not receive ' + sym(f.token) + '; they can claim it', subIds: [], token: String(f.token), amount: big(f.amount) });
        break;
      case 'claimed':
        items.push({ ...base, kind: 'sweep', title: 'Claim collected', detail: 'by ' + trunc(String(f.to)), subIds: [], token: String(f.token), amount: big(f.amount), sign: -1 });
        break;
      case 'sub_registered':
        items.push({ ...base, kind: 'neutral', title: 'Sub-account opened: ' + String(f.label), detail: 'owner ' + trunc(String(f.owner)), subIds: [big(f.subId)] });
        break;
      case 'rules_set':
        items.push({ ...base, kind: 'rule', title: 'Rules set (' + String(f.count) + ')', detail: subLabel(big(f.subId)), subIds: [big(f.subId)] });
        break;
      case 'policy_set':
        items.push({ ...base, kind: 'lock', title: 'Spending policy ' + (f.tightened ? 'tightened' : 'changed by the admin'), detail: subLabel(big(f.subId)), subIds: [big(f.subId)] });
        break;
      case 'frozen':
        items.push({ ...base, kind: 'danger', title: f.frozen ? 'Sub-account frozen' : 'Sub-account unfrozen', detail: subLabel(big(f.subId)), subIds: [big(f.subId)] });
        break;
      case 'token_allowed':
        items.push({ ...base, kind: 'neutral', title: sym(f.token) + ' allow-listed', detail: 'minimum ' + fmtAmount(big(f.minCredit)) + ' ' + sym(f.token), subIds: [] });
        break;
      case 'house_assigned':
        break; // shown through its credited event
      case 'unattributed':
        items.push({ ...base, kind: 'warn', title: 'Payment to an unknown sub-account id', detail: 'id ' + String(f.subId) + ' · held by the house account', subIds: [], token: String(f.token), amount: big(f.amount) });
        break;
      case 'dust_skipped':
        items.push({ ...base, kind: 'neutral', title: 'Dust payment skipped', detail: 'below the token minimum', subIds: [], token: String(f.token), amount: big(f.amount) });
        break;
      case 'quarantined':
        items.push({ ...base, kind: 'danger', title: 'Payment quarantined by the keeper', detail: (Number(f.reason) === 100 ? 'clawed back by the issuer before it was credited' : 'credit() rejected it (reason #' + Number(f.reason) + ')') + ' · waiting for the admin', subIds: [big(f.subId)], token: String(f.token), amount: big(f.amount) });
        break;
      case 'quarantine_released':
        items.push({ ...base, kind: 'in', title: 'Quarantined payment released by the admin', detail: 'rules ran on the released amount', subIds: [big(f.subId)], token: String(f.token), amount: big(f.amount), sign: 1 });
        break;
      case 'quarantine_dropped':
        items.push({ ...base, kind: 'neutral', title: 'Quarantined payment dropped by the admin', subIds: [] });
        break;
      case 'slack_claimed':
        items.push({ ...base, kind: 'sweep', title: 'Slack claimed by the admin', detail: 'to ' + trunc(String(f.to)), subIds: [], token: String(f.token), amount: big(f.amount), sign: -1 });
        break;
    }
  }
  const quarantined = new Set(act.vault.filter((e) => e.ev.name === 'quarantined').map((e) => String(e.ev.fields.eventId)));
  for (const { ev, closedAt } of act.transfers) {
    if (ev.muxedId === undefined) continue; // plain transfers: the /pay deposit's own leg
    const waiting = ev.eventId > cursor;
    const q = quarantined.has(String(ev.eventId));
    items.push({ key: ev.id, kind: waiting ? 'warn' : q ? 'danger' : 'in', title: waiting ? 'Transfer to W-address, waiting for the keeper' : q ? 'Transfer to W-address (quarantined, not credited)' : 'Transfer to W-address (credited)', detail: subLabel(ev.muxedId) + ' · from ' + trunc(ev.from), subIds: [ev.muxedId], token: ev.token, amount: ev.amount, sign: 1, txHash: ev.txHash, ledger: ev.ledger, closedAt, order: ev.id });
  }
  for (const { ev, closedAt } of act.guardian) {
    const f = ev.fields;
    const t: Record<string, string> = { primary_changed: 'Primary key changed', recovery_key_changed: 'Recovery key changed', recovery_started: 'Recovery started', recovery_cancelled: 'Recovery cancelled', recovery_finished: 'Recovery finished' };
    items.push({ key: ev.id, kind: ev.name === 'recovery_started' ? 'warn' : 'lock', title: t[ev.name] ?? ev.name, detail: f.newPrimary ? 'new primary ' + trunc(String(f.newPrimary)) : undefined, subIds: [], txHash: ev.txHash, ledger: ev.ledger, closedAt, order: ev.id });
  }
  return items.sort((a, b) => (a.order < b.order ? 1 : a.order > b.order ? -1 : 0));
}
