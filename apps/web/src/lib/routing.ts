// Plain-English routing model shared by the money-flow schematic, the split bars
// and the payment-link table. Percentages and amounts come from the SDK's
// previewDeposit (the contract engine's mirror), never from hardcoded values.
import { previewDeposit, type Preview, type Rule, type SubBalance } from '@doorbell/sdk';
import { trunc } from './format.ts';

export type Channel = 'tax' | 'payout' | 'lock' | 'operating' | 'sweep' | 'claim';

/** Channel colours on light surfaces. */
export const CHANNEL_COLOR: Record<Channel, string> = {
  tax: 'var(--db-route-tax)', payout: 'var(--db-route-payout)', lock: 'var(--db-route-lock)',
  operating: 'var(--db-route-operating)', sweep: 'var(--db-route-sweep)', claim: 'var(--db-status-warn)',
};
/** Channel colours on the obsidian flow board (operating uses the signal green). */
export const CHANNEL_DARK: Record<Channel, string> = { ...CHANNEL_COLOR, operating: '#00D17A' };

export interface Segment {
  channel: Channel;
  label: string;
  short: string;
  note: string;
  amount: bigint;
  /** Share of the incoming payment, in percent (can exceed 100 when old balance is swept). */
  pct: number;
}

const ZERO: SubBalance = { free: 0n, locked: [] };

/** A round reference payment in the token's units: 1,000 (or 100 if 1,000 is below the minimum). */
export const referenceAmount = (decimals = 7) => 1000n * 10n ** BigInt(decimals);

export const appliesTo = (r: Rule, token: string) => r.token === undefined || r.token === null || r.token === token;

export function previewFor(rules: Rule[], token: string, amount: bigint, balance: SubBalance | undefined, now: bigint): Preview {
  return previewDeposit(rules, token, amount, balance ?? ZERO, now);
}

const lockNote = (releaseAt: bigint, now: bigint) => {
  const secs = Number(releaseAt - now);
  if (secs <= 0) return 'Unlocks on the next payment';
  const d = Math.round(secs / 86400);
  if (d >= 1) return d + '-day time lock';
  const h = Math.max(1, Math.round(secs / 3600));
  return h + '-hour time lock';
};

/**
 * Where one payment of `amount` goes, as display segments.
 * Splits to another payment link are "reserve" channels (tax colour), external
 * splits and beneficiaries are payouts, time locks are locks, the remainder is
 * the operating balance. Sweeps are returned separately (they run afterwards).
 */
export function segmentsOf(preview: Preview, rules: Rule[], amount: bigint, now: bigint, subLabel: (id: bigint) => string): { segments: Segment[]; sweeps: Segment[]; released: bigint } {
  const pct = (a: bigint) => (amount > 0n ? Number((a * 10000n) / amount) / 100 : 0);
  const segments: Segment[] = [];
  const sweeps: Segment[] = [];
  let released = 0n;
  for (const l of preview.legs) {
    switch (l.kind) {
      case 'split': {
        const toSub = 'sub' in l.dest;
        const name = toSub ? subLabel((l.dest as { sub: bigint }).sub) : trunc((l.dest as { external: string }).external, 4, 4);
        const rule = rules[l.rule];
        const rulePct = rule && (rule.kind === 'split') ? rule.bps / 100 : pct(l.amount);
        segments.push({ channel: toSub ? 'tax' : 'payout', label: name, short: fmtPct(rulePct) + ' ' + name, note: toSub ? 'Auto-split to this payment link' : 'Sent to ' + name, amount: l.amount, pct: pct(l.amount) });
        break;
      }
      case 'share':
        segments.push({ channel: 'payout', label: 'Payout ' + trunc(l.to, 4, 4), short: fmtPct(pct(l.amount)) + ' Payout', note: 'Sent to beneficiary ' + trunc(l.to, 4, 4), amount: l.amount, pct: pct(l.amount) });
        break;
      case 'lock':
        segments.push({ channel: 'lock', label: 'Time-Locked Savings', short: fmtPct(pct(l.amount)) + ' Lock', note: lockNote(l.releaseAt, now), amount: l.amount, pct: pct(l.amount) });
        break;
      case 'keep':
        segments.push({ channel: 'operating', label: 'Operating Balance', short: fmtPct(pct(l.amount)) + ' Operating', note: 'Available immediately', amount: l.amount, pct: pct(l.amount) });
        break;
      case 'release':
        released += l.amount;
        break;
      case 'sweep':
        sweeps.push({ channel: 'sweep', label: 'Treasury Sweep', short: 'Sweep', note: 'Excess sent to ' + trunc(l.to, 4, 4), amount: l.amount, pct: pct(l.amount) });
        break;
      case 'lockSkipped':
        break;
    }
  }
  if (!segments.some((s) => s.channel === 'operating') && segments.length === 0 && amount > 0n) {
    segments.push({ channel: 'operating', label: 'Operating Balance', short: '100% Operating', note: 'Available immediately', amount, pct: 100 });
  }
  return { segments, sweeps, released };
}

export const fmtPct = (p: number) => (Number.isInteger(p) ? String(p) : p.toFixed(p * 10 === Math.round(p * 10) ? 1 : 2)) + '%';

/** Rule-based split shares (independent of balances), for the proportional bar on the links table. */
export function ruleShares(rules: Rule[], token: string, subLabel: (id: bigint) => string, now: bigint): { segs: { channel: Channel; pct: number; label: string }[]; sweeps: Rule[] } {
  const amount = 1_000_000_000_000n; // large so floor division does not distort shares
  const pv = previewDeposit(rules, token, amount, ZERO, now);
  const { segments, sweeps } = segmentsOf(pv, rules, amount, now, subLabel);
  const segs = segments.map((s) => ({ channel: s.channel, pct: s.pct, label: s.short }));
  void sweeps;
  return { segs, sweeps: rules.filter((r) => r.kind === 'sweepOver' && appliesTo(r, token)) };
}
