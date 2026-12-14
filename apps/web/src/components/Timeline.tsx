import { ArrowDownLeft, ArrowUpRight, Lock, Shield, Split, TriangleAlert, Circle, Ban } from 'lucide-react';
import type { Item } from '../lib/activity.ts';
import { I, TxLink, Amt } from '../ui.tsx';
import { ago, utc } from '../lib/format.ts';
import { tokenById } from '../lib/net.ts';
import { fmtAmount } from '../lib/format.ts';

const ICON = { in: <ArrowDownLeft {...I} />, rule: <Split {...I} />, lock: <Lock {...I} />, sweep: <ArrowUpRight {...I} />, warn: <TriangleAlert {...I} />, danger: <Ban {...I} />, neutral: <Circle {...I} /> };

export function Timeline({ items, limit }: { items: Item[]; limit?: number }) {
  const shown = limit ? items.slice(0, limit) : items;
  return (
    <div className="timeline">
      {shown.map((it) => (
        <div className="tl-item" key={it.key}>
          <div className={'tl-icon ' + (it.kind === 'neutral' ? '' : it.kind)}>{it.title.startsWith('Recovery') || it.title.startsWith('Primary') ? <Shield {...I} /> : ICON[it.kind]}</div>
          <div style={{ minWidth: 0 }}>
            <div className="tl-title">{it.title}</div>
            <div className="tl-meta">
              {it.detail && <span>{it.detail}</span>}
              <span title={utc(it.closedAt)}>{ago(it.closedAt)}</span>
              <span>ledger {it.ledger.toLocaleString()}</span>
              <TxLink hash={it.txHash} />
            </div>
            {it.legs && it.legs.length > 0 && it.token && (
              <div className="tl-legs">
                {it.legs.map((l) => (
                  <div key={l.label}><span className="row" style={{ gap: 6 }}><span className="sw" style={{ background: l.color }} />{l.label}</span><span className="num">{fmtAmount(l.amount, tokenById(it.token!).decimals)}</span></div>
                ))}
              </div>
            )}
          </div>
          <div className={'tl-amt' + (it.sign === 1 ? ' pos' : '')}>{it.amount !== undefined && it.token ? <>{it.sign === -1 ? '−' : it.sign === 1 ? '+' : ''}<Amt v={it.amount} token={it.token} /></> : null}</div>
        </div>
      ))}
    </div>
  );
}
