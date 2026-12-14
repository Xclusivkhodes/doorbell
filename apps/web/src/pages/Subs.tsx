import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { scValToNative, StrKey } from '@stellar/stellar-sdk';
import { NO_LIMITS, type Controller } from '@doorbell/sdk';
import { DoorOpen, Plus, X } from 'lucide-react';
import { useApp, useOrgData } from '../state.tsx';
import { ActionButton, Addr, Empty, I, Loading, PageHead, RuleChip, Shell } from '../ui.tsx';
import { useSubLabel } from './Overview.tsx';
import { buildItems } from '../lib/activity.ts';
import { registerSub } from '../lib/vault.ts';
import { TOKENS } from '../lib/net.ts';
import { ago, fmtAmount } from '../lib/format.ts';

export function NewSubForm({ onClose }: { onClose(): void }) {
  const { signer } = useApp();
  const { snap, reload } = useOrgData();
  const nav = useNavigate();
  const [label, setLabel] = useState('');
  const [owner, setOwner] = useState('');
  const [controller, setController] = useState<Controller>('Owner');
  const isPrimary = !!snap?.guardian && signer?.address === snap.guardian.primary;
  const ownerAddr = owner || signer?.address || '';
  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div className="card-head"><Plus {...I} /><h3>New sub-account</h3><span className="spacer" /><button className="icon-btn" onClick={onClose}><X {...I} size={14} /></button></div>
      <div className="card-pad gap4">
        {!isPrimary && <div className="callout callout-warning">Opening a sub-account needs the guardian's primary key{snap?.guardian ? ' (' + snap.guardian.primary.slice(0, 6) + '…)' : ''}. Connect with it to continue.</div>}
        <div className="grid2" style={{ gridTemplateColumns: '1fr 1.4fr 180px', gap: 12 }}>
          <label className="field"><span className="label">Label</span><input className="input" maxLength={32} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Customer 0042" /></label>
          <label className="field"><span className="label">Owner (can withdraw)</span><input className="input mono" style={{ fontSize: 12 }} value={owner} onChange={(e) => setOwner(e.target.value.trim())} placeholder={signer ? signer.address.slice(0, 14) + '… (you)' : 'G…'} /></label>
          <label className="field"><span className="label">Rules and policy set by</span><select className="input" value={controller} onChange={(e) => setController(e.target.value as Controller)}><option value="Owner">Owner</option><option value="Admin">Admin (guardian)</option></select></label>
        </div>
        <span className="hint">Starts with no rules and no spending limits; set them in the rules editor and the policy page. The W-address is derived from the vault and the new id.</span>
        <ActionButton label="Open sub-account" disabled={!isPrimary || !label.trim() || !(StrKey.isValidEd25519PublicKey(ownerAddr) || StrKey.isValidContract(ownerAddr))}
          run={async (stage) => {
            const r = await registerSub(signer!, snap!.vaultId, snap!.config, ownerAddr, label.trim(), controller, [], NO_LIMITS, stage);
            const id = BigInt(scValToNative(r.returnValue!) as bigint);
            await reload();
            nav('/subs/' + id);
            return r;
          }} />
      </div>
    </div>
  );
}

export default function Subs() {
  const { snap, act } = useOrgData();
  const [params, setParams] = useSearchParams();
  const showNew = params.get('new') === '1';
  const subLabel = useSubLabel();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const last = useMemo(() => {
    const m = new Map<string, number>();
    if (snap && act) for (const it of buildItems(act, snap.config.cursor, subLabel)) for (const id of it.subIds) if (!m.has(String(id))) m.set(String(id), it.closedAt);
    return m;
  }, [snap, act, subLabel]);
  if (!snap) return <Shell active="/subs" crumbs={<b>Sub-accounts</b>}><Loading /></Shell>;
  const subs = snap.subs.filter((s) => !q || s.label.toLowerCase().includes(q.toLowerCase()) || s.w.includes(q.toUpperCase()) || String(s.id) === q);
  return (
    <Shell active="/subs" crumbs={<b>Sub-accounts</b>}>
      <PageHead title="Sub-accounts" sub={snap.subs.length + ' on-chain · each has its own W-address and rules'} actions={<button className="btn btn-primary" onClick={() => setParams({ new: '1' })}><Plus {...I} />New sub-account</button>} />
      {showNew && <NewSubForm onClose={() => setParams({})} />}
      {snap.subs.length === 0 ? (
        !showNew && <div className="card"><Empty title="No sub-accounts yet" action={<button className="btn btn-primary" onClick={() => setParams({ new: '1' })}><Plus {...I} />Open the first one</button>}>A sub-account is a door into the shared vault: its own W-address, its own rules, its own owner.</Empty></div>
      ) : (
        <>
          <div className="filters"><input className="input search" placeholder="Search label, id or W-address" value={q} onChange={(e) => setQ(e.target.value)} /><span className="spacer" /><span className="hint">Balances are free + time-locked, from balance() at ledger {snap.latestLedger.toLocaleString()}</span></div>
          <div className="card">
            <table className="table">
              <thead><tr><th>Sub-account</th><th>W-address</th>{TOKENS.map((t) => <th key={t.id} className="r">{t.symbol}</th>)}<th>Rules</th><th>Controller</th><th>Status</th><th>Last activity</th></tr></thead>
              <tbody>{subs.map((s) => (
                <tr key={String(s.id)} className="click" onClick={() => nav('/subs/' + s.id)}>
                  <td><div className="cust"><b>{s.label}</b><span>#{String(s.id)}</span></div></td>
                  <td><Addr a={s.w} h={6} t={6} /></td>
                  {TOKENS.map((t) => { const b = snap.balances[String(s.id)]?.[t.id]; const v = b ? b.free + b.locked.reduce((a, l) => a + l.amount, 0n) : 0n; return <td key={t.id} className="r num">{fmtAmount(v)}</td>; })}
                  <td><span className="row wrap" style={{ gap: 4 }}>{s.rules.length ? s.rules.slice(0, 3).map((r, i) => <RuleChip key={i} r={r} subLabel={subLabel} />) : <span className="faint">none</span>}{s.rules.length > 3 && <span className="faint">+{s.rules.length - 3}</span>}</span></td>
                  <td>{s.controller}</td>
                  <td>{s.frozen ? <span className="badge badge-danger">Frozen</span> : <span className="badge badge-success">Active</span>}</td>
                  <td className="faint">{last.get(String(s.id)) ? ago(last.get(String(s.id))) : '—'}</td>
                </tr>))}
              </tbody>
            </table>
            {subs.length === 0 && <Empty icon={<DoorOpen {...I} size={22} />} title="No match" />}
          </div>
        </>
      )}
      <p className="hint" style={{ marginTop: 12 }}><Link to="/overview">Back to overview</Link></p>
    </Shell>
  );
}
