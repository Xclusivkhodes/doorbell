import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { scValToNative, StrKey } from '@stellar/stellar-sdk';
import { NO_LIMITS, type Controller } from '@doorbell/sdk';
import { Copy, DoorOpen, Plus, X } from 'lucide-react';
import { useApp, useOrgData } from '../state.tsx';
import { ActionButton, Empty, I, Loading, Shell } from '../ui.tsx';
import { OnChainProofDrawer } from '../components/OnChainProofDrawer.tsx';
import { useSubLabel } from './Overview.tsx';
import { buildItems } from '../lib/activity.ts';
import { registerSub } from '../lib/vault.ts';
import { tokenById, tokenLabel } from '../lib/net.ts';
import { ago, fmtDisplayAmount, trunc } from '../lib/format.ts';
import { CHANNEL_COLOR, ruleShares } from '../lib/routing.ts';
import { payUrl } from '../lib/live.ts';

function CopyLink({ url }: { url: string }) {
  const [done, setDone] = useState(false);
  return <button className="btn btn-outline btn-sm" onClick={(e) => { e.stopPropagation(); void navigator.clipboard?.writeText(url); setDone(true); setTimeout(() => setDone(false), 1400); }}><Copy size={13} />{done ? 'Copied' : 'Copy link'}</button>;
}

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
    <section className="sheet">
      <div className="sheet-head"><span className="row"><Plus {...I} /><span className="sheet-title">Create payment link</span></span><span className="spacer" /><button className="icon-btn" onClick={onClose}><X {...I} size={14} /></button></div>
      <div className="sheet-body gap4">
        {!isPrimary && <div className="callout callout-warning">Creating a payment link needs the vault's main key{snap?.guardian ? ' (' + snap.guardian.primary.slice(0, 6) + '…)' : ''}. Connect with it to continue.</div>}
        <div className="grid2" style={{ gridTemplateColumns: '1fr 1.4fr 200px', gap: 12 }}>
          <label className="field"><span className="label">Client or link name</span><input className="input" maxLength={32} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Studio Retainer" /></label>
          <label className="field"><span className="label">Owner (can withdraw)</span><input className="input mono" style={{ fontSize: 12 }} value={owner} onChange={(e) => setOwner(e.target.value.trim())} placeholder={signer ? signer.address.slice(0, 14) + '… (you)' : 'G…'} /></label>
          <label className="field"><span className="label">Routing rules set by</span><select className="input" value={controller} onChange={(e) => setController(e.target.value as Controller)}><option value="Owner">Owner</option><option value="Admin">Vault admin</option></select></label>
        </div>
        <span className="hint">Starts with no routing rules and no withdrawal limits; set them in Routing Rules and Withdrawal Limits. Its W-address is derived from the vault and the new link.</span>
        <ActionButton className="btn btn-emerald" label="Create payment link" disabled={!isPrimary || !label.trim() || !(StrKey.isValidEd25519PublicKey(ownerAddr) || StrKey.isValidContract(ownerAddr))}
          run={async (stage) => {
            const r = await registerSub(signer!, snap!.vaultId, snap!.config, ownerAddr, label.trim(), controller, [], NO_LIMITS, stage);
            const id = BigInt(scValToNative(r.returnValue!) as bigint);
            await reload();
            nav('/subs/' + id);
            return r;
          }} />
      </div>
    </section>
  );
}

export default function Subs() {
  const { org } = useApp();
  const { snap, act } = useOrgData();
  const [params, setParams] = useSearchParams();
  const showNew = params.get('new') === '1';
  const subLabel = useSubLabel();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [tokChoice, setTok] = useState<string>();
  const last = useMemo(() => {
    const m = new Map<string, number>();
    if (snap && act) for (const it of buildItems(act, snap.config.cursor, subLabel)) for (const id of it.subIds) if (!m.has(String(id))) m.set(String(id), it.closedAt);
    return m;
  }, [snap, act, subLabel]);
  if (!snap) return <Shell active="/subs"><Loading /></Shell>;
  const tokens = [...snap.config.tokens].sort((a, b) => (tokenById(a).symbol === 'XLM' ? -1 : tokenById(b).symbol === 'XLM' ? 1 : 0));
  const tok = tokChoice && tokens.includes(tokChoice) ? tokChoice : tokens[0];
  const t = tokenById(tok);
  const balOf = (id: bigint) => { const b = snap.balances[String(id)]?.[tok]; return { free: b?.free ?? 0n, locked: b?.locked.reduce((a, l) => a + l.amount, 0n) ?? 0n }; };
  const combined = snap.subs.reduce((a, s) => { const b = balOf(s.id); return { free: a.free + b.free, locked: a.locked + b.locked }; }, { free: 0n, locked: 0n });
  const ruleCount = snap.subs.reduce((a, s) => a + s.rules.length, 0);
  const sweeps = snap.subs.reduce((a, s) => a + s.rules.filter((r) => r.kind === 'sweepOver').length, 0);
  const needle = q.trim().toLowerCase();
  const subs = snap.subs.filter((s) => !needle || s.label.toLowerCase().includes(needle) || s.w.toLowerCase().includes(needle) || String(s.id) === needle);
  const legend: [string, string][] = [['Reserve split', 'var(--db-route-tax)'], ['Payout', 'var(--db-route-payout)'], ['Time-Locked', 'var(--db-route-lock)'], ['Operating', 'var(--db-route-operating)'], ['Treasury Sweep', 'var(--db-route-sweep)']];

  return (
    <Shell active="/subs">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Payment Links</h1>
          <p className="page-sub">Give each client, project, or contractor their own payment link with custom automatic routing rules.</p>
        </div>
        <div className="page-actions">
          <div className="seg">{tokens.map((x) => <span key={x} className={x === tok ? 'on' : ''} style={{ cursor: 'pointer' }} onClick={() => setTok(x)}>{tokenLabel(x, tokens)}</span>)}</div>
          <button className="btn btn-emerald" onClick={() => setParams({ new: '1' })}><Plus {...I} />Create Payment Link</button>
        </div>
      </div>
      {showNew && <NewSubForm onClose={() => setParams({})} />}

      <section className="metric-strip" style={{ gridTemplateColumns: 'repeat(4,1fr)' }}>
        <div className="metric-cell"><div className="metric-label"><span>Active Payment Links</span></div><div className="metric-value">{snap.subs.length}</div><div className="metric-foot">All sharing {org?.name}</div></div>
        <div className="metric-cell"><div className="metric-label"><span>Combined Balance</span></div><div className="metric-value">{fmtDisplayAmount(combined.free + combined.locked)}<span className="unit">{t.symbol}</span></div><div className="metric-foot">{fmtDisplayAmount(combined.free)} available · {fmtDisplayAmount(combined.locked)} locked</div></div>
        <div className="metric-cell"><div className="metric-label"><span>Active Routing Rules</span></div><div className="metric-value">{ruleCount}</div><div className="metric-foot">Splits, payouts, locks &amp; {sweeps} treasury sweep{sweeps === 1 ? '' : 's'}</div></div>
        <div className="metric-cell"><div className="metric-label"><span>Settlement</span></div><div className="metric-value">~5s</div><div className="metric-foot">All rules execute in one transaction</div></div>
      </section>

      {snap.subs.length === 0 ? (
        !showNew && <section className="sheet"><Empty title="No payment links yet" action={<button className="btn btn-emerald" onClick={() => setParams({ new: '1' })}><Plus {...I} />Create the first one</button>}>A payment link is a door into the shared vault: its own W-address, its own routing rules, its own owner.</Empty></section>
      ) : (
        <>
          <div className="row wrap" style={{ justifyContent: 'space-between', gap: 16 }}>
            <div style={{ width: 460, maxWidth: '100%' }}><input className="input" placeholder="Search payment links by client name, id or W-address…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <div className="row wrap" style={{ gap: 14, fontSize: 12, color: 'var(--db-ink-secondary)' }}>
              {legend.map(([l, c]) => <span key={l} className="row" style={{ gap: 5 }}><span className="swatch" style={{ background: c }} />{l}</span>)}
            </div>
          </div>
          <section className="sheet">
            <table className="ledger-table">
              <thead><tr><th style={{ width: '22%' }}>Payment Link</th><th style={{ width: '19%' }}>Shareable URL &amp; Address</th><th style={{ width: '31%' }}>Automatic Routing Split</th><th className="r" style={{ width: '13%' }}>Balance ({t.symbol})</th><th className="r" style={{ width: '15%' }}>Actions</th></tr></thead>
              <tbody>{subs.map((s) => {
                const b = balOf(s.id);
                const rs = ruleShares(s.rules, tok, subLabel, snap.ledgerTime);
                return (
                  <tr key={String(s.id)} className="click" onClick={() => nav('/subs/' + s.id)}>
                    <td>
                      <div style={{ fontFamily: 'var(--db-font-display)', fontWeight: 700, fontSize: 14.5 }}>{s.label}{s.frozen && <span className="tag" style={{ marginLeft: 6, color: 'var(--db-status-danger)' }}>Frozen</span>}</div>
                      <div style={{ fontSize: 12, color: 'var(--db-ink-muted)', marginTop: 2 }}>{s.rules.length ? s.rules.length + ' routing rule' + (s.rules.length === 1 ? '' : 's') + ' · ' : 'No routing rules · '}{s.controller === 'Owner' ? 'owner sets rules' : 'admin sets rules'}</div>
                    </td>
                    <td>
                      <div className="mono" style={{ fontSize: 12, fontWeight: 600, color: 'var(--db-emerald)' }}>/pay/{trunc(s.w, 4, 4)}</div>
                      <div className="mono" style={{ fontSize: 11.5, color: 'var(--db-ink-muted)', marginTop: 3 }}>{trunc(s.w, 4, 4)}{last.get(String(s.id)) ? ' · ' + ago(last.get(String(s.id))) : ''}</div>
                    </td>
                    <td>
                      <div className="split-bar" style={{ marginBottom: 7 }}>
                        {rs.segs.map((x, i) => <span key={i} style={{ width: x.pct + '%', background: CHANNEL_COLOR[x.channel] }} />)}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 10px', fontSize: 11.5, color: 'var(--db-ink-secondary)' }}>
                        {rs.segs.map((x, i) => <span key={i} className="row" style={{ gap: 4 }}><span className="swatch" style={{ background: CHANNEL_COLOR[x.channel], width: 6, height: 6 }} />{x.label}</span>)}
                        {rs.sweeps.map((r, i) => r.kind === 'sweepOver' && <span key={'s' + i} style={{ color: 'var(--db-route-sweep)', fontWeight: 600 }}>· Sweep &gt; {fmtDisplayAmount(r.threshold)}</span>)}
                      </div>
                    </td>
                    <td className="r">
                      <div className="mono" style={{ fontSize: 14.5, fontWeight: 700 }}>{fmtDisplayAmount(b.free + b.locked)}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--db-ink-muted)', marginTop: 2 }}>{fmtDisplayAmount(b.locked)} locked</div>
                    </td>
                    <td className="r">
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <CopyLink url={payUrl(s.w)} />
                        <Link className="btn btn-subtle btn-sm" to={'/subs/' + s.id} onClick={(e) => e.stopPropagation()}>Inspect</Link>
                      </div>
                    </td>
                  </tr>);
              })}
              </tbody>
            </table>
            {subs.length === 0 && <Empty icon={<DoorOpen {...I} size={22} />} title="No match" />}
          </section>
        </>
      )}
      <OnChainProofDrawer token={tok} />
      <p className="hint"><Link to="/overview">Back to overview</Link></p>
    </Shell>
  );
}
