import { useState } from 'react';
import { LIVE_VAULT } from '../lib/live.ts';
import { useNavigate } from 'react-router-dom';
import { StrKey } from '@stellar/stellar-sdk';
import { Building2, Download, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useApp, useAsync } from '../state.tsx';
import { ActionButton, Addr, I, PublicTopbar } from '../ui.tsx';
import { downloadSeed, makeSeed, seedFile } from '../lib/recovery.ts';
import { deployContract, guardianConstructorArgs, readConfig, addr, i128 } from '../lib/vault.ts';
import { call, invoke, type Sent } from '../lib/tx.ts';
import { TOKENS, WASM, expertContract } from '../lib/net.ts';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { duration } from '../lib/format.ts';

/** Dust floors, the same as scripts/setup.ts: 0.1 XLM, 0.01 USDC. */
const MIN_CREDIT: Record<string, bigint> = { XLM: 1_000_000n, USDC: 100_000n };

function OrgRow({ o, current, onOpen, onRemove }: { o: { vaultId: string; name: string }; current: boolean; onOpen(): void; onRemove(): void }) {
  const cfg = useAsync(() => readConfig(o.vaultId), [o.vaultId]);
  return (
    <tr>
      <td><div className="cust"><b>{o.name}</b><span>{current ? 'current' : ''}</span></div></td>
      <td><Addr a={o.vaultId} /></td>
      <td className="num">{cfg.data ? String(cfg.data.nextSubId - 1n) : cfg.error ? <span className="err">not found</span> : '…'}</td>
      <td>{cfg.data ? <Addr a={cfg.data.admin} /> : ''}</td>
      <td className="r"><span className="row" style={{ justifyContent: 'flex-end' }}><button className="btn btn-outline btn-sm" onClick={onOpen}>Open</button><button className="icon-btn" title="Remove from this browser" onClick={onRemove}><Trash2 {...I} size={14} /></button></span></td>
    </tr>
  );
}

export default function Orgs() {
  const app = useApp();
  const nav = useNavigate();
  const [name, setName] = useState('');
  const [delay, setDelay] = useState('300');
  const [keeper, setKeeper] = useState('');
  const [seed, setSeed] = useState<ReturnType<typeof makeSeed>>();
  const [saved, setSaved] = useState(false);
  const [openId, setOpenId] = useState('');
  const [openName, setOpenName] = useState('');
  const [openErr, setOpenErr] = useState<string>();
  const [created, setCreated] = useState<{ guardian: string; vault: string }>();
  const s = app.signer;

  return (
    <div className="pay">
      <PublicTopbar label="Vaults" right={s ? <button className="key-badge" onClick={() => nav('/connect')}>{s.address.slice(0, 4)}…{s.address.slice(-4)}</button> : <button className="btn btn-emerald btn-sm" onClick={() => nav('/connect')}>Connect</button>} />
      <div style={{ maxWidth: 1180, width: '100%', margin: '0 auto', padding: '20px 28px 48px' }}>
        <div className="page-head"><div><h1 className="page-title">Vaults</h1><p className="page-sub">A vault is the shared smart account plus its quantum-safe backup guardian. Both live on-chain; this browser only remembers which ones you opened.</p></div></div>
        {app.orgs.length > 0 && (
          <div className="sheet" style={{ marginBottom: 20 }}>
            <table className="ledger-table"><thead><tr><th>Name (this browser)</th><th>Vault</th><th>Payment links (on-chain)</th><th>Guardian</th><th /></tr></thead>
              <tbody>{app.orgs.map((o) => <OrgRow key={o.vaultId} o={o} current={app.org?.vaultId === o.vaultId} onOpen={() => { app.selectOrg(o.vaultId); nav('/overview'); }} onRemove={() => app.removeOrg(o.vaultId)} />)}</tbody>
            </table>
          </div>
        )}
        <div className="grid2">
          <div className="sheet">
            <div className="sheet-head"><Plus {...I} /><span className="sheet-title">Create a vault</span></div>
            <div className="sheet-body gap4">
              {!s && <div className="callout callout-warning">Connect a wallet or a testnet key first: it pays the deploy fees and becomes the backup guardian's main key.</div>}
              <label className="field"><span className="label">Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Shown in this browser only" /></label>
              <div className="grid2" style={{ gap: 12 }}>
                <label className="field"><span className="label">Recovery delay (seconds)</span><input className="input" value={delay} onChange={(e) => setDelay(e.target.value.replace(/\D/g, ''))} /><span className="hint">{duration(Number(delay || 0))} between starting and finishing a recovery</span></label>
                <label className="field"><span className="label">Auto-router address</span><input className="input mono" style={{ fontSize: 12 }} value={keeper} onChange={(e) => setKeeper(e.target.value.trim())} placeholder={s ? s.address.slice(0, 12) + '… (you)' : 'G…'} /><span className="hint">Credits plain transfers to W-addresses. /pay deposits need no auto-router.</span></label>
              </div>
              <div className="callout callout-neutral"><ShieldCheck {...I} /><div className="stack" style={{ gap: 8 }}>
                <span><b>Step 1. Back up the recovery seed.</b> A post-quantum ML-DSA-65 key, generated in this browser. The guardian stores only its public key. Lose the file and you lose the recovery path.</span>
                {!seed ? <button className="btn btn-outline btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => { setSeed(makeSeed()); setSaved(false); }}>Generate seed</button> : (
                  <div className="stack" style={{ gap: 6 }}>
                    <span className="mono" style={{ fontSize: 12 }}>fingerprint {seed.file.publicKeySha256.slice(0, 16)}…</span>
                    <span className="row"><button className="btn btn-outline btn-sm" onClick={() => { downloadSeed(seed.file); setSaved(true); }}><Download {...I} size={14} />Download backup</button>{saved && <span className="ok">Saved</span>}</span>
                  </div>
                )}
              </div></div>
              <ActionButton label="Step 2. Deploy guardian and vault" disabled={!s || !seed || !saved || !name.trim() || !delay || (!!keeper && !StrKey.isValidEd25519PublicKey(keeper))}
                run={async (stage) => {
                  const sent: Sent[] = [];
                  stage('Deploying guardian');
                  const g = await deployContract(s!, WASM.guardian, guardianConstructorArgs(s!.address, seed!.keys.publicKey, BigInt(delay)), (x) => stage('Guardian: ' + x));
                  sent.push(g.sent);
                  const v = await deployContract(s!, WASM.vault, [addr(g.id), addr(keeper || s!.address)], (x) => stage('Vault: ' + x));
                  sent.push(v.sent);
                  for (const t of TOKENS) {
                    sent.push(await invoke(s!, call(v.id, 'allow_token', [addr(t.id), i128(MIN_CREDIT[t.symbol])]), { guardians: [g.id] }, (x) => stage('Allow ' + t.symbol + ': ' + x)));
                  }
                  app.addOrg({ vaultId: v.id, name: name.trim(), deployLedger: g.sent.ledger });
                  setCreated({ guardian: g.id, vault: v.id });
                  return sent;
                }} />
              {created && seed && (
                <div className="callout callout-info"><div className="stack" style={{ gap: 6 }}>
                  <span>Deployed. Vault <a href={expertContract(created.vault)} target="_blank" rel="noreferrer" className="mono">{created.vault.slice(0, 8)}…</a>, guardian <a href={expertContract(created.guardian)} target="_blank" rel="noreferrer" className="mono">{created.guardian.slice(0, 8)}…</a>.</span>
                  <span className="row"><button className="btn btn-outline btn-sm" onClick={() => downloadSeed(seedFile(seed.seed, seed.keys.publicKey, created.guardian))}><Download {...I} size={14} />Download backup with guardian id</button><button className="btn btn-primary btn-sm" onClick={() => nav('/overview')}>Open overview</button></span>
                </div></div>
              )}
            </div>
          </div>
          <div className="sheet" style={{ alignSelf: 'start' }}>
            <div className="sheet-head"><Building2 {...I} /><span className="sheet-title">Open an existing vault</span></div>
            <div className="sheet-body gap4">
              {LIVE_VAULT && (
                <div className="gap4" style={{ paddingBottom: 10, borderBottom: '1px solid var(--line, #e5e5e5)' }}>
                  <button className="btn btn-primary" onClick={async () => {
                    setOpenErr(undefined);
                    try { const live = LIVE_VAULT!; await readConfig(live.vaultId); app.addOrg(live); nav('/overview'); } catch (e) { setOpenErr('Could not read the live vault (' + String((e as Error).message).slice(0, 120) + ')'); }
                  }}>Open the live vault</button>
                  <span className="hint mono" style={{ fontSize: 11 }}>{LIVE_VAULT.vaultId}</span>
                  <span className="hint">The project's own setup vault on testnet: real payments, real auto-router credits. Reading it needs no permission; changes need its guardian.</span>
                </div>
              )}
              <label className="field"><span className="label">Vault contract id</span><input className="input mono" style={{ fontSize: 12 }} value={openId} onChange={(e) => setOpenId(e.target.value.trim())} placeholder="C…" /></label>
              <label className="field"><span className="label">Name</span><input className="input" value={openName} onChange={(e) => setOpenName(e.target.value)} placeholder="Shown in this browser only" /></label>
              <button className="btn btn-outline" disabled={!StrKey.isValidContract(openId) || !openName.trim()} onClick={async () => {
                setOpenErr(undefined);
                try { await readConfig(openId); app.addOrg({ vaultId: openId, name: openName.trim() }); nav('/overview'); } catch (e) { setOpenErr('No Doorbell vault at that id on testnet (' + String((e as Error).message).slice(0, 120) + ')'); }
              }}>Open</button>
              {openErr && <span className="err">{openErr}</span>}
              <span className="hint">Reads config() from the contract first; nothing is signed.</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
void nativeToScVal;
