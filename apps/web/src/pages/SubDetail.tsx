import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { StrKey } from '@stellar/stellar-sdk';
import { ArrowUpRight, Copy, ExternalLink, SlidersHorizontal } from 'lucide-react';
import { useApp, useAsync, useOrgData } from '../state.tsx';
import { ActionButton, Addr, CopyBtn, Empty, I, Loading, Qr, Shell } from '../ui.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { OnChainProofDrawer } from '../components/OnChainProofDrawer.tsx';
import { useSubLabel } from './Overview.tsx';
import { buildItems } from '../lib/activity.ts';
import { readSpent, withdraw } from '../lib/vault.ts';
import { tokenById, tokenLabel } from '../lib/net.ts';
import { duration, fmtDisplayAmount, groups4, parseAmount, trunc, utc } from '../lib/format.ts';
import { CHANNEL_DARK, previewFor, referenceAmount, segmentsOf } from '../lib/routing.ts';

import { asset, payUrl } from '../lib/live.ts';
export { payUrl };

export const W_COPY = 'Pay via the Doorbell /pay link or a contract call. Check the first and last four characters before sharing.';

export function WGroups({ a, dark }: { a: string; dark?: boolean }) {
  const g = groups4(a);
  return <>{g.map((x, i) => (i < 2 || i >= g.length - 2 ? <strong key={i} className={dark ? '' : 'hi'}>{x}</strong> : <span key={i}>{x}</span>))}</>;
}

export default function SubDetail() {
  const { id } = useParams();
  const sid = BigInt(id ?? '0');
  const { signer } = useApp();
  const { snap, act, reload } = useOrgData();
  const subLabel = useSubLabel();
  const [tokChoice, setTok] = useState<string>();
  const [amt, setAmt] = useState('');
  const [to, setTo] = useState('');
  const [copied, setCopied] = useState(false);
  const spent = useAsync(async () => (snap ? Promise.all(snap.config.tokens.map((tk) => readSpent(snap.vaultId, sid, tk))) : undefined), [snap?.readAt, String(sid)]);
  if (!snap) return <Shell active="/subs"><Loading /></Shell>;
  const s = snap.subs.find((x) => x.id === sid);
  if (!s) return <Shell active="/subs"><Empty title="No such payment link">The vault has no payment link #{id}.</Empty></Shell>;
  const items = act ? buildItems(act, snap.config.cursor, subLabel).filter((it) => it.subIds.some((x) => x === sid)) : undefined;
  const tokens = [...snap.config.tokens].sort((a, b) => (tokenById(a).symbol === 'XLM' ? -1 : tokenById(b).symbol === 'XLM' ? 1 : 0));
  const tok = tokChoice && tokens.includes(tokChoice) ? tokChoice : tokens[0];
  const t = tokenById(tok);
  const bal = snap.balances[String(sid)]?.[tok] ?? { free: 0n, locked: [] };
  const lockedSum = bal.locked.reduce((a, l) => a + l.amount, 0n);
  const isOwner = signer?.address === s.owner;
  const amount = parseAmount(amt, t.decimals);
  const p = s.policy;
  const sp = spent.data?.[snap.config.tokens.findIndex((x) => x === tok)];
  const now = Number(snap.ledgerTime);
  const windowLive = sp && p.periodSecs > 0n && sp.spent > 0n && now < Number(sp.start + p.periodSecs);
  const nextUnlock = bal.locked.filter((l) => Number(l.releaseAt) > now).sort((a, b) => Number(a.releaseAt - b.releaseAt))[0];
  const refAmt = referenceAmount(t.decimals);
  const route = segmentsOf(previewFor(s.rules, tok, refAmt, bal, snap.ledgerTime), s.rules, refAmt, snap.ledgerTime, subLabel);
  const sweepRule = s.rules.find((r) => r.kind === 'sweepOver' && (r.token === undefined || r.token === tok));
  const url = payUrl(s.w);
  const shown = url.replace(/^https?:\/\//, '');

  return (
    <Shell active="/subs">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <div className="crumb-line"><Link to="/subs">Payment Links</Link> / {s.label}</div>
          <h1 className="page-title">{s.label}</h1>
        </div>
        <div className="page-actions">
          <div className="seg">{tokens.map((x) => <span key={x} className={x === tok ? 'on' : ''} style={{ cursor: 'pointer' }} onClick={() => setTok(x)}>{tokenLabel(x, tokens)}</span>)}</div>
          <Link className="btn btn-outline" to={'/subs/' + id + '/policy'}><SlidersHorizontal {...I} />Withdrawal Limits</Link>
          <Link className="btn btn-outline" to={'/subs/' + id + '/rules'}>Edit Routing Rules</Link>
          <a className="btn btn-primary" href={asset('pay/' + s.w)} target="_blank" rel="noreferrer"><ExternalLink {...I} />Open Public /pay Page</a>
        </div>
      </div>

      <div className="two-col" style={{ display: 'grid', gridTemplateColumns: '1.08fr 0.92fr', gap: 16, alignItems: 'start' }}>
        <div className="gap4">
          <section className="sheet">
            <div className="sheet-head" style={{ padding: '11px 16px' }}>
              <span className="sheet-title">Shareable Payment Link &amp; W-Address</span>
              {s.frozen ? <span className="tag" style={{ fontSize: 11, color: 'var(--db-status-danger)' }}>Frozen</span> : <span className="tag tag-emerald" style={{ fontSize: 11 }}>Ready to receive payments</span>}
            </div>
            <div className="sheet-body" style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 146px', gap: 16, alignItems: 'start' }}>
              <div className="stack" style={{ gap: 11, minWidth: 0 }}>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--db-ink-muted)', marginBottom: 5 }}>Share this link with your client</div>
                  <div className="row" style={{ gap: 8 }}>
                    <div className="input mono" title={url} style={{ display: 'flex', alignItems: 'center', fontSize: 12, background: 'var(--db-canvas)', color: 'var(--db-emerald)', fontWeight: 600, overflow: 'hidden', whiteSpace: 'nowrap' }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{shown.length > 44 ? shown.slice(0, 30) + '…' + shown.slice(-10) : shown}</span>
                    </div>
                    <button className="btn btn-emerald btn-sm" style={{ height: 36 }} onClick={() => { void navigator.clipboard?.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 1400); }}><Copy size={13} />{copied ? 'Copied' : 'Copy'}</button>
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--db-ink-muted)', marginBottom: 5 }}>Vault routing address (W-address)</div>
                  <div className="w-addr-box">
                    <div className="w-addr-groups"><WGroups a={s.w} /></div>
                    <span className="btn btn-outline btn-sm"><CopyBtn text={s.w} /></span>
                  </div>
                  <p style={{ marginTop: 6, fontSize: 11.5, color: 'var(--db-ink-secondary)', lineHeight: 1.4 }}>{W_COPY}</p>
                </div>
              </div>
              <div className="stack" style={{ alignItems: 'center', gap: 6 }}>
                <Qr text={url} size={132} />
                <span style={{ fontSize: 11, color: 'var(--db-ink-muted)' }}>Scan to open /pay</span>
              </div>
            </div>
          </section>

          <section className="metric-strip" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
            <div className="metric-cell" style={{ padding: '12px 16px' }}><div className="metric-label"><span>Available Balance</span></div><div className="metric-value" style={{ fontSize: 22 }}>{fmtDisplayAmount(bal.free)}<span className="unit">{t.symbol}</span></div><div className="metric-foot">Withdrawable now</div></div>
            <div className="metric-cell" style={{ padding: '12px 16px' }}><div className="metric-label"><span>Time-Locked</span></div><div className="metric-value" style={{ fontSize: 22 }}>{fmtDisplayAmount(lockedSum)}<span className="unit">{t.symbol}</span></div><div className="metric-foot">{nextUnlock ? 'Next unlock in ' + duration(Number(nextUnlock.releaseAt) - now) : bal.locked.length ? 'Unlocks on next payment' : 'Nothing locked'}</div></div>
            <div className="metric-cell" style={{ padding: '12px 16px' }}><div className="metric-label"><span>Total Link Balance</span></div><div className="metric-value" style={{ fontSize: 22 }}>{fmtDisplayAmount(bal.free + lockedSum)}<span className="unit">{t.symbol}</span></div><div className="metric-foot">{s.rules.length} rule{s.rules.length === 1 ? '' : 's'} active · 100% routed</div></div>
          </section>
          {bal.locked.length > 0 && (
            <section className="sheet sheet-body stack" style={{ gap: 4 }}>
              {bal.locked.map((l) => <div className="kv" key={String(l.releaseAt)}><span className="k">Unlocks {utc(Number(l.releaseAt) * 1000)} ({Number(l.releaseAt) > now ? 'in ' + duration(Number(l.releaseAt) - now) : 'released on next payment'})</span><span className="mono">{fmtDisplayAmount(l.amount)} {t.symbol}</span></div>)}
            </section>
          )}

          <section className="flow-board" style={{ padding: '14px 16px' }}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <span style={{ fontFamily: 'var(--db-font-display)', fontSize: 13.5, fontWeight: 600, color: '#FFFFFF' }}>Automatic routing on every payment</span>
              <span className="mono" style={{ fontSize: 11, color: '#00D17A' }}>{route.segments.map((x) => (Math.round(x.pct * 10) / 10) + '%').join(' + ')}{route.segments.length ? ' = 100%' : ''}</span>
            </div>
            <div className="split-bar" style={{ height: 10, background: '#1A241E', marginBottom: 10 }}>
              {route.segments.map((x, i) => <span key={i} style={{ width: x.pct + '%', background: CHANNEL_DARK[x.channel] }} />)}
            </div>
            <div className="route-summary">
              {route.segments.map((x, i) => (
                <div key={i}><span style={{ color: x.channel === 'operating' ? '#00D17A' : x.channel === 'tax' ? '#E88A54' : x.channel === 'payout' ? '#6E9BFF' : '#48C0C0', fontWeight: 600 }}>{Math.round(x.pct * 10) / 10}% {x.label}</span><div style={{ color: '#9AA8A0' }}>{x.note}</div></div>
              ))}
              {sweepRule && sweepRule.kind === 'sweepOver' && <div><span style={{ color: '#B79BF0', fontWeight: 600 }}>Sweep &gt; {fmtDisplayAmount(sweepRule.threshold)}</span><div style={{ color: '#9AA8A0' }}>to {trunc(sweepRule.dest, 4, 4)}</div></div>}
            </div>
          </section>

          <section className="sheet">
            <div className="sheet-head"><span className="row"><ArrowUpRight {...I} /><span className="sheet-title">Withdraw</span></span><span className="hint">Per withdrawal {p.perTxMax ? fmtDisplayAmount(p.perTxMax) : 'no limit'} · {p.periodMax ? fmtDisplayAmount(p.periodMax) + ' per ' + duration(Number(p.periodSecs)) : 'no period limit'}{windowLive ? ' · withdrawn ' + fmtDisplayAmount(sp!.spent) + ' this period' : ''}</span></div>
            <div className="sheet-body gap3">
              {!isOwner && <span className="hint">Only the owner (<Addr a={s.owner} copy={false} />) can withdraw.</span>}
              <div className="grid2" style={{ gridTemplateColumns: '160px 1fr', gap: 12 }}>
                <input className="input mono" placeholder={'0.00 ' + t.symbol} value={amt} onChange={(e) => setAmt(e.target.value)} />
                <input className="input mono" style={{ fontSize: 12 }} placeholder="Destination G…, C… or W…" value={to} onChange={(e) => setTo(e.target.value.trim())} />
              </div>
              <ActionButton className="btn btn-outline" label={'Withdraw ' + t.symbol} disabled={!isOwner || !amount || !(StrKey.isValidEd25519PublicKey(to) || StrKey.isValidContract(to) || StrKey.isValidMed25519PublicKey(to) || StrKey.isValidMuxedContract(to))}
                run={async (stage) => { const r = await withdraw(signer!, snap.vaultId, s.id, tok, to, amount!, stage); setAmt(''); await reload(); spent.reload(); return r; }} />
            </div>
          </section>
        </div>

        <section className="sheet" style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="sheet-head" style={{ padding: '11px 16px' }}>
            <span className="sheet-title">Payment &amp; Routing Timeline</span>
            <span className="sheet-meta">Every item verified on Stellar Testnet</span>
          </div>
          <div style={{ padding: '12px 16px' }}>
            {!items ? <Loading what="Reading events" /> : items.length === 0 ? <Empty title="No payments yet">Share the /pay link. Each payment, routing step and withdrawal will appear here with its transaction.</Empty> : <Timeline items={items} limit={30} />}
          </div>
        </section>
      </div>

      <OnChainProofDrawer defaultOpen token={tok} subId={sid} extra={[{ k: 'W-address', v: s.w }, { k: 'Owner · rules set by', v: <>{s.owner} · {s.controller === 'Owner' ? 'owner' : 'vault admin'}</> }]} />
    </Shell>
  );
}
