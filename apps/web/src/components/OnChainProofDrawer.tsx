import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import { useApp, useAsync, useOrgData } from '../state.tsx';
import { keeperHealth, tokenBalance } from '../lib/vault.ts';
import { expertContract, expertTx, tokenById } from '../lib/net.ts';
import { fmtExactAmount, trunc } from '../lib/format.ts';

export interface ProofExtra { k: string; v: ReactNode }

const Ext = () => <ExternalLink size={12} strokeWidth={1.75} />;

/**
 * Expandable "On-chain proof" drawer for judges: contract IDs, ledger, auto-router
 * cursor, exact 7-decimal balances and the liabilities() solvency check, keeper fee
 * reserves and Stellar Expert links. All read live from testnet.
 */
export function OnChainProofDrawer({ defaultOpen = false, token, subId, extra = [] }: { defaultOpen?: boolean; token?: string; subId?: bigint; extra?: ProofExtra[] }) {
  const [open, setOpen] = useState(defaultOpen);
  const { snap, act } = useOrgData();
  const { org } = useApp();
  const xlmId = snap?.config.tokens.find((t) => tokenById(t).symbol === 'XLM') ?? snap?.config.tokens[0];
  const keepers = useAsync(async () => (snap && open && xlmId ? Promise.all(snap.config.keepers.map(async (k) => ({ k, xlm: await tokenBalance(xlmId!, k) }))) : []), [snap?.readAt, open, xlmId]);
  if (!snap) return null;
  const tokens = token ? [token] : snap.config.tokens;
  const kh = act ? keeperHealth(snap.config, act) : undefined;
  const vaultUrl = expertContract(snap.vaultId);
  const lastTx = act ? [...act.vault].sort((a, b) => (a.ev.id < b.ev.id ? 1 : -1)).find((e) => subId === undefined || BigInt((e.ev.fields.subId as bigint) ?? -1n) === subId) : undefined;
  const xlm = snap.config.tokens.find((t) => tokenById(t).symbol === 'XLM');

  return (
    <section className="proof-drawer">
      <div className="proof-bar">
        <button className="proof-bar-left proof-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown size={14} strokeWidth={1.75} /> : <ChevronRight size={14} strokeWidth={1.75} />}
          <span>On-chain proof</span>
          {open ? <span className="tag tag-emerald" style={{ fontSize: 11, padding: '1px 6px' }}>Verified on Stellar Testnet</span> : <span className="tag" style={{ fontSize: 11, padding: '1px 6px' }}>For judges</span>}
        </button>
        <div className="proof-bar-meta">
          {open ? (
            <span>Auto-router cursor: {kh?.cursorLedger ? 'ledger ' + kh.cursorLedger.toLocaleString() : 'none yet'} ({kh ? kh.pending.length : '…'} queued)</span>
          ) : (
            <>
              <span>Vault {trunc(snap.vaultId, 6, 4)}</span>
              <span>·</span>
              <span>Ledger {snap.latestLedger.toLocaleString()}</span>
              {kh?.lastCredit && <><span>·</span><span>Auto-router credited {Math.max(0, Math.round((Date.now() - kh.lastCredit.closedAt) / 60000))} min ago</span></>}
            </>
          )}
          <span>·</span>
          <a className="proof-link" href={vaultUrl} target="_blank" rel="noreferrer">{open ? 'Inspect contract on Stellar Expert' : 'Stellar Expert'} <Ext /></a>
        </div>
      </div>
      {open && (
        <div className="proof-body">
          <div className="proof-grid">
            <div className="proof-item"><div className="k">Vault contract ID</div><div className="v"><a href={vaultUrl} target="_blank" rel="noreferrer">{snap.vaultId}</a></div></div>
            <div className="proof-item"><div className="k">Backup guardian contract</div><div className="v"><a href={expertContract(snap.config.admin)} target="_blank" rel="noreferrer">{snap.config.admin}</a></div></div>
            <div className="proof-item"><div className="k">Latest ledger · read at</div><div className="v">{snap.latestLedger.toLocaleString()} · {new Date(snap.readAt).toISOString().slice(11, 19)} UTC</div></div>
            <div className="proof-item"><div className="k">Auto-router cursor · queued</div><div className="v">{kh?.cursorLedger ? 'ledger ' + kh.cursorLedger.toLocaleString() : 'no auto-router credits yet'} · {kh ? kh.pending.length : '…'} queued<br /><span style={{ color: 'var(--db-ink-muted)' }}>event id {String(snap.config.cursor)}</span></div></div>
            {tokens.map((t) => {
              const sym = tokenById(t).symbol;
              const lia = snap.liabilities[t] ?? 0n;
              const slack = snap.slack[t] ?? 0n;
              const held = snap.held[t] ?? 0n;
              const b = subId !== undefined ? snap.balances[String(subId)]?.[t] : undefined;
              const subTotal = b ? b.free + b.locked.reduce((a, l) => a + l.amount, 0n) : undefined;
              return (
                <div className="proof-item" key={t}>
                  <div className="k">Exact {sym} · liabilities() solvency check</div>
                  <div className="v">
                    {subTotal !== undefined && <>balance({String(subId)}, {sym}) {fmtExactAmount(subTotal)}<br /></>}
                    liabilities() {fmtExactAmount(lia)} · held {fmtExactAmount(held)}<br />
                    slack {fmtExactAmount(slack)} {slack < 0n ? '· shortfall' : slack === 0n ? '· liabilities() matched' : '· unallocated'}
                  </div>
                </div>
              );
            })}
            {(keepers.data ?? []).map((k) => (
              <div className="proof-item" key={k.k}><div className="k">Auto-router fee reserve {trunc(k.k, 4, 4)}</div><div className="v">{fmtExactAmount(k.xlm)} {xlm ? 'XLM' : tokenById(xlmId ?? k.k).symbol}</div></div>
            ))}
            <div className="proof-item"><div className="k">Latest {subId !== undefined ? 'event for this link' : 'vault event'}</div><div className="v">{lastTx ? <>{trunc(lastTx.ev.txHash, 8, 4)} · ledger {lastTx.ev.ledger.toLocaleString()} <a className="proof-link" href={expertTx(lastTx.ev.txHash)} target="_blank" rel="noreferrer">Explorer <Ext /></a></> : act ? 'none in the retention window' : 'reading…'}</div></div>
            <div className="proof-item"><div className="k">Events scanned from ledger</div><div className="v">{act ? act.fromLedger.toLocaleString() + ' (oldest retained ' + act.oldestLedger.toLocaleString() + ')' : '…'}{org?.deployLedger ? ' · deployed ' + org.deployLedger.toLocaleString() : ''}</div></div>
            <div className="proof-item"><div className="k">Recovery state</div><div className="v">{snap.guardian ? (snap.guardian.pending ? 'pending_recovery(): new primary ' + trunc(snap.guardian.pending.newPrimary, 6, 4) + ', ready at ledger time ' + String(snap.guardian.pending.readyAt) : 'pending_recovery() is empty') : 'guardian not readable'}{snap.config.paused ? ' · vault paused' : ''}</div></div>
            {extra.map((e, i) => <div className="proof-item" key={'x' + i}><div className="k">{e.k}</div><div className="v">{e.v}</div></div>)}
          </div>
          <div className="proof-foot"><Link to="/activity">Full activity history →</Link></div>
        </div>
      )}
    </section>
  );
}
