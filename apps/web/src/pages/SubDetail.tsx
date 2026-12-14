import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { StrKey } from '@stellar/stellar-sdk';
import { ArrowUpRight, ExternalLink, Info, Lock, Split, SlidersHorizontal } from 'lucide-react';
import { useApp, useAsync, useOrgData } from '../state.tsx';
import { ActionButton, Addr, AddrGroups, CopyBtn, Empty, I, Loading, PageHead, Qr, Shell, describeRule, ruleColor } from '../ui.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { useSubLabel } from './Overview.tsx';
import { buildItems } from '../lib/activity.ts';
import { readSpent, withdraw } from '../lib/vault.ts';
import { TOKENS, tokenById } from '../lib/net.ts';
import { duration, fmtAmount, parseAmount, utc } from '../lib/format.ts';

export const payUrl = (w: string) => location.origin + '/pay/' + w;

export default function SubDetail() {
  const { id } = useParams();
  const sid = BigInt(id ?? '0');
  const { signer } = useApp();
  const { snap, act, reload } = useOrgData();
  const subLabel = useSubLabel();
  const [tok, setTok] = useState(TOKENS[0].id);
  const [amt, setAmt] = useState('');
  const [to, setTo] = useState('');
  const spent = useAsync(async () => (snap ? Promise.all(TOKENS.map((t) => readSpent(snap.vaultId, sid, t.id))) : undefined), [snap?.readAt, String(sid)]);
  if (!snap) return <Shell active="/subs" crumbs={<b>Sub-account</b>}><Loading /></Shell>;
  const s = snap.subs.find((x) => x.id === sid);
  if (!s) return <Shell active="/subs" crumbs={<><Link to="/subs">Sub-accounts</Link> / <b>#{id}</b></>}><Empty title="No such sub-account">The vault has no sub-account #{id}.</Empty></Shell>;
  const items = act ? buildItems(act, snap.config.cursor, subLabel).filter((it) => it.subIds.some((x) => x === sid)) : undefined;
  const t = tokenById(tok);
  const bal = snap.balances[String(sid)]?.[tok] ?? { free: 0n, locked: [] };
  const lockedSum = bal.locked.reduce((a, l) => a + l.amount, 0n);
  const isOwner = signer?.address === s.owner;
  const amount = parseAmount(amt, t.decimals);
  const p = s.policy;
  const sp = spent.data?.[TOKENS.findIndex((x) => x.id === tok)];
  const now = Number(snap.ledgerTime);
  const windowLive = sp && p.periodSecs > 0n && sp.spent > 0n && now < Number(sp.start + p.periodSecs);

  return (
    <Shell active="/subs" crumbs={<><Link to="/subs">Sub-accounts</Link><span>/</span><b>{s.label}</b></>}>
      <PageHead title={s.label} sub={<>#{String(s.id)} · owner <Addr a={s.owner} /> · {s.controller === 'Owner' ? 'owner sets rules' : 'admin sets rules'} {s.frozen && <span className="badge badge-danger">Frozen</span>}</>}
        actions={<span className="row"><Link className="btn btn-secondary" to={'/subs/' + id + '/policy'}><SlidersHorizontal {...I} />Spending policy</Link><Link className="btn btn-secondary" to={'/subs/' + id + '/rules'}><Split {...I} />Edit rules</Link><a className="btn btn-primary" href={'/pay/' + s.w} target="_blank" rel="noreferrer"><ExternalLink {...I} />Open /pay page</a></span>} />
      <div className="dt-grid">
        <div className="gap4" style={{ gap: 20 }}>
          <div className="card addr-card">
            <div className="ac-main gap3">
              <span className="label">W-address (vault + sub-account id, SEP-23)</span>
              <AddrGroups a={s.w} />
              <div className="callout callout-neutral"><Info {...I} /><span>A W-address takes contract payments, not classic wallet payments: a plain "send" from a wallet cannot reach it. Share the <b>/pay link</b>, or pay with a contract call (<span className="mono">vault.deposit</span>, or a token <span className="mono">transfer</span> to the W-address that the keeper credits).</span></div>
              <div className="row"><span className="label">Pay link</span><span className="mono faint" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 360 }}>{payUrl(s.w)}</span><CopyBtn text={payUrl(s.w)} /></div>
            </div>
            <div className="ac-qr"><Qr text={payUrl(s.w)} size={132} /><span className="hint">Scan to open /pay</span></div>
          </div>

          <div className="card card-pad gap4">
            <div className="row"><h3 style={{ fontSize: 'var(--text-md)' }}>Balances</h3><span className="spacer" /><div className="seg">{TOKENS.map((x) => <span key={x.id} className={x.id === tok ? 'on' : ''} style={{ cursor: 'pointer' }} onClick={() => setTok(x.id)}>{x.symbol}</span>)}</div></div>
            <div className="bal3">
              <div className="stat"><span className="k">Available</span><span className="v big">{fmtAmount(bal.free, t.decimals)}</span></div>
              <div className="stat"><span className="k"><Lock {...I} size={14} />Time-locked</span><span className="v big">{fmtAmount(lockedSum, t.decimals)}</span></div>
              <div className="stat"><span className="k">Total {t.symbol}</span><span className="v big">{fmtAmount(bal.free + lockedSum, t.decimals)}</span></div>
            </div>
            {bal.locked.length > 0 && <div className="tl-legs">{bal.locked.map((l) => <div key={String(l.releaseAt)}><span>Unlocks {utc(Number(l.releaseAt) * 1000)} ({Number(l.releaseAt) > now ? 'in ' + duration(Number(l.releaseAt) - now) : 'released on next touch'})</span><span className="num">{fmtAmount(l.amount)}</span></div>)}</div>}
            <span className="source-note">balance({String(s.id)}, {t.symbol}) at ledger {snap.latestLedger.toLocaleString()}</span>
          </div>

          <div className="card card-pad gap3">
            <div className="row"><h3 style={{ fontSize: 'var(--text-md)' }}>Rules</h3><span className="faint" style={{ fontSize: 12 }}>run in order on every payment: splits, time locks, free balance, sweeps</span><span className="spacer" /><Link className="explorer" to={'/subs/' + id + '/rules'}>Edit</Link></div>
            {s.rules.length === 0 ? <span className="faint">No rules: every payment stays as free balance.</span> : (
              <div className="rules-sum">{s.rules.map((r, i) => { const d = describeRule(r, subLabel); return <div key={i}><span className="sw" style={{ background: ruleColor(r) }} /><b style={{ fontWeight: 600 }}>{d.title}</b><span>{d.detail}</span></div>; })}</div>
            )}
          </div>

          <div className="card card-pad gap3">
            <div className="row"><ArrowUpRight {...I} /><h3 style={{ fontSize: 'var(--text-md)' }}>Withdraw</h3><span className="spacer" /><span className="hint">Per tx {p.perTxMax ? fmtAmount(p.perTxMax) : 'no limit'} · period {p.periodMax ? fmtAmount(p.periodMax) + ' per ' + duration(Number(p.periodSecs)) : 'no limit'}{windowLive ? ' · spent ' + fmtAmount(sp!.spent) + ' this window' : ''}</span></div>
            {!isOwner && <span className="hint">Only the owner ({s.owner.slice(0, 6)}…) can withdraw.</span>}
            <div className="grid2" style={{ gridTemplateColumns: '160px 1fr', gap: 12 }}>
              <input className="input num" placeholder={'0.00 ' + t.symbol} value={amt} onChange={(e) => setAmt(e.target.value)} />
              <input className="input mono" style={{ fontSize: 12 }} placeholder="Destination G…, C… or M…/W…" value={to} onChange={(e) => setTo(e.target.value.trim())} />
            </div>
            <ActionButton className="btn btn-secondary" label={'Withdraw ' + t.symbol} disabled={!isOwner || !amount || !(StrKey.isValidEd25519PublicKey(to) || StrKey.isValidContract(to) || StrKey.isValidMed25519PublicKey(to) || StrKey.isValidMuxedContract(to))}
              run={async (stage) => { const r = await withdraw(signer!, snap.vaultId, s.id, tok, to, amount!, stage); setAmt(''); await reload(); spent.reload(); return r; }} />
          </div>
        </div>

        <div className="card act-card">
          <div className="card-head"><h3>Activity</h3><span className="sub">from getEvents, newest first</span></div>
          <div className="card-pad">
            {!items ? <Loading what="Reading events" /> : items.length === 0 ? <Empty title="No payments yet">Share the /pay link. Each payment, rule leg and withdrawal will appear here with its transaction.</Empty> : <Timeline items={items} limit={30} />}
            {act && <div className="hint">Since ledger {act.fromLedger.toLocaleString()} (RPC retention window).</div>}
          </div>
        </div>
      </div>
    </Shell>
  );
}
