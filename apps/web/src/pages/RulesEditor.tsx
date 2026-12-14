import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { StrKey } from '@stellar/stellar-sdk';
import { previewDeposit, type Rule } from '@doorbell/sdk';
import { ArrowDown, ArrowUp, Clock, Lock, Plus, Split, Trash2, Users, Wind } from 'lucide-react';
import { useApp, useOrgData } from '../state.tsx';
import { ActionButton, Empty, I, Loading, PageHead, RULE_COLORS, Shell } from '../ui.tsx';
import { useSubLabel } from './Overview.tsx';
import { setRules } from '../lib/vault.ts';
import { TOKENS, tokenById } from '../lib/net.ts';
import { duration, fmtAmount, parseAmount, trunc, utc } from '../lib/format.ts';

const toPct = (bps: number) => String(bps / 100);
const fromPct = (s: string) => Math.round(Number(s || '0') * 100);
const isAddr = (a: string) => StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a);

/** Client-side mirror of rules::validate, for instant feedback (the contract re-checks). */
export function checkRules(rules: Rule[], selfId: bigint, subIds: bigint[], now: bigint): string | undefined {
  if (rules.length > 8) return 'At most 8 rules';
  let routes = 0;
  for (const r of rules) {
    if (r.kind === 'split') {
      if (r.bps < 0 || r.bps > 10000) return 'Percentages must be 0 to 100';
      if ('sub' in r.dest && (r.dest.sub === selfId || !subIds.includes(r.dest.sub))) return 'Pick another existing sub-account as the split destination';
      if ('external' in r.dest && !isAddr(r.dest.external)) return 'Split destination must be a G… or C… address';
      routes++;
    } else if (r.kind === 'beneficiaries') {
      if (!r.shares.length || r.shares.length > 8) return 'A beneficiaries rule needs 1 to 8 shares';
      if (r.shares.some((s) => !isAddr(s.to))) return 'Every beneficiary needs a G… or C… address';
      routes += r.shares.length;
    } else if (r.kind === 'timeLock') {
      if (r.releaseAt <= now) return 'Lock release time must be in the future (ledger time ' + utc(Number(now) * 1000) + ')';
    } else if (r.kind === 'sweepOver') {
      if (r.threshold < 0n) return 'Sweep threshold must not be negative';
      if (!isAddr(r.dest)) return 'Sweep destination must be a G… or C… address';
      routes++;
    }
  }
  if (routes > 16) return 'At most 16 payout routes';
  const splitBps = (r: Rule) => (r.kind === 'split' ? r.bps : r.kind === 'beneficiaries' ? r.shares.reduce((a, s) => a + s.bps, 0) : 0);
  const any = rules.filter((r) => !r.token).reduce((a, r) => a + splitBps(r), 0);
  for (const t of TOKENS) {
    const sum = any + rules.filter((r) => r.token === t.id).reduce((a, r) => a + splitBps(r), 0);
    if (sum > 10000) return 'Splits and beneficiaries for ' + t.symbol + ' add up to ' + sum / 100 + '% (max 100%)';
  }
  return undefined;
}

function TokenSel({ v, on }: { v?: string; on(t?: string): void }) {
  return <select className="input sm" style={{ width: 130 }} value={v ?? ''} onChange={(e) => on(e.target.value || undefined)}><option value="">Any token</option>{TOKENS.map((t) => <option key={t.id} value={t.id}>{t.symbol} only</option>)}</select>;
}

export default function RulesEditor() {
  const { id } = useParams();
  const sid = BigInt(id ?? '0');
  const { signer } = useApp();
  const { snap, act, reload } = useOrgData();
  const subLabel = useSubLabel();
  const sub = snap?.subs.find((s) => s.id === sid);
  const [draft, setDraft] = useState<Rule[]>();
  const [tok, setTok] = useState(TOKENS[0].id);
  const [amt, setAmt] = useState('');
  useEffect(() => { if (sub && !draft) setDraft(sub.rules.map((r) => structuredClone(r))); }, [sub, draft]);
  // Start the preview from the sub-account's latest real payment, if there is one.
  useEffect(() => {
    if (!act || amt) return;
    const last = [...act.vault].reverse().find((e) => e.ev.name === 'credited' && BigInt(e.ev.fields.subId as bigint) === sid);
    if (last) { setTok(String(last.ev.fields.token)); setAmt(fmtAmount(BigInt(last.ev.fields.amount as bigint), 7, 0).replace(/,/g, '')); }
  }, [act, sid, amt]);
  const now = snap?.ledgerTime ?? 0n;
  const others = (snap?.subs ?? []).filter((s) => s.id !== sid);
  const err = draft && snap ? checkRules(draft, sid, snap.subs.map((s) => s.id), now) : undefined;
  const amount = parseAmount(amt);
  const bal = snap?.balances[String(sid)]?.[tok] ?? { free: 0n, locked: [] };
  const preview = useMemo(() => (draft && amount && !err ? previewDeposit(draft, tok, amount, bal, now) : undefined), [draft, amount, tok, bal, now, err]);
  if (!snap || !draft) return <Shell active="/subs" crumbs={<b>Rules</b>}><Loading /></Shell>;
  if (!sub) return <Shell active="/subs" crumbs={<b>Rules</b>}><Empty title="No such sub-account" /></Shell>;

  const canSave = sub.controller === 'Owner' ? signer?.address === sub.owner : signer?.address === snap.guardian?.primary;
  const set = (i: number, r: Rule) => setDraft(draft.map((x, k) => (k === i ? r : x)));
  const move = (i: number, d: number) => { const n = [...draft]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setDraft(n); };
  const add = (r: Rule) => setDraft([...draft, r]);
  const dirty = JSON.stringify(draft, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)) !== JSON.stringify(sub.rules, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  const shareColor = (i: number) => RULE_COLORS.shares[i % 3];

  const legColor = (l: NonNullable<typeof preview>['legs'][number]) =>
    l.kind === 'split' ? ('sub' in l.dest ? RULE_COLORS.save : RULE_COLORS.split) : l.kind === 'share' ? RULE_COLORS.shares[1] : l.kind === 'lock' ? RULE_COLORS.lock : l.kind === 'sweep' ? RULE_COLORS.sweep : l.kind === 'keep' ? RULE_COLORS.keep : 'var(--line-300)';
  const legLabel = (l: NonNullable<typeof preview>['legs'][number]) => {
    switch (l.kind) {
      case 'split': return 'Split to ' + ('sub' in l.dest ? subLabel(l.dest.sub) : trunc(l.dest.external));
      case 'share': return 'Beneficiary ' + trunc(l.to);
      case 'release': return 'Matured locks released to free';
      case 'lock': return 'Locked until ' + utc(Number(l.releaseAt) * 1000) + (l.merged ? ' (joins an existing tranche)' : '');
      case 'lockSkipped': return 'Lock skipped: 16 tranches already';
      case 'keep': return 'Kept as free balance';
      case 'sweep': return 'Swept above threshold to ' + trunc(l.to);
    }
  };
  const flowLegs = preview ? preview.legs.filter((l) => l.kind !== 'release' && l.kind !== 'lockSkipped') : [];
  const swept = preview ? preview.legs.filter((l) => l.kind === 'sweep').reduce((a, l) => a + (l as { amount: bigint }).amount, 0n) : 0n;
  const barTotal = amount && amount > 0n ? amount + (swept > (preview?.applied.kept ?? 0n) ? swept - (preview?.applied.kept ?? 0n) : 0n) : 1n;

  return (
    <Shell active="/subs" crumbs={<><Link to="/subs">Sub-accounts</Link><span>/</span><Link to={'/subs/' + id}>{sub.label}</Link><span>/</span><b>Rules</b></>}>
      <PageHead title="Rules editor" sub={<>{sub.label} · {sub.controller === 'Owner' ? 'the owner' : 'the guardian (admin)'} signs changes · {draft.length}/8 rules</>}
        actions={<span className="row"><button className="btn btn-secondary" disabled={!dirty} onClick={() => setDraft(sub.rules.map((r) => structuredClone(r)))}>Discard</button>
          <ActionButton label="Save rules on-chain" disabled={!dirty || !!err || !canSave} run={async (stage) => { const r = await setRules(signer!, snap.vaultId, snap.config, sid, draft, stage); await reload(); return r; }} /></span>} />
      {!canSave && <div className="callout callout-warning" style={{ marginBottom: 16 }}>Saving needs {sub.controller === 'Owner' ? 'the owner key ' + trunc(sub.owner) : 'the guardian primary key'}. You can still edit and preview.</div>}
      <div className="re-grid">
        <div className="gap3">
          {draft.length === 0 && <div className="card"><Empty icon={<Split {...I} size={22} />} title="No rules">Without rules every payment stays as free balance. Add a split, beneficiaries, a time lock or a sweep.</Empty></div>}
          {draft.map((r, i) => (
            <div className="card" key={i}>
              <div className="rule-head">
                <span className="rule-ic">{r.kind === 'split' ? <Split {...I} /> : r.kind === 'beneficiaries' ? <Users {...I} /> : r.kind === 'timeLock' ? <Lock {...I} /> : <Wind {...I} />}</span>
                <div className="stack"><b>{r.kind === 'split' ? 'Split' : r.kind === 'beneficiaries' ? 'Beneficiaries' : r.kind === 'timeLock' ? 'Time lock' : 'Sweep over threshold'}</b>
                  <span>{r.kind === 'split' || r.kind === 'beneficiaries' ? 'Share of the full payment, taken first' : r.kind === 'timeLock' ? 'Share of what is left after splits and earlier locks' : 'Runs last: free balance above the threshold leaves'}</span></div>
                <span className="spacer" />
                <TokenSel v={r.token} on={(t) => set(i, { ...r, token: t })} />
                <button className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp {...I} size={14} /></button>
                <button className="icon-btn" disabled={i === draft.length - 1} onClick={() => move(i, 1)}><ArrowDown {...I} size={14} /></button>
                <button className="icon-btn" onClick={() => setDraft(draft.filter((_, k) => k !== i))}><Trash2 {...I} size={14} /></button>
              </div>
              <div className="rule-body">
                {r.kind === 'split' && (
                  <div className="row wrap">
                    <input className="input pct num" value={toPct(r.bps)} onChange={(e) => set(i, { ...r, bps: fromPct(e.target.value) })} /><span className="faint">% to</span>
                    <select className="input sm" style={{ width: 200 }} value={'sub' in r.dest ? 'sub:' + r.dest.sub : 'ext'} onChange={(e) => set(i, { ...r, dest: e.target.value === 'ext' ? { external: '' } : { sub: BigInt(e.target.value.slice(4)) } })}>
                      {others.map((s) => <option key={String(s.id)} value={'sub:' + s.id}>{s.label} (#{String(s.id)})</option>)}<option value="ext">External address</option>
                    </select>
                    {'external' in r.dest && <input className="input sm mono" style={{ fontSize: 12, flex: 1, minWidth: 220 }} placeholder="G… or C…" value={r.dest.external} onChange={(e) => set(i, { ...r, dest: { external: e.target.value.trim() } })} />}
                  </div>
                )}
                {r.kind === 'beneficiaries' && (
                  <div className="gap3" style={{ gap: 6 }}>
                    {r.shares.map((s, k) => (
                      <div className="ben" key={k}><span className="sw" style={{ background: shareColor(k), width: 10, height: 10, borderRadius: 3 }} />
                        <input className="input sm mono" style={{ fontSize: 12, flex: 1 }} placeholder="G… or C…" value={s.to} onChange={(e) => set(i, { ...r, shares: r.shares.map((x, j) => (j === k ? { ...x, to: e.target.value.trim() } : x)) })} />
                        <input className="input pct num" value={toPct(s.bps)} onChange={(e) => set(i, { ...r, shares: r.shares.map((x, j) => (j === k ? { ...x, bps: fromPct(e.target.value) } : x)) })} /><span className="faint">%</span>
                        <button className="icon-btn" onClick={() => set(i, { ...r, shares: r.shares.filter((_, j) => j !== k) })}><Trash2 {...I} size={14} /></button>
                      </div>
                    ))}
                    <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'flex-start' }} disabled={r.shares.length >= 8} onClick={() => set(i, { ...r, shares: [...r.shares, { to: '', bps: 0 }] })}><Plus {...I} size={14} />Add beneficiary</button>
                  </div>
                )}
                {r.kind === 'timeLock' && (
                  <div className="row wrap">
                    <input className="input pct num" value={toPct(r.bps)} onChange={(e) => set(i, { ...r, bps: fromPct(e.target.value) })} /><span className="faint">% until</span>
                    <input className="input sm" type="datetime-local" style={{ width: 230 }} value={new Date(Number(r.releaseAt) * 1000).toISOString().slice(0, 16)} onChange={(e) => { const ms = Date.parse(e.target.value + ':00Z'); if (!Number.isNaN(ms)) set(i, { ...r, releaseAt: BigInt(Math.floor(ms / 1000)) }); }} />
                    <span className="faint">UTC · {r.releaseAt > now ? 'in ' + duration(Number(r.releaseAt - now)) : 'in the past'}</span>
                  </div>
                )}
                {r.kind === 'sweepOver' && (
                  <div className="row wrap">
                    <span className="faint">Keep at most</span><input className="input sm num" style={{ width: 140 }} defaultValue={fmtAmount(r.threshold, 7, 0).replace(/,/g, '')} onChange={(e) => { const v = parseAmount(e.target.value); if (v !== undefined) set(i, { ...r, threshold: v }); }} />
                    <span className="faint">free, send the rest to</span>
                    <input className="input sm mono" style={{ fontSize: 12, flex: 1, minWidth: 220 }} placeholder="G… or C…" value={r.dest} onChange={(e) => set(i, { ...r, dest: e.target.value.trim() })} />
                  </div>
                )}
              </div>
            </div>
          ))}
          <div className="row wrap">
            <button className="btn btn-secondary btn-sm" disabled={draft.length >= 8} onClick={() => add({ kind: 'split', bps: 1000, dest: others[0] ? { sub: others[0].id } : { external: '' } })}><Split {...I} size={14} />Split</button>
            <button className="btn btn-secondary btn-sm" disabled={draft.length >= 8} onClick={() => add({ kind: 'beneficiaries', shares: [{ to: '', bps: 500 }] })}><Users {...I} size={14} />Beneficiaries</button>
            <button className="btn btn-secondary btn-sm" disabled={draft.length >= 8} onClick={() => add({ kind: 'timeLock', bps: 2000, releaseAt: now + 86400n })}><Clock {...I} size={14} />Time lock</button>
            <button className="btn btn-secondary btn-sm" disabled={draft.length >= 8} onClick={() => add({ kind: 'sweepOver', threshold: 0n, dest: '' })}><Wind {...I} size={14} />Sweep</button>
          </div>
          {err && <div className="callout callout-warning">{err}</div>}
        </div>

        <div className="card preview">
          <div className="card-head"><h3>Live preview</h3><span className="sub">same math as the contract</span></div>
          <div className="card-pad">
            <div className="row" style={{ gap: 8 }}>
              <input className="input big" style={{ flex: 1 }} placeholder="Payment amount" value={amt} onChange={(e) => setAmt(e.target.value)} />
              <select className="input" style={{ width: 100, height: 48 }} value={tok} onChange={(e) => setTok(e.target.value)}>{TOKENS.map((t) => <option key={t.id} value={t.id}>{t.symbol}</option>)}</select>
            </div>
            <div className="order" style={{ marginTop: 10 }}><b>Order:</b> splits and beneficiaries (of the full amount) → matured locks release → time locks (of what is left, in order) → free balance → sweeps</div>
            {!preview ? <div className="hint" style={{ marginTop: 16 }}>{err ? 'Fix the rule above to see the preview.' : 'Enter an amount to see where it would go.'}</div> : (
              <>
                <div className="segbar big" style={{ marginTop: 16 }}>
                  {flowLegs.map((l, k) => <span key={k} title={legLabel(l)} style={{ width: Number(((l as { amount: bigint }).amount * 10000n) / barTotal) / 100 + '%', background: legColor(l) }} />)}
                </div>
                <div className="flows">
                  {preview.legs.map((l, k) => {
                    const a = 'amount' in l ? l.amount : 0n;
                    return (
                      <div key={k}>
                        <div className="fr-top"><span className="row" style={{ gap: 8 }}><span className="sw" style={{ background: legColor(l), width: 10, height: 10 }} /><b>{legLabel(l)}</b></span><span className="num">{fmtAmount(a, tokenById(tok).decimals)} {tokenById(tok).symbol}</span></div>
                        <div className="fr-bar"><span style={{ width: Math.min(100, Number((a * 10000n) / barTotal) / 100) + '%', background: legColor(l) }} /></div>
                      </div>
                    );
                  })}
                </div>
                <div className="tx-sum gap3" style={{ gap: 6 }}>
                  <div className="kv" style={{ padding: '4px 0' }}><span className="k">Free balance after</span><span className="num">{fmtAmount(bal.free)} → {fmtAmount(preview.balance.free)}</span></div>
                  <div className="kv" style={{ padding: '4px 0' }}><span className="k">Locked after</span><span className="num">{fmtAmount(bal.locked.reduce((x, t) => x + t.amount, 0n))} → {fmtAmount(preview.balance.locked.reduce((x, t) => x + t.amount, 0n))}</span></div>
                  <span className="hint">Starts from this sub-account's on-chain balance and ledger time ({utc(Number(now) * 1000)}). External payouts to an account that cannot hold {tokenById(tok).symbol} become claims on-chain. The SDK's previewDeposit is tested against golden vectors produced by the contract's own engine.</span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </Shell>
  );
}
