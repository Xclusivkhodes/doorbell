import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Chain, Keeper } from '@doorbell/sdk';
import { AlertTriangle, ArrowRight, DoorOpen, Plus } from 'lucide-react';
import { useApp, useAsync, useOrgData } from '../state.tsx';
import { ActionButton, Empty, I, Loading, PageHead, Shell, TxLink } from '../ui.tsx';
import { MoneyFlowScroll } from '../components/MoneyFlow.tsx';
import { OnChainProofDrawer } from '../components/OnChainProofDrawer.tsx';
import { buildItems } from '../lib/activity.ts';
import { plainTitle } from '../components/Timeline.tsx';
import { QUARANTINE_REASONS, dropQuarantined, keeperHealth, readQuarantine, releaseQuarantined } from '../lib/vault.ts';
import { NET, tokenById, tokenLabel } from '../lib/net.ts';
import { ago, duration, fmtAmount, fmtDisplayAmount, parseAmount, trunc } from '../lib/format.ts';
import { previewFor, referenceAmount, segmentsOf } from '../lib/routing.ts';

export function useSubLabel() {
  const { snap } = useOrgData();
  return useMemo(() => {
    const m = new Map((snap?.subs ?? []).map((s) => [String(s.id), s.label]));
    return (id: bigint) => (id === 0n ? 'House account' : m.get(String(id)) ?? 'Payment link #' + id);
  }, [snap]);
}

export default function Overview() {
  const { org, signer } = useApp();
  const { snap, act, error, reload } = useOrgData();
  const [tokChoice, setTok] = useState<string>();
  const [flowChoice, setFlowChoice] = useState<string>();
  const subLabel = useSubLabel();
  const quarantine = useAsync(async () => (snap && act ? readQuarantine(snap.vaultId, act) : []), [snap?.readAt, act]);
  if (error && !snap) return <Shell active="/overview"><div className="callout callout-warning">Could not read the vault: {error}</div></Shell>;
  if (!snap) return <Shell active="/overview"><Loading /></Shell>;

  const tokens = [...snap.config.tokens].sort((a, b) => (tokenById(a).symbol === 'XLM' ? -1 : tokenById(b).symbol === 'XLM' ? 1 : 0));
  const tok = tokChoice && tokens.includes(tokChoice) ? tokChoice : tokens[0];
  const t = tokenById(tok);
  const free = snap.subs.reduce((a, s) => a + (snap.balances[String(s.id)]?.[tok]?.free ?? 0n), 0n);
  const locked = snap.subs.reduce((a, s) => a + (snap.balances[String(s.id)]?.[tok]?.locked.reduce((x, l) => x + l.amount, 0n) ?? 0n), 0n);
  const lia = snap.liabilities[tok] ?? 0n;
  const slack = snap.slack[tok] ?? 0n;
  const claims = lia - free - locked;
  const total = lia > claims && claims > 0n ? lia : free + locked;
  const kh = act ? keeperHealth(snap.config, act) : undefined;
  const items = act ? buildItems(act, snap.config.cursor, subLabel) : [];
  const isKeeper = signer?.keypair && snap.config.keepers.includes(signer.address);
  const g = snap.guardian;
  const isPrimary = g && signer?.address === g.primary;
  const now = Number(snap.ledgerTime);

  // next unlock across all links
  const nextUnlock = snap.subs.flatMap((s) => (snap.balances[String(s.id)]?.[tok]?.locked ?? []).map((l) => l)).filter((l) => Number(l.releaseAt) > now).sort((a, b) => Number(a.releaseAt - b.releaseAt))[0];

  // received in the last 24h (real credited events)
  const dayAgo = Date.now() - 86400_000;
  const receivedToday = act ? act.vault.filter((e) => e.ev.name === 'credited' && String(e.ev.fields.token) === tok && e.closedAt >= dayAgo).reduce((a, e) => a + BigInt(e.ev.fields.amount as bigint), 0n) : undefined;

  const flowSub = snap.subs.find((s) => String(s.id) === flowChoice) ?? snap.subs.find((s) => s.rules.some((r) => r.token === undefined || r.token === tok)) ?? snap.subs[0];
  const refAmt = referenceAmount(t.decimals);
  const flow = flowSub ? segmentsOf(previewFor(flowSub.rules, tok, refAmt, snap.balances[String(flowSub.id)]?.[tok], snap.ledgerTime), flowSub.rules, refAmt, snap.ledgerTime, subLabel) : undefined;
  const sweepRule = flowSub?.rules.find((r) => r.kind === 'sweepOver' && (r.token === undefined || r.token === tok));
  const qItems = quarantine.data ?? [];
  const shortfalls = Object.entries(snap.slack).filter(([, v]) => v < 0n);

  const legsSummary = (it: (typeof items)[number]) => {
    if (it.legs && it.legs.length && it.token) {
      const names: Record<string, string> = { 'To other sub-accounts': 'to other links', 'Paid out to beneficiaries / sweeps': 'paid out or swept', 'Held as claims (recipient could not receive)': 'held to claim', 'Time-locked': 'time-locked', 'Kept as free balance': 'operating' };
      return it.legs.map((l) => fmtDisplayAmount(l.amount) + ' ' + (names[l.label] ?? l.label)).join(' · ');
    }
    return it.detail?.replace(/ · event .*$/, '').replace(/sub-account/g, 'payment link') ?? '—';
  };

  return (
    <Shell active="/overview">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Vault Overview</h1>
          <p className="page-sub">{org?.name} · {snap.subs.length} payment link{snap.subs.length === 1 ? '' : 's'} automatically routing incoming funds</p>
        </div>
        <div className="page-actions">
          <div className="seg">{tokens.map((x) => <span key={x} className={x === tok ? 'on' : ''} style={{ cursor: 'pointer' }} onClick={() => setTok(x)}>{tokenLabel(x, tokens)}</span>)}</div>
          {flowSub && <Link className="btn btn-outline" to={'/subs/' + flowSub.id + '/rules'}>Edit Routing Rules</Link>}
          <Link className="btn btn-emerald" to="/subs?new=1"><Plus {...I} />New Payment Link</Link>
        </div>
      </div>

      {(shortfalls.length > 0 || qItems.length > 0) && (
        <div className="callout callout-danger"><AlertTriangle {...I} /><span>
          <b>Action needed:</b>{' '}
          {shortfalls.map(([tk, v]) => 'Vault top-up required (' + fmtDisplayAmount(-v) + ' ' + tokenById(tk).symbol + '). ').join('')}
          {qItems.length > 0 && qItems.length + ' held-aside payment' + (qItems.length === 1 ? '' : 's') + ' need' + (qItems.length === 1 ? 's' : '') + ' a decision.'}
        </span></div>
      )}

      <section className="metric-strip" style={{ gridTemplateColumns: '1.25fr 1fr 1fr 1.05fr' }}>
        <div className="metric-cell">
          <div className="metric-label"><span>Total Vault Balance</span>{slack < 0n ? <span className="tag tag-warn" style={{ fontSize: 11, padding: '1px 6px' }}>Top-up needed</span> : <span className="tag tag-emerald" style={{ fontSize: 11, padding: '1px 6px' }}>{t.symbol} fully backed</span>}</div>
          <div className="metric-value">{fmtDisplayAmount(total, t.decimals)}<span className="unit">{t.symbol}</span></div>
          <div className="metric-foot">Across {snap.subs.length} payment link{snap.subs.length === 1 ? '' : 's'}{receivedToday !== undefined ? ' · +' + fmtDisplayAmount(receivedToday) + ' in the last 24h' : ''}</div>
        </div>
        <div className="metric-cell">
          <div className="metric-label"><span>Available Now</span></div>
          <div className="metric-value">{fmtDisplayAmount(free, t.decimals)}<span className="unit">{t.symbol}</span></div>
          <div className="metric-foot">Ready for withdrawal or treasury sweep</div>
        </div>
        <div className="metric-cell">
          <div className="metric-label"><span>Time-Locked Savings</span><span className="swatch" style={{ background: 'var(--db-route-lock)' }} /></div>
          <div className="metric-value">{fmtDisplayAmount(locked, t.decimals)}<span className="unit">{t.symbol}</span></div>
          <div className="metric-foot">{nextUnlock ? 'Next unlock: ' + fmtDisplayAmount(nextUnlock.amount) + ' in ' + duration(Number(nextUnlock.releaseAt) - now) : 'Nothing time-locked'}</div>
        </div>
        <div className="metric-cell">
          <div className="metric-label"><span>Auto-Router &amp; Security</span><span className={'led' + (kh?.pending.length ? ' warn' : ' dark')} /></div>
          <div className="metric-value" style={{ fontSize: 20, marginTop: 4 }}>{!kh ? 'Reading…' : kh.pending.length ? kh.pending.length + ' queued' : 'Live · 0 queued'}</div>
          <div className="metric-foot">{g ? 'Quantum-safe backup key active (' + duration(Number(g.delay)) + ' delay)' : 'Backup guardian not readable'}{claims > 0n ? ' · ' + fmtDisplayAmount(claims) + ' held for claims' : ''}</div>
        </div>
      </section>

      <section className="flow-board">
        <div className="flow-board-head" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div className="flow-board-title">
            <span className="led" />
            <span>Active Money-Routing Flow{flowSub ? ' · ' + flowSub.label : ''}</span>
          </div>
          <div className="flow-board-meta">
            {snap.subs.length > 1 && (
              <select value={flowSub ? String(flowSub.id) : ''} onChange={(e) => setFlowChoice(e.target.value)} aria-label="Payment link to preview"
                style={{ background: '#141C17', color: '#fff', border: '1px solid #25332B', borderRadius: 2, fontSize: 12, padding: '3px 6px' }}>
                {snap.subs.map((s) => <option key={String(s.id)} value={String(s.id)}>{s.label}</option>)}
              </select>
            )}
            {flowSub && <span>Every {fmtDisplayAmount(refAmt)} {t.symbol} paid through this link splits automatically</span>}
            {flowSub && <Link to={'/subs/' + flowSub.id + '/rules'} style={{ color: '#00D17A', fontWeight: 600 }}>Customize rules →</Link>}
          </div>
        </div>
        <div style={{ padding: '8px 18px 8px' }}>
          {flowSub && flow ? (
            <MoneyFlowScroll compact amount={refAmt} symbol={t.symbol} decimals={t.decimals} sourceLabel="Client pays link" sourceSub={'/pay/' + trunc(flowSub.w, 4, 4)} segments={flow.segments}
              sweep={sweepRule && sweepRule.kind === 'sweepOver' ? 'Sweep above ' + fmtDisplayAmount(sweepRule.threshold) + ' ' + t.symbol + ' → ' + trunc(sweepRule.dest, 4, 4) : undefined} />
          ) : (
            <div className="flow-empty">This vault has no payment links yet. <Link to="/subs?new=1" style={{ color: '#00D17A' }}>Create the first payment link</Link> to see how its payments route.</div>
          )}
        </div>
      </section>

      {(qItems.length > 0 || shortfalls.length > 0) && (
        <QuarantineCard items={qItems} canAct={!!isPrimary} subLabel={subLabel} shortfalls={shortfalls} vaultId={snap.vaultId}
          onRelease={(q, amount, stage) => releaseQuarantined(signer!, snap.vaultId, snap.config, q.eventId, amount, stage).then(async (r) => (await reload(), r))}
          onDrop={(q, stage) => dropQuarantined(signer!, snap.vaultId, snap.config, q.eventId, stage).then(async (r) => (await reload(), r))}
          room={(token) => snap.slack[token]} />
      )}

      {isKeeper && kh && kh.pending.length > 0 && (
        <div className="sheet sheet-body row wrap">
          <span>{kh.pending.length} direct transfer{kh.pending.length === 1 ? '' : 's'} waiting for the auto-router.</span>
          <ActionButton className="btn btn-outline btn-sm" label="Run the auto-router once from this tab" run={async (stage) => {
            stage('Crediting');
            const k = new Keeper({ chain: new Chain(signer!.keypair!, { rpcUrl: NET.rpcUrl }), vaultId: snap.vaultId, floorLedger: org?.deployLedger ?? act!.fromLedger });
            const r = await k.tick();
            await reload();
            return r.txs.map((x) => ({ hash: x.hash, ledger: x.ledger }));
          }} />
        </div>
      )}

      <section className="sheet">
        <div className="sheet-head" style={{ padding: '11px 16px' }}>
          <div className="row" style={{ gap: 10 }}>
            <span className="sheet-title">Recent Routed Activity</span>
            <span className="sheet-meta">Plain-English summary of settled payments and splits</span>
          </div>
          <Link to="/activity" className="row" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--db-emerald)' }}>View all activity <ArrowRight size={12} /></Link>
        </div>
        {!act ? <Loading what="Reading events" /> : items.length === 0 ? (
          <Empty icon={<DoorOpen {...I} size={22} />} title="No activity yet">Payments, rule runs and withdrawals will appear here, each linked to Stellar Expert.</Empty>
        ) : (
          <table className="ledger-table" style={{ fontSize: 12.5 }}>
            <thead><tr><th style={{ width: '24%' }}>Event</th><th style={{ width: '16%' }}>Payment Link</th><th>Automatic Routing Breakdown</th><th style={{ width: '11%' }}>When</th><th className="r" style={{ width: '14%' }}>Amount</th><th className="r" style={{ width: '10%' }}>Proof</th></tr></thead>
            <tbody>{items.slice(0, 7).map((it) => (
              <tr key={it.key}>
                <td style={{ paddingTop: 9, paddingBottom: 9, fontWeight: 600 }}>{plainTitle(it)}</td>
                <td>{it.subIds.length ? <span className="tag" style={{ fontSize: 11.5 }}>{subLabel(it.subIds[0])}</span> : <span className="faint">—</span>}</td>
                <td style={{ color: 'var(--db-ink-secondary)' }}>{legsSummary(it)}</td>
                <td style={{ color: 'var(--db-ink-muted)' }}>{ago(it.closedAt)}</td>
                <td className="r mono" style={{ fontWeight: 600, color: it.sign === 1 ? 'var(--db-emerald)' : 'var(--db-ink)' }}>{it.amount !== undefined && it.token ? <>{it.sign === 1 ? '+' : it.sign === -1 ? '−' : ''}{fmtDisplayAmount(it.amount)} <span style={{ color: 'var(--db-ink-muted)', fontWeight: 400 }}>{tokenById(it.token).symbol}</span></> : ''}</td>
                <td className="r"><TxLink hash={it.txHash} label="Explorer" /></td>
              </tr>))}
            </tbody>
          </table>
        )}
      </section>

      <OnChainProofDrawer token={tok} />
    </Shell>
  );
}

type QItem = Awaited<ReturnType<typeof readQuarantine>>[number];
type Sent = Awaited<ReturnType<typeof releaseQuarantined>>;

/** Payments the auto-router moved past without crediting. Only the vault admin (guardian main key) can release or drop them. */
function QuarantineCard({ items, canAct, subLabel, shortfalls, vaultId, onRelease, onDrop, room }: {
  items: QItem[]; canAct: boolean; subLabel: (id: bigint) => string; shortfalls: [string, bigint][]; vaultId: string;
  onRelease: (q: QItem, amount: bigint, stage: (s: string) => void) => Promise<Sent>; onDrop: (q: QItem, stage: (s: string) => void) => Promise<Sent>;
  room: (token: string) => bigint | undefined;
}) {
  const [amt, setAmt] = useState<Record<string, string>>({});
  return (
    <section className="sheet">
      <div className="sheet-head"><span className="row"><AlertTriangle {...I} /><span className="sheet-title">Held-aside payments</span></span><span className="spacer" />
        <span className="tag tag-warn">{items.length} need a decision</span>
      </div>
      <div className="sheet-body">
        {shortfalls.map(([tk, v]) => (
          <div key={tk} className="callout callout-danger" style={{ marginBottom: 10 }}>The vault holds {fmtDisplayAmount(-v)} {tokenById(tk).symbol} less than it owes its payment links. This happens when an asset issuer claws back funds that were already credited. Top the vault up with a plain transfer to its contract address (see On-chain proof below) to restore it.</div>
        ))}
        {items.length > 0 && <div className="hint" style={{ marginBottom: 6 }}>When a payment can't be credited (for example the issuer clawed it back before the auto-router got to it), it is held aside on-chain so later payments keep flowing. The vault admin can release it (fully or partly) or drop it.</div>}
        {items.map((q) => {
          const t = tokenById(q.token);
          const key = String(q.eventId);
          const fits = room(q.token);
          const suggested = fits !== undefined ? (fits < 0n ? 0n : fits < q.amount ? fits : q.amount) : q.amount;
          const typed = amt[key] ?? fmtAmount(suggested, t.decimals, t.decimals).replace(/,/g, '');
          const parsed = (() => { try { return parseAmount(typed, t.decimals); } catch { return undefined; } })();
          return (
            <div key={key} style={{ borderTop: '1px solid var(--db-border)', padding: '10px 0' }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <b>{fmtDisplayAmount(q.amount, t.decimals)} {t.symbol} · {subLabel(q.subId)}</b>
                <span className="faint">{ago(q.closedAt)}</span>
              </div>
              <div className="hint">{QUARANTINE_REASONS[q.reason] ?? 'The vault rejected crediting it (reason #' + q.reason + ')'}</div>
              <div className="row wrap" style={{ gap: 10, fontSize: 12 }}>
                {q.paymentTx && <TxLink hash={q.paymentTx} label="payment" />}<TxLink hash={q.quarantineTx} label="hold record" />
                <span className="faint">Room to credit now: {fits === undefined ? '…' : fmtDisplayAmount(fits < 0n ? 0n : fits, t.decimals)} {t.symbol}</span>
              </div>
              {canAct ? (
                <div className="row wrap" style={{ gap: 8, marginTop: 8, alignItems: 'flex-start' }}>
                  <input className="input" style={{ width: 110 }} value={typed} onChange={(e) => setAmt({ ...amt, [key]: e.target.value })} aria-label="Amount to release" />
                  <ActionButton className="btn btn-primary btn-sm" label="Release" disabled={!parsed || parsed <= 0n || parsed > q.amount} run={(stage) => onRelease(q, parsed!, stage)} />
                  <ActionButton className="btn btn-outline btn-sm" label="Drop" run={(stage) => onDrop(q, stage)} />
                </div>
              ) : <div className="hint" style={{ marginTop: 6 }}>Connect the vault's main key to release or drop it.</div>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
