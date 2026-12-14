import { useEffect, useState } from 'react';
import { StrKey, xdr } from '@stellar/stellar-sdk';
import type { RecoveryKeys } from '@doorbell/sdk';
import { Check, Download, KeyRound, ShieldCheck, Upload, X } from 'lucide-react';
import { useApp, useOrgData } from '../state.tsx';
import { ActionButton, Addr, Empty, I, Loading, PageHead, Shell } from '../ui.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { buildItems } from '../lib/activity.ts';
import { useSubLabel } from './Overview.tsx';
import { downloadSeed, fingerprint, loadSeedFile, makeSeed, seedFile, type SeedFile } from '../lib/recovery.ts';
import { call, invoke } from '../lib/tx.ts';
import { addr, u64 } from '../lib/vault.ts';
import { duration, utc } from '../lib/format.ts';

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
  if (!snap) return <Shell active="/recovery" crumbs={<b>Recovery</b>}><Loading /></Shell>;
  const g = snap.guardian;
  if (!g) return <Shell active="/recovery" crumbs={<b>Recovery</b>}><Empty title="Guardian not readable">The vault admin {snap.config.admin} is not a Doorbell guardian.</Empty></Shell>;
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

  return (
    <Shell active="/recovery" crumbs={<b>Recovery</b>}>
      <PageHead title="Recovery" sub={<>Guardian <span className="mono">{gid.slice(0, 8)}…</span> · primary key signs day to day; the ML-DSA-65 recovery seed can replace it after {duration(Number(g.delay))}</>} />
      <div className={'card status' + (p ? ' pending' : '')}>
        {p ? (
          <>
            <div className="row" style={{ alignItems: 'flex-start', gap: 24 }}>
              <div className="stack" style={{ gap: 4 }}><span className="badge badge-warning" style={{ alignSelf: 'flex-start' }}>Recovery in progress</span>
                <div className="countdown">{left > 0 ? duration(left) : 'Ready'}</div>
                <span className="muted">{left > 0 ? 'until it can finish (ready at ' + utc(Number(p.readyAt) * 1000) + ')' : 'The delay has passed: it can finish now.'}</span>
              </div>
              <span className="spacer" />
              <div className="stack" style={{ gap: 6, alignItems: 'flex-end' }}><span className="label">New primary</span><Addr a={p.newPrimary} h={8} t={6} /><span className="hint">Read from pending_recovery()</span></div>
            </div>
            <div className="bar"><span style={{ width: prog + '%' }} /></div>
            <div className="row wrap" style={{ marginTop: 16, gap: 12 }}>
              <ActionButton className="btn btn-danger-outline" label="Cancel recovery (primary)" disabled={!isPrimary} run={async (stage) => { const r = await invoke(signer!, gcall('cancel_recovery'), { guardians: [gid] }, stage); await reload(); return r; }} />
              <ActionButton label={seedMatches ? 'Finish recovery (signed with the seed)' : 'Finish recovery (primary)'} disabled={left > 0 || !signer || !(isPrimary || seedMatches)} run={async (stage) => { const r = await invoke(signer!, gcall('finish_recovery'), { guardians: [gid], recoverySecret: seedMatches ? seed!.keys.secretKey : undefined }, stage); await reload(); return r; }} />
              {!isPrimary && <span className="hint">Cancel needs the current primary. Finishing needs the recovery seed (or the primary) once the delay has passed.</span>}
            </div>
          </>
        ) : (
          <div className="row" style={{ gap: 16 }}><span className="health-orb"><ShieldCheck {...I} size={20} /></span><div className="stack"><b>No recovery in progress</b><span className="muted">pending_recovery() is empty. The primary key {isPrimary ? '(you) ' : ''}controls the organisation.</span></div></div>
        )}
      </div>

      <div className="rc-grid">
        <div className="gap4" style={{ gap: 20 }}>
          <div className="card">
            <div className="card-head"><KeyRound {...I} /><h3>Recovery seed</h3><span className="spacer" /><span className="badge badge-info">ML-DSA-65 · post-quantum</span></div>
            <div className="card-pad gap3">
              <div className="kv"><span className="k">On-chain recovery key</span><span className="mono" style={{ fontSize: 12 }}>sha256 {onChainFp.slice(0, 24)}…</span></div>
              <label className="btn btn-secondary" style={{ alignSelf: 'flex-start' }}><Upload {...I} />Load backup file<input type="file" accept="application/json,.json" hidden onChange={async (e) => { setSeedErr(undefined); const f = e.target.files?.[0]; if (!f) return; try { setSeed(await loadSeedFile(f)); } catch (x) { setSeedErr(String((x as Error).message)); } }} /></label>
              {seedErr && <span className="err">{seedErr}</span>}
              {seed && (seedMatches ? <span className="can yes"><Check {...I} size={14} />This seed matches the guardian's recovery key. It stays in this tab's memory only.</span> : <span className="can no" style={{ color: 'var(--danger-700)' }}><X {...I} size={14} />This seed does not match this guardian.</span>)}
              <div className="divider" style={{ height: 1, background: 'var(--border-default)', margin: '6px 0' }} />
              <b>Start a recovery</b>
              <span className="hint">Signed with the seed (ML-DSA-65 over the auth payload, context doorbell-guardian:v1). Any funded key can pay the fee. The primary can cancel during the delay.</span>
              <div className="row"><input className="input sm mono" style={{ fontSize: 12 }} placeholder={signer ? 'New primary (default: ' + signer.address.slice(0, 8) + '…)' : 'New primary G…'} value={newPrimary} onChange={(e) => setNewPrimary(e.target.value.trim())} /></div>
              <ActionButton label="Start recovery" disabled={!signer || !seedMatches || !!p || !StrKey.isValidEd25519PublicKey(newPrimary || signer?.address || '')}
                run={async (stage) => { const r = await invoke(signer!, gcall('start_recovery', [addr(newPrimary || signer!.address)]), { guardians: [gid], recoverySecret: seed!.keys.secretKey }, stage); await reload(); return r; }} />
            </div>
          </div>
          <div className="card">
            <div className="card-head"><h3>Primary-key settings</h3>{isPrimary ? <span className="badge badge-ink">you are the primary</span> : <span className="badge badge-neutral">primary {g.primary.slice(0, 6)}…</span>}</div>
            <div className="card-pad gap3">
              <div className="row"><span className="label" style={{ width: 160 }}>Recovery delay</span><input className="input sm num" style={{ width: 140 }} placeholder={String(g.delay)} value={delay} onChange={(e) => setDelay(e.target.value.replace(/\D/g, ''))} /><span className="faint">seconds{delay ? ' (' + duration(Number(delay)) + ')' : ''}</span>
                <ActionButton className="btn btn-secondary btn-sm" label="Set delay" disabled={!isPrimary || !delay} run={async (stage) => { const r = await invoke(signer!, gcall('set_recovery_delay', [u64(BigInt(delay))]), { guardians: [gid] }, stage); setDelay(''); await reload(); return r; }} /></div>
              <div className="stack" style={{ gap: 8 }}>
                <span className="label">Rotate the recovery seed</span>
                <span className="hint">Generates a new seed here, then the primary stores its public key. Rotating clears any pending recovery.</span>
                {!rotate ? <button className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-start' }} disabled={!isPrimary} onClick={() => { setRotate(makeSeed()); setRotSaved(false); }}>Generate a new seed</button> : (
                  <div className="row wrap">
                    <button className="btn btn-secondary btn-sm" onClick={() => { downloadSeed(seedFile(rotate.seed, rotate.keys.publicKey, gid)); setRotSaved(true); }}><Download {...I} size={14} />Download backup</button>
                    <ActionButton className="btn btn-primary btn-sm" label="Store new recovery key" disabled={!rotSaved} run={async (stage) => { const r = await invoke(signer!, gcall('set_recovery_key', [xdr.ScVal.scvBytes(Buffer.from(rotate.keys.publicKey))]), { guardians: [gid] }, stage); setRotate(undefined); await reload(); return r; }} />
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
        <div className="gap4" style={{ gap: 20 }}>
          <div className="card">
            <div className="card-head"><h3>Who can do what</h3></div>
            <table className="table matrix"><thead><tr><th>Action</th><th>Primary key</th><th>Recovery seed</th></tr></thead><tbody>
              {[['Vault admin calls (rules, sub-accounts, tokens)', true, false], ['Start a recovery', true, true], ['Cancel a recovery', true, false], ['Finish after the delay', true, true], ['Change delay or keys', true, false]].map(([a, x, y]) => (
                <tr key={String(a)}><td>{a}</td><td>{x ? <span className="can yes"><Check {...I} size={14} />yes</span> : <span className="can no"><X {...I} size={14} />no</span>}</td><td>{y ? <span className="can yes"><Check {...I} size={14} />yes</span> : <span className="can no"><X {...I} size={14} />no</span>}</td></tr>))}
            </tbody></table>
          </div>
          <div className="card">
            <div className="card-head"><h3>Guardian events</h3><span className="sub">getEvents</span></div>
            <div className="card-pad">{!items ? <Loading what="Reading events" /> : items.length ? <Timeline items={items} /> : <span className="faint">No key changes or recoveries since ledger {act!.fromLedger.toLocaleString()}.</span>}</div>
          </div>
        </div>
      </div>
    </Shell>
  );
}
