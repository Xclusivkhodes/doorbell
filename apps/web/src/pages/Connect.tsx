import { useState } from 'react';
import { LIVE_VAULT, asset } from '../lib/live.ts';
import { Link, useNavigate } from 'react-router-dom';
import { Keypair } from '@stellar/stellar-sdk';
import { ArrowDown, DoorOpen, KeyRound, Split, Wallet, ShieldCheck, Info } from 'lucide-react';
import { useApp, useAsync } from '../state.tsx';
import { I, Addr, explainError } from '../ui.tsx';
import { friendbot, localSigner, saveLocalKey, storedLocalKey, forgetLocalKey } from '../lib/signer.ts';
import { tokenBalance } from '../lib/vault.ts';
import { TOKENS } from '../lib/net.ts';
import { fmtAmount } from '../lib/format.ts';

export default function Connect() {
  const app = useApp();
  const nav = useNavigate();
  const [busy, setBusy] = useState<string>();
  const [err, setErr] = useState<string>();
  const [secret, setSecret] = useState('');
  const existing = storedLocalKey();
  const next = () => nav(app.org ? '/overview' : '/orgs');
  const bal = useAsync(async () => (app.signer ? tokenBalance(TOKENS[0].id, app.signer.address) : undefined), [app.signer?.address]);

  const useLocal = async (kp: Keypair, fund: boolean) => {
    setErr(undefined);
    try {
      if (fund) { setBusy('Funding with Friendbot'); await friendbot(kp.publicKey()); }
      saveLocalKey(kp);
      app.useLocal(localSigner(kp));
      next();
    } catch (e) {
      setErr(explainError(e));
    } finally {
      setBusy(undefined);
    }
  };

  // Judges and visitors: one click from a cold browser to the project's own
  // testnet vault. Reuses this browser's key, or makes a Friendbot-funded one.
  const exploreLive = async () => {
    if (!LIVE_VAULT) return;
    setErr(undefined);
    try {
      const kp = existing ?? Keypair.random();
      if (!existing) { setBusy('Funding with Friendbot'); await friendbot(kp.publicKey()); saveLocalKey(kp); }
      app.useLocal(localSigner(kp));
      app.addOrg(LIVE_VAULT);
      nav('/overview');
    } catch (e) {
      setErr(explainError(e));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="connect">
      <div className="left">
        <header className="row"><img src={asset('brand/logo-wordmark.svg')} height={26} alt="Doorbell" /><span className="spacer" /><span className="net-pill"><span className="dot" />Stellar testnet</span></header>
        <div className="hero">
          <h1>One address per customer. The rules run when the money lands.</h1>
          <p className="lede">Doorbell gives each sub-account its own W-address on a shared smart account. Payments are split, locked and swept on-chain, in the same ledger, by rules you can preview before you save them.</p>
          <div className="card connect-card">
            <div className="cc-head"><h2>{app.signer ? 'Connected' : 'Connect to continue'}</h2><p className="muted">Testnet only. Nothing here touches mainnet funds.</p></div>
            {app.signer ? (
              <div className="wallets" style={{ paddingBottom: 12 }}>
                <div className="kv" style={{ padding: '8px 10px' }}><span className="k">Address</span><Addr a={app.signer.address} h={8} t={6} /></div>
                <div className="kv" style={{ padding: '8px 10px' }}><span className="k">Signer</span><span>{app.signer.label}</span></div>
                <div className="kv" style={{ padding: '8px 10px' }}><span className="k">XLM balance (on-chain)</span><span className="num">{bal.data !== undefined ? fmtAmount(bal.data) : '…'}</span></div>
                <div className="row" style={{ padding: '8px 10px', gap: 8 }}>
                  <button className="btn btn-primary" onClick={next}>Continue</button>
                  <button className="btn btn-secondary" onClick={() => app.disconnect()}>Disconnect</button>
                </div>
              </div>
            ) : (
              <div className="wallets">
                <button className="wallet-row" disabled={!!busy} onClick={async () => { setErr(undefined); try { await app.connectWallet(); next(); } catch (e) { setErr(explainError(e)); } }}>
                  <span className="w-ic"><Wallet {...I} /></span>
                  <span className="stack"><b>Stellar wallet</b><span>Freighter, xBull, Albedo or LOBSTR, through Stellar Wallets Kit</span></span>
                </button>
                {existing && (
                  <button className="wallet-row" disabled={!!busy} onClick={() => useLocal(existing, false)}>
                    <span className="w-ic"><KeyRound {...I} /></span>
                    <span className="stack"><b>This browser's testnet key</b><span className="mono">{existing.publicKey().slice(0, 8)}…{existing.publicKey().slice(-6)}</span></span>
                  </button>
                )}
                <button className="wallet-row" disabled={!!busy} onClick={() => useLocal(Keypair.random(), true)}>
                  <span className="w-ic"><KeyRound {...I} /></span>
                  <span className="stack"><b>{busy ?? 'New throwaway testnet key'}</b><span>Created in this browser and funded by Friendbot. Never use it on mainnet.</span></span>
                </button>
                <div className="row" style={{ padding: '6px 10px', gap: 8 }}>
                  <input className="input sm mono" style={{ fontSize: 12 }} placeholder="Or paste a testnet secret (S…)" value={secret} onChange={(e) => setSecret(e.target.value.trim())} />
                  <button className="btn btn-secondary" disabled={!secret || !!busy} onClick={() => { try { const kp = Keypair.fromSecret(secret); setSecret(''); void useLocal(kp, true); } catch { setErr('That is not a valid Stellar secret key.'); } }}>Use</button>
                </div>
                {existing && <div style={{ padding: '0 10px' }}><button className="link-btn" style={{ fontSize: 12 }} onClick={() => { forgetLocalKey(); location.reload(); }}>Forget this browser's key</button></div>}
              </div>
            )}
            {err && <div className="err" style={{ padding: '8px 20px 0' }}>{err}</div>}
            {LIVE_VAULT && !app.signer && (
              <div className="stack" style={{ padding: '4px 10px 12px', gap: 4 }}>
                <button className="btn btn-secondary" disabled={!!busy} onClick={() => void exploreLive()}>Just looking? Explore the live vault</button>
                <span className="hint" style={{ fontSize: 12 }}>Opens the project's own testnet vault with {existing ? "this browser's key" : 'a new throwaway testnet key'}. You can read everything; changes need the vault's guardian.</span>
              </div>
            )}
            <div className="cc-foot"><Info {...I} size={14} />Keys stay in this browser. Paying someone? Open their /pay link instead: you do not need an organisation.</div>
          </div>
        </div>
        <div className="row faint" style={{ fontSize: 12 }}>Built on <img src={asset('brand/stellar-logo-black.svg')} style={{ height: 13 }} alt="Stellar" /> · <Link to="/orgs">Organisations</Link></div>
      </div>
      <div className="right">
        <div className="panel">
          <div><h2>How a payment moves</h2><p className="pl">Every step is a contract call you can open on Stellar Expert.</p></div>
          <div className="flow">
            <div className="node"><span className="nic"><Wallet {...I} /></span><div className="stack"><span className="nk">Payer</span><span className="nv">Pays through the /pay link</span><span className="nmono">vault.deposit(from, token, W…, amount)</span></div></div>
            <ArrowDown {...I} style={{ alignSelf: 'center', color: 'var(--ink-300)' }} />
            <div className="node door"><span className="nic"><DoorOpen {...I} /></span><div className="stack"><span className="nk">The sub-account's W-address</span><span className="nv">Rules run in the same transaction</span><span className="nmono">splits → time locks → free balance → sweeps</span></div></div>
            <ArrowDown {...I} style={{ alignSelf: 'center', color: 'var(--ink-300)' }} />
            <div className="node"><span className="nic"><Split {...I} /></span><div className="stack"><span className="nk">Destinations</span><span className="nv">Other sub-accounts, beneficiaries, sweeps</span><span className="nmono">every leg is a contract event</span></div></div>
          </div>
          <div className="node"><span className="nic"><ShieldCheck {...I} /></span><div className="stack"><span className="nk">Guardian</span><span className="nv" style={{ fontSize: 15 }}>Your key signs day to day. A post-quantum ML-DSA-65 seed can take over after a delay.</span></div></div>
        </div>
      </div>
    </div>
  );
}
