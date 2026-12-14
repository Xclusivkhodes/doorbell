import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { StrKey } from '@stellar/stellar-sdk';
import type { SpendPolicy } from '@doorbell/sdk';
import { Check, Plus, ShieldAlert, ShieldCheck, Trash2, X } from 'lucide-react';
import { useApp, useAsync, useOrgData } from '../state.tsx';
import { ActionButton, Addr, Empty, I, Loading, PageHead, Shell } from '../ui.tsx';
import { readSpent, setPolicy } from '../lib/vault.ts';
import { TOKENS } from '../lib/net.ts';
import { duration, fmtAmount, parseAmount, trunc, utc } from '../lib/format.ts';

/** Mirror of rules::policy_tightens: true when the new policy allows nothing the old one did not. */
export function policyTightens(n: SpendPolicy, o: SpendPolicy): boolean {
  const tighter = (a: bigint, b: bigint) => b === 0n || (a > 0n && a <= b);
  if (!tighter(n.perTxMax, o.perTxMax)) return false;
  if (o.periodMax > 0n && (n.periodMax === 0n || n.periodMax > o.periodMax || n.periodSecs < o.periodSecs)) return false;
  if (o.allowedDests.length && (!n.allowedDests.length || n.allowedDests.some((d) => !o.allowedDests.includes(d)))) return false;
  return true;
}
const amt = (v: bigint) => (v === 0n ? '' : fmtAmount(v, 7, 0).replace(/,/g, ''));

export default function Policy() {
  const { id } = useParams();
  const sid = BigInt(id ?? '0');
  const { signer } = useApp();
  const { snap, reload } = useOrgData();
  const sub = snap?.subs.find((s) => s.id === sid);
  const [perTx, setPerTx] = useState('');
  const [periodMax, setPeriodMax] = useState('');
  const [periodHours, setPeriodHours] = useState('');
  const [dests, setDests] = useState<string[]>([]);
  const [newDest, setNewDest] = useState('');
  const [init, setInit] = useState(false);
  const spent = useAsync(async () => (snap ? Promise.all(TOKENS.map((t) => readSpent(snap.vaultId, sid, t.id))) : undefined), [snap?.readAt, String(sid)]);
  useEffect(() => {
    if (sub && !init) {
      setPerTx(amt(sub.policy.perTxMax)); setPeriodMax(amt(sub.policy.periodMax));
      setPeriodHours(sub.policy.periodSecs ? String(Number(sub.policy.periodSecs) / 3600) : ''); setDests(sub.policy.allowedDests); setInit(true);
    }
  }, [sub, init]);
  if (!snap) return <Shell active="/subs" crumbs={<b>Policy</b>}><Loading /></Shell>;
  if (!sub) return <Shell active="/subs" crumbs={<b>Policy</b>}><Empty title="No such sub-account" /></Shell>;

  const next: SpendPolicy = { perTxMax: parseAmount(perTx || '0') ?? -1n, periodMax: parseAmount(periodMax || '0') ?? -1n, periodSecs: BigInt(Math.round(Number(periodHours || '0') * 3600)), allowedDests: dests };
  const invalid = next.perTxMax < 0n || next.periodMax < 0n || (next.periodMax > 0n && next.periodSecs === 0n) || dests.length > 8;
  const tight = policyTightens(next, sub.policy);
  const ownerCtl = sub.controller === 'Owner';
  const youOwner = signer?.address === sub.owner;
  const youAdmin = signer?.address === snap.guardian?.primary;
  const needOwner = ownerCtl;
  const needAdmin = !ownerCtl || !tight;
  const canSign = (!needOwner || youOwner) && (!needAdmin || youAdmin);
  const same = JSON.stringify(next, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)) === JSON.stringify(sub.policy, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  const now = Number(snap.ledgerTime);
  const p = sub.policy;

  return (
    <Shell active="/subs" crumbs={<><Link to="/subs">Sub-accounts</Link><span>/</span><Link to={'/subs/' + id}>{sub.label}</Link><span>/</span><b>Spending policy</b></>}>
      <PageHead title="Spending policy" sub={<>{sub.label} · limits on withdraw(), enforced by the contract · {ownerCtl ? 'owner-controlled' : 'admin-controlled'}</>} />
      <div className="rc-grid">
        <div className="card">
          <div className="card-head"><h3>Change the policy</h3><span className="spacer" />{same ? <span className="badge badge-neutral">No change</span> : invalid ? <span className="badge badge-danger">Invalid</span> : tight ? <span className="badge badge-success">Tightens</span> : <span className="badge badge-warning">Loosens</span>}</div>
          <div className="card-pad gap4">
            <div className="grid2" style={{ gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
              <label className="field"><span className="label">Per withdrawal, max</span><input className="input num" placeholder="no limit" value={perTx} onChange={(e) => setPerTx(e.target.value)} /></label>
              <label className="field"><span className="label">Per period, max</span><input className="input num" placeholder="no limit" value={periodMax} onChange={(e) => setPeriodMax(e.target.value)} /></label>
              <label className="field"><span className="label">Period (hours)</span><input className="input num" placeholder="—" value={periodHours} onChange={(e) => setPeriodHours(e.target.value)} /></label>
            </div>
            <span className="hint">Amounts apply per token in that token's units (XLM and USDC both have 7 decimals). Empty means no limit. The period window starts at the first withdrawal after the previous window ended.</span>
            <div className="field"><span className="label">Allowed destinations {dests.length ? '(' + dests.length + '/8)' : '(any)'}</span>
              {dests.map((d) => <div className="ben" key={d}><span className="mono" style={{ fontSize: 12, flex: 1 }}>{d}</span><button className="icon-btn" onClick={() => setDests(dests.filter((x) => x !== d))}><Trash2 {...I} size={14} /></button></div>)}
              <div className="row"><input className="input sm mono" style={{ fontSize: 12 }} placeholder="G… or C…" value={newDest} onChange={(e) => setNewDest(e.target.value.trim())} />
                <button className="btn btn-secondary btn-sm" disabled={!(StrKey.isValidEd25519PublicKey(newDest) || StrKey.isValidContract(newDest)) || dests.includes(newDest)} onClick={() => { setDests([...dests, newDest]); setNewDest(''); }}><Plus {...I} size={14} />Add</button></div>
            </div>
            <div className={'callout ' + (tight ? 'callout-info' : 'callout-warning')}>{tight ? <ShieldCheck {...I} /> : <ShieldAlert {...I} />}<span>
              {ownerCtl ? (tight ? 'This only tightens the policy, so the owner can sign it alone.' : 'This loosens the policy. The owner cannot do that alone: the guardian (admin) must co-sign, so a stolen owner key cannot lift its own limits.') : 'Admin-controlled: the guardian signs every change.'}
            </span></div>
            <table className="table matrix"><tbody>
              {needOwner && <tr><td>Owner {trunc(sub.owner)}</td><td>{youOwner ? <span className="can yes"><Check {...I} size={14} />you</span> : <span className="can no"><X {...I} size={14} />not connected</span>}</td></tr>}
              {needAdmin && <tr><td>Guardian primary {snap.guardian ? trunc(snap.guardian.primary) : ''}</td><td>{youAdmin ? <span className="can yes"><Check {...I} size={14} />you</span> : <span className="can no"><X {...I} size={14} />not connected</span>}</td></tr>}
            </tbody></table>
            <ActionButton label="Save policy on-chain" disabled={same || invalid || !canSign} run={async (stage) => { const r = await setPolicy(signer!, snap.vaultId, snap.config, sid, next, stage); await reload(); setInit(false); return r; }} />
          </div>
        </div>
        <div className="gap4" style={{ gap: 20 }}>
          <div className="card acct">
            <div className="card-head"><h3>On-chain now</h3></div>
            <div className="card-pad" style={{ paddingTop: 8 }}>
              <div className="kv"><span className="k">Per withdrawal</span><span className="num">{p.perTxMax ? fmtAmount(p.perTxMax) : 'no limit'}</span></div>
              <div className="kv"><span className="k">Per period</span><span className="num">{p.periodMax ? fmtAmount(p.periodMax) + ' / ' + duration(Number(p.periodSecs)) : 'no limit'}</span></div>
              <div className="kv"><span className="k">Destinations</span><span>{p.allowedDests.length ? p.allowedDests.map((d) => <div key={d}><Addr a={d} /></div>) : 'any'}</span></div>
            </div>
          </div>
          <div className="card acct">
            <div className="card-head"><h3>Spent this window</h3><span className="sub">spent()</span></div>
            <div className="card-pad" style={{ paddingTop: 8 }}>
              {TOKENS.map((t, i) => { const s = spent.data?.[i]; const live = s && p.periodSecs > 0n && s.spent > 0n && now < Number(s.start + p.periodSecs); return (
                <div className="kv" key={t.id}><span className="k">{t.symbol}</span><span className="num">{!s ? '…' : live ? fmtAmount(s.spent) + ' since ' + utc(Number(s.start) * 1000) : s.start > 0n ? '0 (last window ended)' : 'no withdrawals yet'}</span></div>); })}
            </div>
          </div>
        </div>
      </div>
    </Shell>
  );
}
