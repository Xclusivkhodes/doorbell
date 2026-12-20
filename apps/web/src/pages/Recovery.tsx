import { useEffect, useState } from 'react';
import { StrKey, xdr } from '@stellar/stellar-sdk';
import type { RecoveryKeys } from '@doorbell/sdk';
import { Check, Download, ShieldCheck, Upload, X } from 'lucide-react';
import { useApp, useOrgData } from '../state.tsx';
import { ActionButton, Empty, I, Loading, Shell } from '../ui.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { OnChainProofDrawer } from '../components/OnChainProofDrawer.tsx';
import { buildItems } from '../lib/activity.ts';
import { useSubLabel } from './Overview.tsx';
import { downloadSeed, fingerprint, loadSeedFile, makeSeed, seedFile, type SeedFile } from '../lib/recovery.ts';
import { call, invoke } from '../lib/tx.ts';
import { addr, u64 } from '../lib/vault.ts';
import { duration, trunc, utc } from '../lib/format.ts';

export default function Recovery() {
  const { signer } = useApp();
  const { snap, act, reload } = useOrgData();
  const subLabel = useSubLabel();
  const [seed, setSeed] = useState<{ file: SeedFile; keys: RecoveryKeys }>();
  const [seedErr, setSeedErr] = useState<string>();
  const [newPrimary, setNewPrimary] = useState('');
  const [delay, setDelay] = useState('');
  const [rotate, setRotate] = useState<ReturnType<typeof makeSeed>>();
  const [rotSaved, setRotSaved] = useState(false);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(t); }, []);
  if (!snap) return <Shell active="/recovery"><Loading /></Shell>;
  const g = snap.guardian;
  if (!g) return <Shell active="/recovery"><Empty title="Backup guardian not readable">The vault admin {snap.config.admin} is not a Doorbell guardian.</Empty></Shell>;
  const gid = snap.config.admin;
  const onChainFp = fingerprint(g.recoveryKey);
  const seedMatches = seed && fingerprint(seed.keys.publicKey) === onChainFp;
  const isPrimary = signer?.address === g.primary;
  // Ledger time, advanced by the local clock since the snapshot was read.
  const now = Number(snap.ledgerTime) + Math.floor((clock - snap.readAt) / 1000);
  const p = g.pending;
  const left = p ? Number(p.readyAt) - now : 0;
  const started = p ? Number(p.readyAt - g.delay) : 0;
  const prog = p ? Math.min(100, Math.max(0, ((now - started) / Number(g.delay || 1n)) * 100)) : 0;
  const items = act ? buildItems({ ...act, vault: [], transfers: [] }, 0n, subLabel) : undefined;
  const gcall = (fn: string, args: xdr.ScVal[] = []) => call(gid, fn, args);
  const d = duration(Number(g.delay));

  return (
    <Shell active="/recovery">
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <h1 className="page-title">Backup Key &amp; Vault Recovery</h1>
          <p className="page-sub">Lost your main wallet? Your quantum-safe backup key can take over this vault after a {d} safety delay, and your main key can cancel at any time.</p>
        </div>
        <div className="page-actions"><span className="tag tag-emerald"><ShieldCheck size={14} />Post-quantum ML-DSA-65 backup active</span></div>
      </div>

      <section className="flow-board" style={{ padding: '18px 22px' }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap' }}>
          <div className="row" style={{ gap: 10 }}>
            <span className={'led' + (p ? ' warn' : '')} />
            <span style={{ fontFamily: 'var(--db-font-display)', fontSize: 15, fontWeight: 700, color: '#fff' }}>{p ? (left > 0 ? 'Recovery Status: Safety Delay Active' : 'Recovery Status: Ready to complete') : 'Recovery Status: No recovery in progress'}</span>
          </div>
          <span className="mono" style={{ fontSize: 12, color: p ? '#F5B567' : 'var(--db-ink-inverse-muted)' }}>{p ? 'Proposed new main key: ' + trunc(p.newPrimary, 4, 4) : 'Main key: ' + trunc(g.primary, 4, 4) + (isPrimary ? ' (you)' : '')}</span>
        </div>
        <div className="rec-stages">
          <div className={'rec-stage' + (p ? ' done' : '')}>
            <div className="st"><span className="sn">Start recovery</span><span className="ss">{p ? 'COMPLETE ✓' : 'READY'}</span></div>
            <p>{p ? 'Signed with the offline quantum-safe backup key. Replacement key proposed.' : 'Load the quantum-safe backup file below and propose a replacement main key.'}</p>
          </div>
          <div className={'rec-stage' + (p ? ' active' : '')}>
            <div className="st"><span className="sn">{d} safety delay</span><span className="ss">{p ? (left > 0 ? duration(left) + ' left' : 'Delay ended') : 'NOT STARTED'}</span></div>
            <div className="rec-progress"><span style={{ width: (p ? prog : 0) + '%' }} /></div>
            {p ? (
              <>
                <div className="row wrap" style={{ marginTop: 10, justifyContent: 'space-between', gap: 8 }}>
                  <ActionButton className="btn btn-danger btn-sm" label="Cancel recovery (Main key)" disabled={!isPrimary} run={async (stage) => { const r = await invoke(signer!, gcall('cancel_recovery'), { guardians: [gid] }, stage); await reload(); return r; }} />
                  <ActionButton className="btn btn-emerald btn-sm" label={left > 0 ? 'Complete takeover (locked until delay ends)' : seedMatches ? 'Complete takeover (backup key)' : 'Complete takeover'} disabled={left > 0 || !signer || !(isPrimary || seedMatches)} run={async (stage) => { const r = await invoke(signer!, gcall('finish_recovery'), { guardians: [gid], recoverySecret: seedMatches ? seed!.keys.secretKey : undefined }, stage); await reload(); return r; }} />
                </div>
                <p style={{ marginTop: 8 }}>Ready at {utc(Number(p.readyAt) * 1000)}.{!isPrimary ? ' Cancelling needs the current main key; completing needs the backup file (or the main key) once the delay has passed.' : ''}</p>
              </>
            ) : <p>The main key can cancel at any point during the delay.</p>}
          </div>
          <div className={'rec-stage' + (p && left <= 0 ? '' : ' pending')}>
            <div className="st"><span className="sn">Takeover complete</span><span className="ss">{p && left <= 0 ? 'READY' : 'PENDING'}</span></div>
            <p>Once the countdown reaches zero, the switch to the new main key can be finalized.</p>
          </div>
        </div>
      </section>

      <div className="two-col" style={{ display: 'grid', gridTemplateColumns: '1.05fr 0.95fr', gap: 16, alignItems: 'start' }}>
        <section className="sheet">
          <div className="sheet-head" style={{ padding: '12px 16px' }}>
            <span className="sheet-title">Quantum-Safe Backup Key</span>
            {seed ? (seedMatches ? <span className="tag tag-emerald" style={{ fontSize: 11 }}><Check size={12} />Backup file matched</span> : <span className="tag tag-warn" style={{ fontSize: 11 }}><X size={12} />Backup file does not match</span>) : <span className="tag" style={{ fontSize: 11 }}>ML-DSA-65</span>}
          </div>
          <div className="sheet-body stack" style={{ gap: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', padding: '10px 12px', background: 'var(--db-canvas)', border: '1px solid var(--db-border)', borderRadius: 2 }}>
              <div>
                <div style={{ fontSize: 12, color: 'var(--db-ink-muted)' }}>Registered backup fingerprint</div>
                <div className="mono" style={{ fontSize: 12.5, fontWeight: 600, marginTop: 2 }}>sha256:{onChainFp.slice(0, 8)}…{onChainFp.slice(-8)}</div>
              </div>
              <label className="btn btn-outline btn-sm"><Upload size={13} />Load backup file<input type="file" accept="application/json,.json" hidden onChange={async (e) => { setSeedErr(undefined); const f = e.target.files?.[0]; if (!f) return; try { setSeed(await loadSeedFile(f)); } catch (x) { setSeedErr(String((x as Error).message)); } }} /></label>
            </div>
            {seedErr && <span className="err">{seedErr}</span>}
            {seed && seedMatches && <span className="hint">The backup key stays in this tab's memory only.</span>}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10, alignItems: 'end' }}>
              <label className="field"><span style={{ fontSize: 12, fontWeight: 600 }}>Start a new recovery to a replacement wallet</span>
                <input className="input mono" style={{ fontSize: 12.5 }} placeholder={signer ? 'New main key (default: ' + trunc(signer.address, 8, 4) + ')' : 'New main key G…'} value={newPrimary} onChange={(e) => setNewPrimary(e.target.value.trim())} /></label>
              <ActionButton label="Start recovery" disabled={!signer || !seedMatches || !!p || !StrKey.isValidEd25519PublicKey(newPrimary || signer?.address || '')}
                run={async (stage) => { const r = await invoke(signer!, gcall('start_recovery', [addr(newPrimary || signer!.address)]), { guardians: [gid], recoverySecret: seed!.keys.secretKey }, stage); await reload(); return r; }} />
            </div>
            <span className="hint">Signed with the backup key (ML-DSA-65). Any funded key can pay the fee. The main key can cancel during the delay.</span>

            <div className="row wrap" style={{ paddingTop: 12, borderTop: '1px solid var(--db-border)', justifyContent: 'space-between' }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>Safety delay duration</div>
                <div style={{ fontSize: 12, color: 'var(--db-ink-muted)' }}>How long your main key has to cancel an unauthorized recovery</div>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <input className="input mono" style={{ width: 110, height: 32, textAlign: 'center', fontWeight: 600 }} placeholder={String(g.delay) + ' s'} value={delay} onChange={(e) => setDelay(e.target.value.replace(/\D/g, ''))} aria-label="Safety delay in seconds" />
                <ActionButton className="btn btn-outline btn-sm" label="Update" disabled={!isPrimary || !delay} run={async (stage) => { const r = await invoke(signer!, gcall('set_recovery_delay', [u64(BigInt(delay))]), { guardians: [gid] }, stage); setDelay(''); await reload(); return r; }} />
              </div>
            </div>
            {delay && <span className="hint">New delay: {duration(Number(delay))} (seconds)</span>}

            <div className="stack" style={{ gap: 8, paddingTop: 12, borderTop: '1px solid var(--db-border)' }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>Rotate the backup key</span>
              <span className="hint">Generates a new backup key here, then the main key stores its public key. Rotating clears any pending recovery.</span>
              {!rotate ? <button className="btn btn-outline btn-sm" style={{ alignSelf: 'flex-start' }} disabled={!isPrimary} onClick={() => { setRotate(makeSeed()); setRotSaved(false); }}><ShieldCheck size={13} />Generate a new backup key</button> : (
                <div className="row wrap">
                  <button className="btn btn-outline btn-sm" onClick={() => { downloadSeed(seedFile(rotate.seed, rotate.keys.publicKey, gid)); setRotSaved(true); }}><Download size={13} />Download backup</button>
                  <ActionButton className="btn btn-primary btn-sm" label="Store new backup key" disabled={!rotSaved} run={async (stage) => { const r = await invoke(signer!, gcall('set_recovery_key', [xdr.ScVal.scvBytes(Buffer.from(rotate.keys.publicKey))]), { guardians: [gid] }, stage); setRotate(undefined); await reload(); return r; }} />
                </div>
              )}
            </div>
          </div>
        </section>

        <div className="gap4">
          <section className="sheet">
            <div className="sheet-head" style={{ padding: '12px 16px' }}><span className="sheet-title">Who can do what</span><span className="sheet-meta">Day-to-day vs. emergency powers</span></div>
            <table className="ledger-table">
              <thead><tr><th>Action</th><th style={{ width: '20%', textAlign: 'center' }}>Main Key</th><th style={{ width: '24%', textAlign: 'center' }}>Backup Key</th></tr></thead>
              <tbody>
                {[['Create links, edit routing rules & withdraw', true, false], ['Start vault recovery (begins the ' + d + ' safety delay)', true, true], ['Cancel an active recovery immediately', true, false], ['Complete takeover after the ' + d + ' safety delay', true, true], ['Rotate backup key or change safety delay', true, false]].map(([a, x, y]) => (
                  <tr key={String(a)}><td style={{ fontSize: 12.5 }}>{a}</td><td style={{ textAlign: 'center', fontWeight: 600, color: x ? 'var(--db-emerald)' : 'var(--db-ink-muted)' }}>{x ? '✓ Yes' : '—'}</td><td style={{ textAlign: 'center', fontWeight: 600, color: y ? 'var(--db-emerald)' : 'var(--db-ink-muted)' }}>{y ? '✓ Yes' : '—'}</td></tr>))}
              </tbody>
            </table>
          </section>
          <section className="sheet">
            <div className="sheet-head"><span className="sheet-title">Recovery history</span><span className="sheet-meta">Every item verified on Stellar Testnet</span></div>
            <div className="sheet-body">{!items ? <Loading what="Reading events" /> : items.length ? <Timeline items={items} legs={false} /> : <span className="faint">No key changes or recoveries in the recent history window.</span>}</div>
          </section>
        </div>
      </div>
      <OnChainProofDrawer extra={[{ k: 'Main key', v: g.primary }, { k: 'Safety delay (seconds)', v: String(g.delay) }]} />
    </Shell>
  );
}
