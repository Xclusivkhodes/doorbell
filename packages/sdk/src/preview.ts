// Rule preview: a line-for-line mirror of contracts/vault/src/rules.rs apply_deposit.
// Order: splits + beneficiaries (bps of the full amount) -> release matured
// tranches -> time locks (each takes bps of what is still unallocated) -> remainder to free -> sweeps
// (free above threshold leaves). Floor division throughout, like bps_of.
// Checked against contracts/vault/golden/preview-vectors.json, which the real
// engine produces (cargo test golden_preview_vectors).
import type { Dest, Rule } from './vault.ts';

export const BPS_DENOM = 10_000n;
export const MAX_TRANCHES = 16;

export interface Tranche { releaseAt: bigint; amount: bigint }
export interface SubBalance { free: bigint; locked: Tranche[] }

export type PreviewLeg =
  | { kind: 'split'; rule: number; dest: Dest; amount: bigint }
  | { kind: 'share'; rule: number; to: string; amount: bigint }
  | { kind: 'release'; amount: bigint }
  | { kind: 'lock'; rule: number; releaseAt: bigint; amount: bigint; merged: boolean }
  | { kind: 'lockSkipped'; rule: number; releaseAt: bigint }
  | { kind: 'keep'; amount: bigint }
  | { kind: 'sweep'; rule: number; to: string; amount: bigint };

export interface Preview {
  /** Mirrors the engine's Applied: external payouts are assumed to succeed
   *  (on-chain, a failed payout becomes a claim for the recipient). */
  applied: { toSubs: bigint; paidOut: bigint; locked: bigint; kept: bigint };
  /** The sub's stored balance for this token after the deposit. */
  balance: SubBalance;
  legs: PreviewLeg[];
}

const bpsOf = (amount: bigint, bps: number) => (amount * BigInt(bps)) / BPS_DENOM;
const matches = (r: Rule, token: string) => r.token === undefined || r.token === null || r.token === token;

export function previewDeposit(rules: Rule[], token: string, amount: bigint, balance: SubBalance, now: bigint): Preview {
  const legs: PreviewLeg[] = [];
  const applied = { toSubs: 0n, paidOut: 0n, locked: 0n, kept: 0n };
  let remaining = amount;
  const route = (leg: PreviewLeg & { amount: bigint }, dest: Dest) => {
    if (leg.amount === 0n) return;
    legs.push(leg);
    if ('sub' in dest) applied.toSubs += leg.amount;
    else applied.paidOut += leg.amount;
  };
  // 1. splits and beneficiaries, each a share of the full amount
  rules.forEach((r, i) => {
    if (!matches(r, token)) return;
    if (r.kind === 'split') {
      const a = bpsOf(amount, r.bps);
      remaining -= a;
      route({ kind: 'split', rule: i, dest: r.dest, amount: a }, r.dest);
    } else if (r.kind === 'beneficiaries') {
      for (const s of r.shares) {
        const a = bpsOf(amount, s.bps);
        remaining -= a;
        route({ kind: 'share', rule: i, to: s.to, amount: a }, { external: s.to });
      }
    }
  });
  // 2. release matured tranches, 3. time locks on what remains
  let free = balance.free;
  const locked: Tranche[] = [];
  let released = 0n;
  for (const t of balance.locked) {
    if (t.releaseAt <= now) { free += t.amount; released += t.amount; }
    else locked.push({ ...t });
  }
  if (released > 0n) legs.push({ kind: 'release', amount: released });
  rules.forEach((r, i) => {
    if (r.kind !== 'timeLock' || !matches(r, token) || remaining === 0n) return;
    // each lock takes its share of what is still unallocated (locks compound)
    const a = bpsOf(remaining, r.bps);
    if (a === 0n) return;
    if (r.releaseAt <= now) return; // already matured: stays free
    const existing = locked.find((t) => t.releaseAt === r.releaseAt);
    if (existing) existing.amount += a;
    else if (locked.length >= MAX_TRANCHES) { legs.push({ kind: 'lockSkipped', rule: i, releaseAt: r.releaseAt }); return; }
    else locked.push({ releaseAt: r.releaseAt, amount: a });
    remaining -= a;
    applied.locked += a;
    legs.push({ kind: 'lock', rule: i, releaseAt: r.releaseAt, amount: a, merged: !!existing });
  });
  // 4. remainder to free
  free += remaining;
  applied.kept = remaining;
  if (remaining > 0n) legs.push({ kind: 'keep', amount: remaining });
  // 5. sweeps: free above the threshold leaves
  rules.forEach((r, i) => {
    if (r.kind !== 'sweepOver' || !matches(r, token)) return;
    if (free > r.threshold) {
      const excess = free - r.threshold;
      free = r.threshold;
      legs.push({ kind: 'sweep', rule: i, to: r.dest, amount: excess });
      applied.kept -= excess; // like the engine: kept can go negative when older free balance leaves
      applied.paidOut += excess;
    }
  });
  return { applied, balance: { free, locked }, legs };
}
