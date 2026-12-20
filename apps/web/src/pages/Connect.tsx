import { useState } from 'react';
import { LIVE_VAULT, asset } from '../lib/live.ts';
import { Link, useNavigate } from 'react-router-dom';
import { Keypair } from '@stellar/stellar-sdk';
import { ArrowRight, Link2, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { useApp, useAsync } from '../state.tsx';
import { Addr, explainError } from '../ui.tsx';
import { MoneyFlowScroll } from '../components/MoneyFlow.tsx';
import { friendbot, localSigner, saveLocalKey, storedLocalKey, forgetLocalKey } from '../lib/signer.ts';
import { readOrg, tokenBalance } from '../lib/vault.ts';
import { TOKENS, tokenById } from '../lib/net.ts';
import { fmtDisplayAmount, trunc } from '../lib/format.ts';
import { previewFor, referenceAmount, segmentsOf } from '../lib/routing.ts';
import { duration } from '../lib/format.ts';

/** The project's live setup vault, read straight from testnet for the explainer schematic. */
function useLiveFlow() {
  return useAsync(async () => {
    if (!LIVE_VAULT) return undefined;
    const snap = await readOrg(LIVE_VAULT.vaultId);
    const sub = [...snap.subs].sort((a, b) => b.rules.length - a.rules.length)[0];
    if (!sub) return { snap, sub: undefined };
    const token = snap.config.tokens.find((t) => tokenById(t).symbol === 'XLM') ?? snap.config.tokens[0];
    const amount = referenceAmount(tokenById(token).decimals);
    const labels = new Map(snap.subs.map((s) => [String(s.id), s.label]));
    const pv = previewFor(sub.rules, token, amount, undefined, snap.ledgerTime);
    const seg = segmentsOf(pv, sub.rules, amount, snap.ledgerTime, (id) => labels.get(String(id)) ?? 'Payment link #' + id);
    return { snap, sub, token, amount, ...seg };
  }, []);
}

export default function Connect() {
  const app = useApp();
  const nav = useNavigate();
  const [busy, setBusy] = useState<string>();
  const [err, setErr] = useState<string>();
  const [secret, setSecret] = useState('');
  const existing = storedLocalKey();
  const next = () => nav(app.org ? '/overview' : '/orgs');
  const bal = useAsync(async () => (app.signer ? tokenBalance(TOKENS[0].id, app.signer.address) : undefined), [app.signer?.address]);
  const live = useLiveFlow();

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

  const d = live.data;
  const sym = d && 'token' in d && d.token ? tokenById(d.token).symbol : '';
  const sweepRule = d?.sub?.rules.find((r) => r.kind === 'sweepOver');
  const delay = d?.snap.guardian ? duration(Number(d.snap.guardian.delay)) : undefined;

  return (
    <div className="connect">
      <div className="left">
        <div>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 44 }}>
            <div className="brand-lockup">
              <img src={asset('brand/logo-mark.svg')} width={28} height={28} alt="" />
              <span className="word" style={{ color: 'var(--db-ink)', fontSize: 22 }}>doorbell</span>
            </div>
            <span className="tag tag-emerald"><span className="led dark" />Stellar Testnet · Live on-chain data</span>
          </div>

          <div className="hero">
            <h1>One smart vault.<br />Every client payment routes itself.</h1>
            <p className="lede">Give each client or contractor their own payment link. The instant money lands, automatic rules split reserves, pay teammates, lock savings, and sweep excess to treasury — backed by a quantum-safe recovery key.</p>
          </div>

          <div className="connect-sheet">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
              <span style={{ fontFamily: 'var(--db-font-display)', fontSize: 16, fontWeight: 700 }}>Open your vault</span>
              <span style={{ fontSize: 12, color: 'var(--db-ink-muted)' }}>Testnet only · No mainnet funds</span>
            </div>
            {app.signer ? (
              <div className="stack" style={{ gap: 8 }}>
                <div className="kv"><span className="k">Connected key</span><Addr a={app.signer.address} h={8} t={6} /></div>
                <div className="kv"><span className="k">Signed with</span><span>{app.signer.label}</span></div>
                <div className="kv"><span className="k">XLM balance</span><span className="mono">{bal.data !== undefined ? fmtDisplayAmount(bal.data) : '…'}</span></div>
                <div className="row" style={{ marginTop: 6 }}>
                  <button className="btn btn-primary btn-lg" style={{ flex: 1 }} onClick={next}>Continue to your vault <ArrowRight size={14} /></button>
                  <button className="btn btn-outline btn-lg" onClick={() => app.disconnect()}>Disconnect</button>
                </div>
                <Link to="/orgs" className="link" style={{ fontSize: 12.5 }}>Manage vaults</Link>
              </div>
            ) : (
              <>
                <div className="stack" style={{ gap: 10 }}>
                  <button className="btn btn-primary btn-lg" style={{ width: '100%', justifyContent: 'space-between', padding: '0 16px' }} disabled={!!busy}
                    onClick={async () => { setErr(undefined); try { await app.connectWallet(); next(); } catch (e) { setErr(explainError(e)); } }}>
                    <span>Connect Stellar Wallet</span>
                    <span className="row" style={{ fontSize: 12, fontWeight: 400, color: '#9AA8A0' }}>Freighter · xBull · Lobstr <ArrowRight size={14} /></span>
                  </button>
                  {LIVE_VAULT && (
                    <button className="btn btn-emerald btn-lg" style={{ width: '100%', justifyContent: 'space-between', padding: '0 16px' }} disabled={!!busy} onClick={() => void exploreLive()}>
                      <span>{busy && busy.startsWith('Funding') ? busy + '…' : 'Explore the live vault'}</span>
                      <span style={{ fontSize: 12, fontWeight: 400, color: '#D5F2E6' }}>No wallet needed · funded on testnet</span>
                    </button>
                  )}
                  {existing ? (
                    <button className="btn btn-outline" style={{ width: '100%', justifyContent: 'space-between', padding: '0 14px' }} disabled={!!busy} onClick={() => useLocal(existing, false)}>
                      <span>Use this browser's testnet key</span><span className="mono" style={{ fontSize: 12 }}>{trunc(existing.publicKey(), 6, 4)}</span>
                    </button>
                  ) : (
                    <button className="btn btn-outline" style={{ width: '100%', justifyContent: 'space-between', padding: '0 14px' }} disabled={!!busy} onClick={() => useLocal(Keypair.random(), true)}>
                      <span>{busy && !LIVE_VAULT ? busy + '…' : 'New throwaway testnet key'}</span><span style={{ fontSize: 12, fontWeight: 400, color: 'var(--db-ink-muted)' }}>Funded by Friendbot</span>
                    </button>
                  )}
                </div>
                <div className="row" style={{ gap: 8, marginTop: 12 }}>
                  <input className="input mono" style={{ fontSize: 12.5 }} placeholder="Or paste a testnet secret key (S…)" value={secret} onChange={(e) => setSecret(e.target.value.trim())} />
                  <button className="btn btn-outline" disabled={!secret || !!busy} onClick={() => { try { const kp = Keypair.fromSecret(secret); setSecret(''); void useLocal(kp, true); } catch { setErr('That is not a valid Stellar secret key.'); } }}>Use key</button>
                </div>
                {existing && <div style={{ marginTop: 8 }}><button className="link-btn" onClick={() => { forgetLocalKey(); location.reload(); }}>Forget this browser's key</button></div>}
              </>
            )}
            {err && <div className="err" style={{ marginTop: 8 }}>{err}</div>}
            {LIVE_VAULT && !app.signer && <div className="hint" style={{ marginTop: 8 }}>Explore the live vault opens the project's own testnet vault with {existing ? "this browser's key" : 'a new throwaway testnet key'}. You can read everything; changes need the vault's main key.</div>}
            <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--db-border)', fontSize: 12, color: 'var(--db-ink-secondary)' }}>
              Paying someone? Open their <strong style={{ color: 'var(--db-ink)' }}>/pay</strong> link directly — no account needed.
            </div>
          </div>
        </div>

        <div className="powered-row" style={{ marginTop: 0, paddingTop: 16, borderTop: '1px solid var(--db-border)' }}>
          <span className="stellar-lockup"><span>Built on</span><img src={asset('brand/stellar-logo-black.svg')} alt="Stellar" /></span>
          <span>Keys stay in your browser · <Link to="/orgs">Open-source smart vault</Link></span>
        </div>
      </div>

      <div className="right flow-board">
        <div>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 18, borderBottom: '1px solid var(--db-obsidian-border)' }}>
            <div>
              <h2 style={{ fontSize: 22, fontWeight: 700, color: '#FFFFFF' }}>How money routes the moment a client pays</h2>
              <p style={{ marginTop: 4, fontSize: 13.5, color: 'var(--db-ink-inverse-muted)' }}>
                {d?.sub ? <>Live from Stellar Testnet: the routing rules saved on “{d.sub.label}”, applied to a {fmtDisplayAmount(d.amount ?? 0n)} {sym} payment — every split settles in ~5 seconds.</> : LIVE_VAULT ? 'Reading the live vault from Stellar Testnet…' : 'Every split, lock and sweep settles in one ~5 second transaction.'}
              </p>
            </div>
            {d?.sub && <span className="flow-tag">LIVE ON TESTNET · {d.sub.rules.length} RULE{d.sub.rules.length === 1 ? '' : 'S'}</span>}
          </div>
          <div style={{ marginTop: 26 }}>
            {d?.sub ? (
              <MoneyFlowScroll amount={d.amount!} symbol={sym} sourceLabel="Client pays link" sourceSub={'/pay/' + trunc(d.sub.w, 4, 4)} segments={d.segments!}
                sweep={sweepRule && sweepRule.kind === 'sweepOver' ? 'Sweep above ' + fmtDisplayAmount(sweepRule.threshold) + ' ' + sym + ' → ' + trunc(sweepRule.dest, 4, 4) : undefined} />
            ) : (
              <div className="flow-empty">{live.error ? 'Could not read the live vault right now: ' + live.error : LIVE_VAULT ? 'Reading the live vault…' : 'Open the live vault to see its real routing rules here.'}</div>
            )}
          </div>
        </div>

        <div className="pillars">
          <div>
            <div className="ph" style={{ color: '#00D17A' }}><Link2 size={14} /><span>Unique link per client</span></div>
            <p>Create separate payment links for retainers, contractors, or grants — all managed inside one vault.</p>
          </div>
          <div>
            <div className="ph"><SlidersHorizontal size={14} /><span>Splits, locks &amp; sweeps</span></div>
            <p>Set reserves, instant payouts, time-locked savings, and treasury overflow rules with live math preview.</p>
          </div>
          <div>
            <div className="ph"><ShieldCheck size={15} /><span>Quantum-safe backup key</span></div>
            <p>Lose your main wallet? Your post-quantum backup key can take over{delay ? ' after a ' + delay + ' safety delay' : ' after a safety delay'} you can cancel anytime.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
