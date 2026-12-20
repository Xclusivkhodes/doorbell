import { useEffect, useState } from 'react';
import { policyError, policyTightens } from '../lib/validate.ts';
import { Link, useParams } from 'react-router-dom';
import { StrKey } from '@stellar/stellar-sdk';
import type { SpendPolicy } from '@doorbell/sdk';
import { Check, Plus, ShieldAlert, ShieldCheck, Trash2, X } from 'lucide-react';
import { useApp, useAsync, useOrgData } from '../state.tsx';
import { ActionButton, Addr, Empty, I, Loading, Shell } from '../ui.tsx';
import { OnChainProofDrawer } from '../components/OnChainProofDrawer.tsx';
import { readSpent, setPolicy } from '../lib/vault.ts';
import { TOKENS } from '../lib/net.ts';
import { duration, fmtAmount, fmtDisplayAmount, parseAmount, trunc, utc } from '../lib/format.ts';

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
  if (!snap) return <Shell active="/subs"><Loading /></Shell>;
  if (!sub) return <Shell active="/subs"><Empty title="No such payment link" /></Shell>;

  const next: SpendPolicy = { perTxMax: parseAmount(perTx || '0') ?? -1n, periodMax: parseAmount(periodMax || '0') ?? -1n, periodSecs: BigInt(Math.round(Number(periodHours || '0') * 3600)), allowedDests: dests };
  const invalid = policyError(next) !== undefined;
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
    <Shell active="/subs">
      <div className="page-head" style={{ marginBottom: 0 }}><div><div className="crumb-line"><Link to="/subs">Payment Links</Link> / <Link to={'/subs/' + id}>{sub.label}</Link> / Withdrawal Limits</div><h1 className="page-title">Withdrawal Limits</h1><p className="page-sub">{sub.label} · limits on each withdrawal, enforced by the vault · {ownerCtl ? 'owner-controlled' : 'admin-controlled'}</p></div></div>
      <div className="two-col" style={{ display: 'grid', gridTemplateColumns: '1.3fr 0.7fr', gap: 16, alignItems: 'start' }}>
        <section className="sheet">
          <div className="sheet-head"><span className="sheet-title">Change the limits</span><span className="spacer" />{same ? <span className="tag">No change</span> : invalid ? <span className="tag tag-warn">Invalid</span> : tight ? <span className="tag tag-emerald">Tightens</span> : <span className="tag tag-warn">Loosens</span>}</div>
          <div className="sheet-body gap4">
            <div className="grid2" style={{ gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
              <label className="field"><span className="label">Per withdrawal, max</span><input className="input num" placeholder="no limit" value={perTx} onChange={(e) => setPerTx(e.target.value)} /></label>
              <label className="field"><span className="label">Per period, max</span><input className="input num" placeholder="no limit" value={periodMax} onChange={(e) => setPeriodMax(e.target.value)} /></label>
              <label className="field"><span className="label">Period (hours)</span><input className="input num" placeholder="—" value={periodHours} onChange={(e) => setPeriodHours(e.target.value)} /></label>
            </div>
            <span className="hint">Amounts apply per token in that token's units (XLM and USDC both have 7 decimals). Empty means no limit. The period window starts at the first withdrawal after the previous window ended.</span>
            <div className="field"><span className="label">Allowed destinations {dests.length ? '(' + dests.length + '/8)' : '(any)'}</span>
              {dests.map((d) => <div className="ben" key={d}><span className="mono" style={{ fontSize: 12, flex: 1 }}>{d}</span><button className="icon-btn" onClick={() => setDests(dests.filter((x) => x !== d))}><Trash2 {...I} size={14} /></button></div>)}
              <div className="row"><input className="input sm mono" style={{ fontSize: 12 }} placeholder="G… or C…" value={newDest} onChange={(e) => setNewDest(e.target.value.trim())} />
                <button className="btn btn-outline btn-sm" disabled={!(StrKey.isValidEd25519PublicKey(newDest) || StrKey.isValidContract(newDest)) || dests.includes(newDest)} onClick={() => { setDests([...dests, newDest]); setNewDest(''); }}><Plus {...I} size={14} />Add</button></div>
            </div>
            <div className={'callout ' + (tight ? 'callout-info' : 'callout-warning')}>{tight ? <ShieldCheck {...I} /> : <ShieldAlert {...I} />}<span>
              {ownerCtl ? (tight ? 'This only tightens the limits, so the owner can sign it alone.' : 'This loosens the limits. The owner cannot do that alone: the vault admin must co-sign, so a stolen owner key cannot lift its own limits.') : 'Admin-controlled: the guardian signs every change.'}
            </span></div>
            <table className="table matrix"><tbody>
              {needOwner && <tr><td>Owner {trunc(sub.owner)}</td><td>{youOwner ? <span className="can yes"><Check {...I} size={14} />you</span> : <span className="can no"><X {...I} size={14} />not connected</span>}</td></tr>}
              {needAdmin && <tr><td>Vault main key {snap.guardian ? trunc(snap.guardian.primary) : ''}</td><td>{youAdmin ? <span className="can yes"><Check {...I} size={14} />you</span> : <span className="can no"><X {...I} size={14} />not connected</span>}</td></tr>}
            </tbody></table>
            <ActionButton label="Save limits to vault" disabled={same || invalid || !canSign} run={async (stage) => { const r = await setPolicy(signer!, snap.vaultId, snap.config, sid, next, stage); await reload(); setInit(false); return r; }} />
          </div>
        </section>
        <div className="gap4" style={{ gap: 16 }}>
          <section className="sheet">
            <div className="sheet-head"><span className="sheet-title">On-chain now</span></div>
            <div className="sheet-body" style={{ paddingTop: 8 }}>
              <div className="kv"><span className="k">Per withdrawal</span><span className="num">{p.perTxMax ? fmtDisplayAmount(p.perTxMax) : 'no limit'}</span></div>
              <div className="kv"><span className="k">Per period</span><span className="num">{p.periodMax ? fmtDisplayAmount(p.periodMax) + ' / ' + duration(Number(p.periodSecs)) : 'no limit'}</span></div>
              <div className="kv"><span className="k">Destinations</span><span>{p.allowedDests.length ? p.allowedDests.map((d) => <div key={d}><Addr a={d} /></div>) : 'any'}</span></div>
            </div>
          </section>
          <section className="sheet">
            <div className="sheet-head"><span className="sheet-title">Withdrawn this period</span></div>
            <div className="sheet-body" style={{ paddingTop: 8 }}>
              {TOKENS.map((t, i) => { const s = spent.data?.[i]; const live = s && p.periodSecs > 0n && s.spent > 0n && now < Number(s.start + p.periodSecs); return (
                <div className="kv" key={t.id}><span className="k">{t.symbol}</span><span className="num">{!s ? '…' : live ? fmtDisplayAmount(s.spent) + ' since ' + utc(Number(s.start) * 1000) : s.start > 0n ? '0 (last window ended)' : 'no withdrawals yet'}</span></div>); })}
            </div>
          </section>
        </div>
      </div>
      <OnChainProofDrawer subId={sid} />
    </Shell>
  );
}
