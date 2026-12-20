import type { Item } from '../lib/activity.ts';
import { TxLink } from '../ui.tsx';
import { ago, fmtDisplayAmount, utc } from '../lib/format.ts';
import { tokenById } from '../lib/net.ts';

const LEG_COLORS: Record<string, string> = {
  'var(--rule-savings)': 'var(--db-route-tax)',
  'var(--rule-split-a)': 'var(--db-route-payout)',
  'var(--warning-600)': 'var(--db-status-warn)',
  'var(--rule-lock)': 'var(--db-route-lock)',
  'var(--rule-remain)': 'var(--db-route-operating)',
};
const LEG_LABELS: Record<string, string> = {
  'To other sub-accounts': 'Split to other payment links',
  'Paid out to beneficiaries / sweeps': 'Paid out or swept to treasury',
  'Held as claims (recipient could not receive)': 'Held for recipient to claim',
  'Time-locked': 'Time-Locked Savings',
  'Kept as free balance': 'Operating Balance',
};

/** Plain-English titles for activity rows (translation table + supporting events). */
export function plainTitle(it: Item): string {
  const t = it.title;
  if (t === 'Payment received through /pay') return 'Client payment received via /pay';
  if (t === 'Payment credited by the keeper') return 'Client payment received (direct transfer, auto-routed)';
  if (t === 'House funds assigned') return 'Vault funds assigned';
  if (t.startsWith('Sub-account opened')) return t.replace('Sub-account opened', 'Payment link created');
  if (t.startsWith('Transfer to W-address, waiting')) return 'Direct transfer received, waiting for the auto-router';
  if (t.startsWith('Transfer to W-address (quarantined')) return 'Direct transfer held aside (not credited)';
  if (t.startsWith('Transfer to W-address')) return 'Direct transfer received by the payment link';
  if (t === 'Withdrawal') return 'Withdrawal';
  if (t.startsWith('Rules set')) return 'Routing rules updated';
  if (t === 'Slack claimed by the admin') return 'Unallocated vault funds claimed by the admin';
  if (t === 'Quarantined payment dropped by the admin') return 'Held-aside payment dropped by the admin';
  if (t === 'Quarantined payment released by the admin') return 'Held-aside payment released by the admin';
  if (t === 'Payment quarantined by the keeper') return 'Payment held aside by the auto-router';
  return t.replace(/Sub-account/g, 'Payment link').replace(/sub-account/g, 'payment link');
}

export function Timeline({ items, limit, legs = true }: { items: Item[]; limit?: number; legs?: boolean }) {
  const shown = limit ? items.slice(0, limit) : items;
  return (
    <div className="route-list">
      {shown.map((it) => {
        const sym = it.token ? tokenById(it.token).symbol : '';
        const dec = it.token ? tokenById(it.token).decimals : 7;
        return (
          <div className="route-card" key={it.key}>
            <div className="route-card-head">
              <div>
                <span className="t">{plainTitle(it)}</span>
                <span className="w" title={utc(it.closedAt)}>{ago(it.closedAt)}</span>
              </div>
              {it.amount !== undefined && it.token && (
                <span className={'amt' + (it.sign === 1 ? ' pos' : '')}>{it.sign === -1 ? '−' : it.sign === 1 ? '+' : ''}{fmtDisplayAmount(it.amount, dec)} {sym}</span>
              )}
            </div>
            {it.detail && <div className="route-meta" style={{ marginTop: 3 }}><span>{it.detail.replace(/ · event .*$/, '').replace(/sub-account/g, 'payment link').replace('credit() rejected it', 'the vault could not credit it')}</span></div>}
            {legs && it.legs && it.legs.length > 0 && it.token && (
              <div className="route-legs">
                {it.legs.map((l) => (
                  <div key={l.label}>
                    <span className="row" style={{ gap: 6 }}><span className="swatch" style={{ width: 6, height: 6, background: LEG_COLORS[l.color ?? ''] ?? l.color }} />{LEG_LABELS[l.label] ?? l.label}</span>
                    <span className="mono" style={{ fontWeight: 600 }}>{fmtDisplayAmount(l.amount, dec)}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="route-meta"><TxLink hash={it.txHash} label="Stellar Expert proof" /></div>
          </div>
        );
      })}
    </div>
  );
}
