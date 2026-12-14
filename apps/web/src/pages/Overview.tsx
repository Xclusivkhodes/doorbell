import { useMemo, useState } from 'react';
import { KEEPER_WORKFLOW_URL, LIVE_VAULT } from '../lib/live.ts';
import { Link } from 'react-router-dom';
import { Chain, Keeper, toHex } from '@doorbell/sdk';
import { Activity as ActIcon, AlertTriangle, ArrowRight, DoorOpen, Plus, Server, ShieldCheck } from 'lucide-react';
import { useApp, useAsync, useOrgData } from '../state.tsx';
import { ActionButton, Addr, Empty, I, Loading, PageHead, Shell, TxLink } from '../ui.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { buildItems } from '../lib/activity.ts';
import { QUARANTINE_REASONS, dropQuarantined, keeperHealth, readQuarantine, releaseQuarantined, tokenBalance } from '../lib/vault.ts';
import { NET, TOKENS, tokenById } from '../lib/net.ts';
import { ago, duration, fmtAmount, parseAmount, trunc } from '../lib/format.ts';
import { fingerprint } from '../lib/recovery.ts';

export function useSubLabel() {
  const { snap } = useOrgData();
  return useMemo(() => {
    const m = new Map((snap?.subs ?? []).map((s) => [String(s.id), s.label]));
    return (id: bigint) => (id === 0n ? 'House account' : m.get(String(id)) ?? 'Sub #' + id);
  }, [snap]);
}

export default function Overview() {
  const { org, signer } = useApp();
  const { snap, act, error, reload } = useOrgData();
  const [tok, setTok] = useState(TOKENS[0].id);
  const subLabel = useSubLabel();
  const quarantine = useAsync(async () => (snap && act ? readQuarantine(snap.vaultId, act) : []), [snap?.readAt, act]);
  const keepers = useAsync(async () => (snap ? Promise.all(snap.config.keepers.map(async (k) => ({ k, xlm: await tokenBalance(TOKENS[0].id, k) }))) : []), [snap?.readAt]);
  if (error && !snap) return <Shell active="/overview" crumbs={<b>Overview</b>}><div className="callout callout-warning">Could not read the vault: {error}</div></Shell>;
  if (!snap) return <Shell active="/overview" crumbs={<b>Overview</b>}><Loading /></Shell>;

  const t = tokenById(tok);
  const free = snap.subs.reduce((a, s) => a + (snap.balances[String(s.id)]?.[tok]?.free ?? 0n), 0n);
  const locked = snap.subs.reduce((a, s) => a + (snap.balances[String(s.id)]?.[tok]?.locked.reduce((x, l) => x + l.amount, 0n) ?? 0n), 0n);
  const house = 0n;
  const lia = snap.liabilities[tok] ?? 0n;
  const claims = lia - free - locked - house;
  const kh = act ? keeperHealth(snap.config, act) : undefined;
  const items = act ? buildItems(act, snap.config.cursor, subLabel) : [];
  const received = act ? act.vault.filter((e) => e.ev.name === 'credited' && String(e.ev.fields.token) === tok).reduce((a, e) => a + BigInt(e.ev.fields.amount as bigint), 0n) : undefined;
  const total = lia > 0n ? lia : 1n;
  const pctOf = (v: bigint) => Number((v * 10000n) / total) / 100 + '%';
  const isKeeper = signer?.keypair && snap.config.keepers.includes(signer.address);
  const g = snap.guardian;
  const isPrimary = g && signer?.address === g.primary;

  return (
    <Shell active="/overview" crumbs={<b>Overview</b>}>
      <PageHead title="Overview" sub={<>Vault <span className="mono">{trunc(snap.vaultId, 8, 4)}</span> · {snap.subs.length} sub-account{snap.subs.length === 1 ? '' : 's'} · read at ledger {snap.latestLedger.toLocaleString()}</>}
        actions={<Link className="btn btn-primary" to="/subs?new=1"><Plus {...I} />New sub-account</Link>} />
      <div className="ov-grid">
        <div className="gap4" style={{ gap: 20 }}>
          <div className="card bal">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div className="stack" style={{ gap: 4 }}>
                <span className="label">Held for sub-accounts</span>
                <div className="balance-figure">{fmtAmount(lia, t.decimals)}<span className="ccy">{t.symbol}</span></div>
                <span className="source-note">liabilities() at ledger {snap.latestLedger.toLocaleString()} · the vault holds {fmtAmount(snap.held[tok] ?? 0n)} {t.symbol} (slack {fmtAmount(snap.slack[tok] ?? 0n)})</span>
              </div>
              <div className="stack" style={{ alignItems: 'flex-end', gap: 10 }}>
                <div className="seg">{snap.config.tokens.map(tokenById).sort((a, b) => TOKENS.findIndex((k) => k.id === b.id) - TOKENS.findIndex((k) => k.id === a.id)).reverse().map((x) => <span key={x.id} className={x.id === tok ? 'on' : ''} style={{ cursor: 'pointer' }} onClick={() => setTok(x.id)}>{x.symbol}</span>)}</div>
                <div className="stat" style={{ alignItems: 'flex-end' }}><span className="k">Received in view{act ? ' (since ledger ' + act.fromLedger.toLocaleString() + ')' : ''}</span><span className="v">{received === undefined ? '…' : fmtAmount(received)}</span></div>
              </div>
            </div>
            <div className="segbar" style={{ margin: '20px 0 14px' }}>
              {lia > 0n ? <>
                <span style={{ width: pctOf(free), background: 'var(--rule-remain)' }} />
                <span style={{ width: pctOf(locked), background: 'var(--rule-lock)' }} />
                <span style={{ width: pctOf(claims), background: 'var(--warning-600)' }} />
              </> : <span style={{ width: '100%', background: 'var(--bg-sunken)' }} />}
            </div>
            <div className="bal-split">
              <div className="stat"><span className="k"><span className="sw" style={{ background: 'var(--rule-remain)' }} />Available</span><span className="v">{fmtAmount(free)}</span></div>
              <div className="stat"><span className="k"><span className="sw" style={{ background: 'var(--rule-lock)' }} />Time-locked</span><span className="v">{fmtAmount(locked)}</span></div>
              <div className="stat"><span className="k"><span className="sw" style={{ background: 'var(--warning-600)' }} />Claims and house</span><span className="v">{fmtAmount(claims)}</span></div>
              <span className="spacer" />
              <span className="hint" style={{ maxWidth: 220, textAlign: 'right' }}>Sums of balance() over every sub-account, read live from the contract.</span>
            </div>
          </div>

          {snap.subs.length === 0 ? (
            <div className="card">
              <Empty title="This organisation has no sub-accounts yet" action={<Link className="btn btn-primary" to="/subs?new=1"><Plus {...I} />Open the first sub-account</Link>}>
                Each sub-account gets its own W-address and its own rules. Open one, share its /pay link, and payments will show up here as they land on-chain.
              </Empty>
            </div>
          ) : null}

          <div className="card act">
            <div className="card-head"><ActIcon {...I} /><h3>Recent activity</h3><span className="sub">Every row is a testnet transaction</span><span className="spacer" /><Link className="explorer" to="/activity">View all<ArrowRight {...I} size={12} /></Link></div>
            {!act ? <Loading what="Reading events" /> : items.length === 0 ? (
              <Empty icon={<DoorOpen {...I} size={22} />} title="No activity yet">Payments, rule runs and withdrawals will appear here, each linked to Stellar Expert.</Empty>
            ) : (
              <table className="table">
                <thead><tr><th>Event</th><th>Sub-account</th><th className="r">Amount</th><th>Ledger</th><th>Stellar Expert</th></tr></thead>
                <tbody>{items.slice(0, 7).map((it) => (
                  <tr key={it.key}>
                    <td><div className="cust"><b>{it.title}</b><span style={{ fontFamily: 'var(--font-ui)' }}>{ago(it.closedAt)}</span></div></td>
                    <td>{it.subIds.length ? subLabel(it.subIds[0]) : '—'}</td>
                    <td className="r">{it.amount !== undefined && it.token ? <span className={'num' + (it.sign === 1 ? ' pos' : '')}>{it.sign === 1 ? '+' : it.sign === -1 ? '−' : ''}{fmtAmount(it.amount)} {tokenById(it.token).symbol}</span> : ''}</td>
                    <td className="num">{it.ledger.toLocaleString()}</td>
                    <td><TxLink hash={it.txHash} label="Explorer" /></td>
                  </tr>))}
                </tbody>
              </table>
            )}
            {act && <div className="hint" style={{ padding: '10px 20px' }}>Events from ledger {act.fromLedger.toLocaleString()} (the later of this org's deploy ledger and the RPC retention window, oldest {act.oldestLedger.toLocaleString()}).</div>}
          </div>
        </div>

        <div className="gap4" style={{ gap: 20 }}>
          <div className="card keeper">
            <div className="card-head"><Server {...I} /><h3>Keeper health</h3><span className="spacer" />
              {kh ? (kh.pending.length ? <span className="badge badge-warning">{kh.pending.length} waiting</span> : <span className="badge badge-success">Up to date</span>) : <span className="badge badge-neutral">Reading</span>}
            </div>
            <div className="card-pad" style={{ paddingTop: 8, paddingBottom: 12 }}>
              <div className="kv"><span className="k">W transfers waiting</span><span className="num">{kh ? kh.pending.length + (kh.pending.length ? ' · ' + kh.lagLedgers + ' ledgers behind' : '') : '…'}</span></div>
              <div className="kv"><span className="k">Cursor</span><span className="num">{kh?.cursorLedger ? 'ledger ' + kh.cursorLedger.toLocaleString() : 'no keeper credits yet'}</span></div>
              <div className="kv"><span className="k">Last keeper credit</span><span>{kh?.lastCredit ? <>{ago(kh.lastCredit.closedAt)} <TxLink hash={kh.lastCredit.ev.txHash} label="tx" /></> : <span className="faint">none in view</span>}</span></div>
              <div className="kv"><span className="k">Keeper credits in view</span><span className="num">{kh?.keeperCredits ?? '…'}</span></div>
              {(keepers.data ?? []).map((k) => <div className="kv" key={k.k}><span className="k">Fee reserve <Addr a={k.k} h={4} t={4} copy={false} /></span><span className="num">{fmtAmount(k.xlm)} XLM</span></div>)}
              {KEEPER_WORKFLOW_URL && snap.vaultId === LIVE_VAULT?.vaultId && <div className="hint" style={{ marginTop: 8 }}>This vault's keeper runs as a <a href={KEEPER_WORKFLOW_URL} target="_blank" rel="noreferrer">scheduled GitHub Actions workflow</a> every 5 minutes. GitHub can delay or skip scheduled runs under load, so a plain transfer can wait longer. Anyone with the repo can trigger it by hand (workflow_dispatch), or run <span className="mono">npm run keeper</span> locally.</div>}
              <div className="hint" style={{ marginTop: 8 }}>/pay deposits credit atomically and never wait for a keeper. The keeper only credits plain transfers to W-addresses (contract calls such as SAC transfer).</div>
              {isKeeper && kh && kh.pending.length > 0 && (
                <div style={{ marginTop: 10 }}><ActionButton className="btn btn-secondary btn-sm" label="Run the keeper once from this tab" run={async (stage) => {
                  stage('Crediting');
                  const k = new Keeper({ chain: new Chain(signer!.keypair!, { rpcUrl: NET.rpcUrl }), vaultId: snap.vaultId, floorLedger: org?.deployLedger ?? act!.fromLedger });
                  const r = await k.tick();
                  await reload();
                  return r.txs.map((x) => ({ hash: x.hash, ledger: x.ledger }));
                }} /></div>
              )}
            </div>
          </div>
          <QuarantineCard items={quarantine.data} loading={quarantine.data === undefined} canAct={!!isPrimary} subLabel={subLabel}
            shortfalls={Object.entries(snap.slack).filter(([, v]) => v < 0n)}
            onRelease={(q, amount, stage) => releaseQuarantined(signer!, snap.vaultId, snap.config, q.eventId, amount, stage).then(async (r) => (await reload(), r))}
            onDrop={(q, stage) => dropQuarantined(signer!, snap.vaultId, snap.config, q.eventId, stage).then(async (r) => (await reload(), r))}
            room={(token) => snap.slack[token]} />
          <div className="card acct">
            <div className="card-head"><ShieldCheck {...I} /><h3>Smart account</h3><span className="spacer" />{snap.config.paused ? <span className="badge badge-danger">Paused</span> : <span className="badge badge-ink">Active</span>}</div>
            <div className="card-pad" style={{ paddingTop: 8, paddingBottom: 12 }}>
              <div className="kv"><span className="k">Vault</span><Addr a={snap.vaultId} /></div>
              <div className="kv"><span className="k">Guardian (admin)</span><Addr a={snap.config.admin} /></div>
              {g && <>
                <div className="kv"><span className="k">Primary key</span><span className="row"><Addr a={g.primary} />{isPrimary && <span className="badge badge-ink">you</span>}</span></div>
                <div className="kv"><span className="k">Recovery key</span><span className="row"><span className="mono" style={{ fontSize: 12 }}>{fingerprint(g.recoveryKey).slice(0, 10)}…</span><span className="badge badge-info">ML-DSA-65</span></span></div>
                <div className="kv"><span className="k">Recovery delay</span><span className="num">{duration(Number(g.delay))}</span></div>
                <div className="kv"><span className="k">Recovery status</span>{g.pending ? <span className="badge badge-warning">In progress</span> : <span className="badge badge-neutral">None in progress</span>}</div>
              </>}
              <Link className="btn btn-secondary btn-block" style={{ marginTop: 10 }} to="/recovery"><ShieldCheck {...I} />Open recovery settings</Link>
            </div>
          </div>
        </div>
      </div>
    </Shell>
  );
}
void toHex;

type QItem = Awaited<ReturnType<typeof readQuarantine>>[number];
type Sent = Awaited<ReturnType<typeof releaseQuarantined>>;

/** Payments the keeper moved past without crediting. Only the admin (guardian primary) can release or drop them. */
function QuarantineCard({ items, loading, canAct, subLabel, shortfalls, onRelease, onDrop, room }: {
  items?: QItem[]; loading: boolean; canAct: boolean; subLabel: (id: bigint) => string; shortfalls: [string, bigint][];
  onRelease: (q: QItem, amount: bigint, stage: (s: string) => void) => Promise<Sent>; onDrop: (q: QItem, stage: (s: string) => void) => Promise<Sent>;
  room: (token: string) => bigint | undefined;
}) {
  const [amt, setAmt] = useState<Record<string, string>>({});
  const n = items?.length ?? 0;
  return (
    <div className="card quarantine">
      <div className="card-head"><AlertTriangle {...I} /><h3>Quarantined payments</h3><span className="spacer" />
        {loading ? <span className="badge badge-neutral">Reading</span> : n ? <span className="badge badge-danger">{n} need a decision</span> : <span className="badge badge-success">None</span>}
      </div>
      <div className="card-pad" style={{ paddingTop: 8, paddingBottom: 12 }}>
        {shortfalls.map(([t, v]) => (
          <div key={t} className="callout callout-danger" style={{ marginBottom: 10 }}>The vault holds {fmtAmount(-v)} {tokenById(t).symbol} less than it owes (slack {fmtAmount(v)}). This happens when an issuer claws back funds that were already credited. Top the vault up with a plain transfer to its C-address to restore solvency.</div>
        ))}
        {!loading && n === 0 && <div className="hint">When credit() can't process a payment (for example the issuer clawed it back before the keeper got to it), the keeper quarantines it on-chain so the payments behind it keep flowing. It shows up here for the admin to release or drop.</div>}
        {(items ?? []).map((q) => {
          const t = tokenById(q.token);
          const key = String(q.eventId);
          const fits = room(q.token);
          const suggested = fits !== undefined ? (fits < 0n ? 0n : fits < q.amount ? fits : q.amount) : q.amount;
          const typed = amt[key] ?? fmtAmount(suggested, t.decimals, t.decimals).replace(/,/g, '');
          const parsed = (() => { try { return parseAmount(typed, t.decimals); } catch { return undefined; } })();
          return (
            <div key={key} className="q-item" style={{ borderTop: '1px solid var(--border-subtle)', padding: '10px 0' }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <b>{fmtAmount(q.amount, t.decimals)} {t.symbol} · {subLabel(q.subId)}</b>
                <span className="faint">{ago(q.closedAt)}</span>
              </div>
              <div className="hint">{QUARANTINE_REASONS[q.reason] ?? 'credit() rejected it (vault error #' + q.reason + ')'}</div>
              <div className="row" style={{ gap: 10, fontSize: 12 }}>
                {q.paymentTx && <TxLink hash={q.paymentTx} label="payment" />}<TxLink hash={q.quarantineTx} label="quarantine tx" />
                <span className="faint">credit room now: {fits === undefined ? '…' : fmtAmount(fits < 0n ? 0n : fits, t.decimals)} {t.symbol}</span>
              </div>
              {canAct ? (
                <div className="row" style={{ gap: 8, marginTop: 8, alignItems: 'flex-start' }}>
                  <input className="input" style={{ width: 110 }} value={typed} onChange={(e) => setAmt({ ...amt, [key]: e.target.value })} aria-label="Amount to release" />
                  <ActionButton className="btn btn-primary btn-sm" label="Release" disabled={!parsed || parsed <= 0n || parsed > q.amount} run={(stage) => onRelease(q, parsed!, stage)} />
                  <ActionButton className="btn btn-secondary btn-sm" label="Drop" run={(stage) => onDrop(q, stage)} />
                </div>
              ) : <div className="hint" style={{ marginTop: 6 }}>Connect the guardian's primary key to release or drop it.</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
