import { useEffect, useMemo, useState } from 'react';
import { checkRules } from '../lib/validate.ts';
import { Link, useParams } from 'react-router-dom';
import { previewDeposit, type Rule } from '@doorbell/sdk';
import { ArrowDown, ArrowUp, Check, Clock, Plus, Split, Trash2, Users, Wind } from 'lucide-react';
import { useApp, useOrgData } from '../state.tsx';
import { ActionButton, Empty, I, Loading, Shell } from '../ui.tsx';
import { MoneyFlowScroll } from '../components/MoneyFlow.tsx';
import { OnChainProofDrawer } from '../components/OnChainProofDrawer.tsx';
import { useSubLabel } from './Overview.tsx';
import { setRules } from '../lib/vault.ts';
import { tokenById } from '../lib/net.ts';
import { duration, fmtDisplayAmount, parseAmount, trunc, utc } from '../lib/format.ts';
import { CHANNEL_COLOR, fmtPct, referenceAmount, segmentsOf } from '../lib/routing.ts';

const toPct = (bps: number) => String(bps / 100);
const fromPct = (s: string) => Math.round(Number(s || '0') * 100);
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));


export default function RulesEditor() {
  const { id } = useParams();
  const sid = BigInt(id ?? '0');
  const { signer } = useApp();
  const { snap, act, reload } = useOrgData();
  const subLabel = useSubLabel();
  const sub = snap?.subs.find((s) => s.id === sid);
  const [draft, setDraft] = useState<Rule[]>();
  const [tokChoice, setTok] = useState<string>();
  const [amt, setAmt] = useState('');
  useEffect(() => { if (sub && !draft) setDraft(sub.rules.map((r) => structuredClone(r))); }, [sub, draft]);
  // Start the preview in the token of the sub-account's latest real payment; the amount defaults to the 1,000 reference.
  useEffect(() => {
    if (!act || amt) return;
    const last = [...act.vault].reverse().find((e) => e.ev.name === 'credited' && BigInt(e.ev.fields.subId as bigint) === sid);
    if (last) { setTok(String(last.ev.fields.token));  }
  }, [act, sid, amt]);
  const tok = tokChoice ?? snap?.config.tokens.find((x) => tokenById(x).symbol === 'XLM') ?? snap?.config.tokens[0] ?? '';
  const now = snap?.ledgerTime ?? 0n;
  const err = draft && snap ? checkRules(draft, { selfId: sid, subIds: snap.subs.map((s) => s.id), now, vaultId: snap.vaultId, allowedTokens: snap.config.tokens }, (t) => tokenById(t).symbol) : undefined;
  const t = tok ? tokenById(tok) : undefined;
  const refAmt = referenceAmount(t?.decimals ?? 7);
  const typed = parseAmount(amt);
  const amount = typed && typed > 0n ? typed : refAmt;
  const bal = snap?.balances[String(sid)]?.[tok] ?? { free: 0n, locked: [] };
  // A saved lock whose release time has since passed is skipped by the engine; still preview it.
  const previewErr = err && sub && json(draft) === json(sub.rules) && /future/.test(err) ? undefined : err;
  const preview = useMemo(() => (draft && !previewErr ? previewDeposit(draft, tok, amount, bal, now) : undefined), [draft, amount, tok, bal, now, previewErr]);
  if (!snap || !draft) return <Shell active="/rules"><Loading /></Shell>;
  if (!sub) return <Shell active="/rules"><Empty title="No such payment link" /></Shell>;

  const canSave = sub.controller === 'Owner' ? signer?.address === sub.owner : signer?.address === snap.guardian?.primary;
  const set = (i: number, r: Rule) => setDraft(draft.map((x, k) => (k === i ? r : x)));
  const move = (i: number, d: number) => { const n = [...draft]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setDraft(n); };
  const add = (r: Rule) => setDraft([...draft, r]);
  const dirty = json(draft) !== json(sub.rules);
  const others = snap.subs.filter((s) => s.id !== sid);
  const sym = t?.symbol ?? '';

  const route = preview ? segmentsOf(preview, draft, amount, now, subLabel) : undefined;
  const sweepRule = draft.find((r) => r.kind === 'sweepOver' && (r.token === undefined || r.token === tok));
  const sweptTotal = route ? route.sweeps.reduce((a, s) => a + s.amount, 0n) : 0n;
  const routed = route ? route.segments.reduce((a, s) => a + s.amount, 0n) : 0n;
  const allocBps = draft.reduce((a, r) => a + (r.kind === 'split' ? r.bps : r.kind === 'beneficiaries' ? r.shares.reduce((x, s) => x + s.bps, 0) : 0), 0);

  // Range for a rule's slider: up to what is left of 100% after the other splits (splits) or 100% (locks).
  const splitBpsExcept = (i: number) => draft.reduce((a, r, k) => (k === i ? a : a + (r.kind === 'split' ? r.bps : r.kind === 'beneficiaries' ? r.shares.reduce((x, s) => x + s.bps, 0) : 0)), 0);

  const tools = (i: number) => (
    <span className="rule-tools">
      <button className="icon-btn" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={13} /></button>
      <button className="icon-btn" title="Move down" disabled={i === draft.length - 1} onClick={() => move(i, 1)}><ArrowDown size={13} /></button>
      <button className="icon-btn" title="Remove rule" onClick={() => setDraft(draft.filter((_, k) => k !== i))}><Trash2 size={13} /></button>
    </span>
  );
  const tokenSel = (r: Rule, i: number) => (
    <select className="input" style={{ width: 104, height: 28, fontSize: 12 }} value={r.token ?? ''} onChange={(e) => set(i, { ...r, token: e.target.value || undefined })} aria-label="Token">
      <option value="">Any token</option>{snap.config.tokens.map((x) => <option key={x} value={x}>{tokenById(x).symbol} only</option>)}
    </select>
  );
  const slider = (value: number, max: number, color: string, on: (bps: number) => void) => (
    <div style={{ marginTop: 8 }}>
      <input type="range" min={0} max={Math.max(1, max)} step={0.5} value={Math.min(value, Math.max(1, max))} onChange={(e) => on(Math.round(Number(e.target.value) * 100))} style={{ accentColor: color }} aria-label="Percentage" />
      <div className="range-foot"><span>Range: 0% – {fmtPct(max)}</span><span style={{ color: 'var(--db-ink)', fontWeight: 600 }}>{fmtPct(value)} selected</span></div>
    </div>
  );

  return (
    <Shell active="/rules">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <div className="crumb-line"><Link to="/subs">Payment Links</Link> / <Link to={'/subs/' + id}>{sub.label}</Link> / Routing Rules</div>
          <h1 className="page-title">Automatic Routing Rules</h1>
        </div>
        <div className="page-actions">
          <span className={'tag ' + (allocBps <= 10000 ? 'tag-emerald' : 'tag-warn')}>Splits allocated: {fmtPct(allocBps / 100)}{allocBps < 10000 ? ' · ' + fmtPct((10000 - allocBps) / 100) + ' stays operating' : ''}</span>
          <button className="btn btn-outline" disabled={!dirty} onClick={() => setDraft(sub.rules.map((r) => structuredClone(r)))}>Reset changes</button>
          <ActionButton className="btn btn-emerald" icon={<Check size={14} />} label="Save rules to vault" disabled={!dirty || !!err || !canSave} run={async (stage) => { const r = await setRules(signer!, snap.vaultId, snap.config, sid, draft, stage); await reload(); return r; }} />
        </div>
      </div>
      {!canSave && <div className="callout callout-warning">Saving needs {sub.controller === 'Owner' ? 'the owner key ' + trunc(sub.owner) : "the vault's main key"}. You can still edit and preview.</div>}

      <div className="two-col" style={{ display: 'grid', gridTemplateColumns: 'minmax(420px, 520px) 1fr', gap: 16, alignItems: 'start' }}>
        <div className="gap3">
          {draft.length === 0 && <section className="sheet"><Empty icon={<Split {...I} size={22} />} title="No routing rules">Without rules every payment stays in the operating balance. Add a split, payout beneficiaries, a time lock or a treasury sweep.</Empty></section>}
          {draft.map((r, i) => {
            const color = r.kind === 'split' ? ('sub' in r.dest ? CHANNEL_COLOR.tax : CHANNEL_COLOR.payout) : r.kind === 'beneficiaries' ? CHANNEL_COLOR.payout : r.kind === 'timeLock' ? CHANNEL_COLOR.lock : CHANNEL_COLOR.sweep;
            if (r.kind === 'sweepOver') {
              return (
                <div className="rule-card" key={i} style={{ borderLeftColor: color }}>
                  <div className="rule-card-head" style={{ marginBottom: 8 }}>
                    <div><div className="rule-name">Treasury Overflow Sweep</div><div className="rule-desc">Runs after splits · sweeps excess above the threshold</div></div>
                    <span className="row" style={{ gap: 6 }}>{tokenSel(r, i)}{tools(i)}</span>
                  </div>
                  <div className="grid2" style={{ gap: 10 }}>
                    <label className="field"><span style={{ fontSize: 11.5, color: 'var(--db-ink-muted)' }}>Keep available up to ({sym})</span>
                      <input className="input mono" style={{ fontWeight: 600, height: 32 }} defaultValue={fmtDisplayAmount(r.threshold, 7).replace(/,/g, '') === '0.00' && r.threshold === 0n ? '0' : String(Number(r.threshold) / 1e7)} onChange={(e) => { const v = parseAmount(e.target.value); if (v !== undefined) set(i, { ...r, threshold: v }); }} /></label>
                    <label className="field"><span style={{ fontSize: 11.5, color: 'var(--db-ink-muted)' }}>Sweep excess to</span>
                      <input className="input mono" style={{ fontSize: 12, height: 32 }} placeholder="G… or C…" value={r.dest} onChange={(e) => set(i, { ...r, dest: e.target.value.trim() })} /></label>
                  </div>
                </div>
              );
            }
            const name = r.kind === 'split' ? ('sub' in r.dest ? 'Reserve Split' : 'Payout Split') : r.kind === 'beneficiaries' ? 'Payout Beneficiaries' : 'Time-Locked Savings';
            return (
              <div className="rule-card" key={i} style={{ borderLeftColor: color }}>
                <div className="rule-card-head">
                  <div style={{ minWidth: 0 }}>
                    <div className="rule-name">{name}</div>
                    <div className="rule-desc">
                      {r.kind === 'split' ? ('sub' in r.dest ? 'Routed to ' + subLabel(r.dest.sub) + ' on arrival' : 'Sent directly to ' + (r.dest.external ? trunc(r.dest.external, 4, 4) : 'an external address'))
                        : r.kind === 'beneficiaries' ? r.shares.length + ' beneficiar' + (r.shares.length === 1 ? 'y' : 'ies') + ', paid on arrival'
                        : r.releaseAt > now ? 'Locked for ' + duration(Number(r.releaseAt - now)) + ' (until ' + utc(Number(r.releaseAt) * 1000) + ')' : 'Release time is in the past'}
                      {' · '}{r.kind === 'timeLock' ? 'share of what is left after splits' : 'share of the full payment'}
                    </div>
                  </div>
                  <span className="row" style={{ gap: 6 }}>
                    {r.kind !== 'beneficiaries' && <input className="pct-box" value={toPct(r.bps)} onChange={(e) => set(i, { ...r, bps: fromPct(e.target.value) })} aria-label="Percent" />}
                    {tokenSel(r, i)}{tools(i)}
                  </span>
                </div>
                {r.kind === 'split' && (
                  <>
                    {slider(r.bps / 100, Math.max(0, (10000 - splitBpsExcept(i)) / 100), color, (bps) => set(i, { ...r, bps }))}
                    <div className="row wrap" style={{ marginTop: 8 }}>
                      <span className="faint">Send to</span>
                      <select className="input" style={{ width: 220, height: 30, fontSize: 12 }} value={'sub' in r.dest ? 'sub:' + r.dest.sub : 'ext'} onChange={(e) => set(i, { ...r, dest: e.target.value === 'ext' ? { external: '' } : { sub: BigInt(e.target.value.slice(4)) } })}>
                        {others.map((s) => <option key={String(s.id)} value={'sub:' + s.id}>{s.label} (#{String(s.id)})</option>)}<option value="ext">External address</option>
                      </select>
                      {'external' in r.dest && <input className="input mono" style={{ fontSize: 12, flex: 1, minWidth: 200, height: 30 }} placeholder="G… or C…" value={r.dest.external} onChange={(e) => set(i, { ...r, dest: { external: e.target.value.trim() } })} />}
                    </div>
                  </>
                )}
                {r.kind === 'beneficiaries' && (
                  <div className="gap3" style={{ gap: 6, marginTop: 8 }}>
                    {r.shares.map((s, k) => (
                      <div className="ben" key={k}><span className="swatch" style={{ background: color }} />
                        <input className="input mono" style={{ fontSize: 12, flex: 1, height: 30 }} placeholder="G… or C…" value={s.to} onChange={(e) => set(i, { ...r, shares: r.shares.map((x, j) => (j === k ? { ...x, to: e.target.value.trim() } : x)) })} />
                        <input className="pct-box" style={{ width: 76, height: 30 }} value={toPct(s.bps)} onChange={(e) => set(i, { ...r, shares: r.shares.map((x, j) => (j === k ? { ...x, bps: fromPct(e.target.value) } : x)) })} /><span className="faint">%</span>
                        <button className="icon-btn" onClick={() => set(i, { ...r, shares: r.shares.filter((_, j) => j !== k) })}><Trash2 size={13} /></button>
                      </div>
                    ))}
                    <button className="btn btn-outline btn-sm" style={{ alignSelf: 'flex-start' }} disabled={r.shares.length >= 8} onClick={() => set(i, { ...r, shares: [...r.shares, { to: '', bps: 500 }] })}><Plus size={13} />Add beneficiary</button>
                  </div>
                )}
                {r.kind === 'timeLock' && (
                  <>
                    {slider(r.bps / 100, 100, color, (bps) => set(i, { ...r, bps }))}
                    <div className="row wrap" style={{ marginTop: 8 }}>
                      <span className="faint">Locked until</span>
                      <input className="input" type="datetime-local" style={{ width: 220, height: 30, fontSize: 12 }} value={new Date(Number(r.releaseAt) * 1000).toISOString().slice(0, 16)} onChange={(e) => { const ms = Date.parse(e.target.value + ':00Z'); if (!Number.isNaN(ms)) set(i, { ...r, releaseAt: BigInt(Math.floor(ms / 1000)) }); }} />
                      <span className="faint">UTC</span>
                    </div>
                  </>
                )}
              </div>
            );
          })}

          {draft.some((r) => r.kind !== 'sweepOver') && (
            <div className="rule-card" style={{ borderLeftColor: 'var(--db-route-operating)', background: 'var(--db-surface-subtle)', padding: '11px 16px' }}>
              <div className="rule-card-head">
                <div><div className="rule-name" style={{ fontSize: 14 }}>Operating Balance (Automatic remainder)</div><div className="rule-desc" style={{ color: 'var(--db-ink-secondary)' }}>Stays immediately available in {sub.label}</div></div>
                <div className="mono" style={{ fontWeight: 700, fontSize: 14, color: 'var(--db-emerald)' }}>{fmtPct(Math.max(0, 10000 - allocBps) / 100)}</div>
              </div>
            </div>
          )}

          <div className="row wrap">
            <button className="btn btn-outline btn-sm" disabled={draft.length >= 8} onClick={() => add({ kind: 'split', bps: 1000, dest: others[0] ? { sub: others[0].id } : { external: '' } })}><Split size={13} />Split</button>
            <button className="btn btn-outline btn-sm" disabled={draft.length >= 8} onClick={() => add({ kind: 'beneficiaries', shares: [{ to: '', bps: 500 }] })}><Users size={13} />Beneficiaries</button>
            <button className="btn btn-outline btn-sm" disabled={draft.length >= 8} onClick={() => add({ kind: 'timeLock', bps: 2000, releaseAt: now + 86400n })}><Clock size={13} />Time lock</button>
            <button className="btn btn-outline btn-sm" disabled={draft.length >= 8} onClick={() => add({ kind: 'sweepOver', threshold: 0n, dest: '' })}><Wind size={13} />Sweep</button>
            <span className="faint">{draft.length}/8 rules</span>
          </div>
          {err && <div className="callout callout-warning">{err}</div>}
          <div className="hint">Order: splits and beneficiaries (of the full amount) → matured locks release → time locks (of what is left, in order) → operating balance → sweeps.</div>
        </div>

        <div className="flow-board" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div>
            <div className="flow-board-head" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div className="flow-board-title"><span className="led" />Live Routing Preview — Exact Vault Math</div>
              <div className="flow-board-meta">
                <span>{dirty ? 'Draft rules · ' : ''}Test amount:</span>
                <input className="mono" value={amt} onChange={(e) => setAmt(e.target.value)} placeholder={fmtDisplayAmount(refAmt)} aria-label="Test amount"
                  style={{ width: 120, padding: '4px 10px', background: '#1A261F', border: '1px solid #00D17A', color: '#fff', borderRadius: 2, fontWeight: 700 }} />
                <select value={tok} onChange={(e) => setTok(e.target.value)} style={{ background: '#1A261F', color: '#fff', border: '1px solid #25332B', borderRadius: 2, padding: '4px 6px' }}>
                  {snap.config.tokens.map((x) => <option key={x} value={x}>{tokenById(x).symbol}</option>)}
                </select>
              </div>
            </div>
            <div style={{ padding: '18px 20px 10px' }}>
              {route ? (
                <MoneyFlowScroll amount={amount} symbol={sym} decimals={t?.decimals ?? 7} sourceLabel={typed && typed > 0n ? 'Test payment' : 'Reference payment'} sourceSub={'/pay/' + trunc(sub.w, 4, 4)} segments={route.segments}
                  sweep={sweepRule && sweepRule.kind === 'sweepOver' ? 'Sweep above ' + fmtDisplayAmount(sweepRule.threshold) + ' ' + sym + ' → ' + (sweepRule.dest ? trunc(sweepRule.dest, 4, 4) : '…') + (sweptTotal > 0n ? ' (' + fmtDisplayAmount(sweptTotal) + ' now)' : '') : undefined} />
              ) : <div className="flow-empty">{err ? 'Fix the highlighted rule to see the preview.' : 'Enter an amount to see where it would go.'}</div>}
            </div>
          </div>

          {route && preview && (
            <div className="flow-board-foot">
              <div className="flow-legend" style={{ gridTemplateColumns: 'repeat(' + Math.max(1, Math.min(4, route.segments.length + route.sweeps.length)) + ',1fr)' }}>
                {[...route.segments, ...route.sweeps].map((s, i) => (
                  <div key={i}><div className="lk" style={{ color: s.channel === 'tax' ? '#E88A54' : s.channel === 'payout' ? '#6E9BFF' : s.channel === 'lock' ? '#48C0C0' : s.channel === 'sweep' ? '#B79BF0' : '#00D17A' }}>{s.label} ({fmtPct(Math.round(s.pct * 10) / 10)})</div><div className="lv">{fmtDisplayAmount(s.amount)}</div></div>
                ))}
              </div>
              <div className="flow-total">
                <span>All rules execute atomically in one ~5 second Stellar transaction.{route.released > 0n ? ' Matured locks released: ' + fmtDisplayAmount(route.released) + ' ' + sym + '.' : ''}</span>
                <span className="mono" style={{ color: '#00D17A', fontWeight: 700 }}>Total routed: {fmtDisplayAmount(routed)} {sym}{sweptTotal > 0n ? ' · swept ' + fmtDisplayAmount(sweptTotal) : ''}</span>
              </div>
              <div className="flow-total" style={{ fontSize: 11.5 }}>
                <span>Operating balance after: {fmtDisplayAmount(bal.free)} → {fmtDisplayAmount(preview.balance.free)} · Time-locked after: {fmtDisplayAmount(bal.locked.reduce((x, l) => x + l.amount, 0n))} → {fmtDisplayAmount(preview.balance.locked.reduce((x, l) => x + l.amount, 0n))}</span>
                <span>Starts from this link's live balance</span>
              </div>
            </div>
          )}
        </div>
      </div>
      <OnChainProofDrawer token={tok} subId={sid} extra={[{ k: 'Rules on-chain now', v: sub.rules.length + ' · draft ' + (dirty ? 'has unsaved changes' : 'matches') }]} />
    </Shell>
  );
}
