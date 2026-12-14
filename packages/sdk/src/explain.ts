// Turns the contract events of one transaction into a human report: which
// W-address payments it contains, and for every `credited` event how the
// deposit was split (to other sub-accounts, paid out, to claims, locked, kept).
// Used by `doorbell verify <tx>`; pure, so it is tested on captured testnet events.
import { decodeVaultEvent, type CreditedFields, type RawEvent } from './events.ts';
import { decodeTransfer, unpackEventId, wAddress } from './vault.ts';

export interface PaymentLine {
  token: string;
  from: string;
  vaultId: string;
  subId: bigint;
  w: string;
  amount: bigint;
  eventId: bigint;
  txHash: string;
}

export interface CreditLine extends CreditedFields {
  vaultId: string;
  /** 'keeper' for credit() of a W transfer, 'direct' for an atomic deposit or a house assignment (event id 0). */
  via: 'keeper' | 'direct';
  txHash: string;
  /** to_subs + paid_out + to_claims + locked + kept == amount */
  balanced: boolean;
}

export interface TxReport {
  payments: PaymentLine[];
  credits: CreditLine[];
  /** Other vault events, already in words (dust skipped, quarantined, …). */
  notes: string[];
}

/** Vault events whose contract is `vaultIds` (all vaults when omitted) and W payments among `events`. */
export function explainEvents(events: RawEvent[], vaultIds?: string[]): TxReport {
  const isVault = (c: string) => !vaultIds || vaultIds.includes(c);
  const report: TxReport = { payments: [], credits: [], notes: [] };
  for (const e of events) {
    const t = decodeTransfer(e);
    if (t && t.muxedId !== undefined && t.to.startsWith('C') && isVault(t.to)) {
      report.payments.push({ token: t.token, from: t.from, vaultId: t.to, subId: t.muxedId, w: wAddress(t.to, t.muxedId), amount: t.amount, eventId: t.eventId, txHash: t.txHash });
      continue;
    }
    if (!isVault(e.contractId)) continue;
    const v = decodeVaultEvent(e);
    if (!v) continue;
    const f = v.fields as Record<string, unknown>;
    const id = (x: unknown) => (typeof x === 'bigint' && x > 0n ? unpackEventId(x) : '—');
    switch (v.name) {
      case 'credited': {
        const c = f as unknown as CreditedFields;
        const sum = c.toSubs + c.paidOut + c.toClaims + c.locked + c.kept;
        report.credits.push({ ...c, vaultId: e.contractId, via: c.eventId > 0n ? 'keeper' : 'direct', txHash: e.txHash, balanced: sum === c.amount });
        break;
      }
      case 'dust_skipped':
        report.notes.push(`dust skipped (below min_credit): event ${id(f.eventId)}, amount ${fmtUnits(f.amount as bigint)}`);
        break;
      case 'unattributed':
        report.notes.push(`unknown sub id ${f.subId} → house account: event ${id(f.eventId)}, amount ${fmtUnits(f.amount as bigint)}`);
        break;
      case 'quarantined':
        report.notes.push(`quarantined: event ${id(f.eventId)}, sub ${f.subId}, amount ${fmtUnits(f.amount as bigint)}, reason #${f.reason}`);
        break;
      case 'payout_to_claim':
        report.notes.push(`payout to ${f.to} failed → claim of ${fmtUnits(f.amount as bigint)}`);
        break;
      default:
        break;
    }
  }
  return report;
}

/** Fixed-point amount with `decimals` (7 for every SAC), trailing zeros trimmed. */
export function fmtUnits(v: bigint, decimals = 7): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const s = a.toString().padStart(decimals + 1, '0');
  const frac = s.slice(-decimals).replace(/0+$/, '');
  return (neg ? '-' : '') + s.slice(0, -decimals) + (frac ? '.' + frac : '');
}

/** Lines for a terminal. `symbol` maps a token contract id to a ticker. */
export function formatReport(r: TxReport, symbol: (token: string) => string = (t) => t.slice(0, 4) + '…' + t.slice(-4)): string[] {
  const out: string[] = [];
  for (const p of r.payments) {
    out.push(`payment  ${fmtUnits(p.amount)} ${symbol(p.token)} from ${p.from} to ${p.w}`);
    out.push(`         = sub-account ${p.subId} of vault ${p.vaultId}, event ${unpackEventId(p.eventId)}`);
  }
  for (const c of r.credits) {
    const s = symbol(c.token);
    out.push(`credited ${fmtUnits(c.amount)} ${s} to sub-account ${c.subId} (${c.via === 'keeper' ? 'keeper credit of event ' + unpackEventId(c.eventId) : 'atomic deposit / house assignment'})`);
    const parts: [string, bigint][] = [['to other sub-accounts', c.toSubs], ['paid out', c.paidOut], ['to claims', c.toClaims], ['locked', c.locked], ['kept (free)', c.kept]];
    for (const [k, v] of parts) out.push(`         ${k.padEnd(22)} ${fmtUnits(v).padStart(16)} ${s}${c.amount > 0n ? '  ' + ((Number((v * 10_000n) / c.amount) / 100).toFixed(2) + '%').padStart(7) : ''}`);
    out.push(`         ${c.balanced ? 'balanced: the parts add up to the deposit' : 'NOT BALANCED: the parts do not add up'}`);
  }
  for (const n of r.notes) out.push('note     ' + n);
  return out;
}

/** "12.5" -> 125000000n (7 decimals). Rejects more decimals than the token has, signs and junk. */
export function parseUnits(s: string, decimals = 7): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s.trim());
  if (!m) throw new Error(`not an amount: ${s}`);
  const frac = m[2] ?? '';
  if (frac.length > decimals) throw new Error(`at most ${decimals} decimals: ${s}`);
  return BigInt(m[1]!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}
