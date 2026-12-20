import { useState } from 'react';
import { asset, payUrl } from '../lib/live.ts';
import { useParams } from 'react-router-dom';
import { Keypair } from '@stellar/stellar-sdk';
import { parseW } from '@doorbell/sdk';
import { KeyRound, Wallet } from 'lucide-react';
import { useApp, useAsync } from '../state.tsx';
import { ActionButton, I, PublicTopbar, Qr, TxLink, explainError } from '../ui.tsx';
import { friendbot, localSigner, saveLocalKey, storedLocalKey } from '../lib/signer.ts';
import { addr, payDeposit, readConfig, readSub, tokenBalance } from '../lib/vault.ts';
import { view, type Sent } from '../lib/tx.ts';
import { TOKENS, expertContract } from '../lib/net.ts';
import { fmtDisplayAmount, parseAmount, trunc } from '../lib/format.ts';
import { WGroups, W_COPY } from './SubDetail.tsx';

export default function Pay() {
  const { w = '' } = useParams();
  const app = useApp();
  let target: { vaultId: string; subId: bigint } | undefined;
  try { target = parseW(w); } catch { target = undefined; }
  const info = useAsync(async () => {
    if (!target) throw new Error('This link does not contain a valid W-address.');
    const [sub, cfg] = await Promise.all([readSub(target.vaultId, target.subId), readConfig(target.vaultId)]);
    if (!sub) throw new Error('No payment link #' + target.subId + ' in this vault.');
    const tokens = TOKENS.filter((t) => cfg.tokens.includes(t.id));
    const mins = await Promise.all(tokens.map((t) => view<bigint | undefined>(target!.vaultId, 'min_credit', [addr(t.id)])));
    return { sub, tokens: tokens.map((t, i) => ({ ...t, min: BigInt(mins[i] ?? 0n) })), paused: cfg.paused };
  }, [w]);
  const [tokChoice, setTok] = useState<string>();
  const [amt, setAmt] = useState('');
  const [busy, setBusy] = useState<string>();
  const [err, setErr] = useState<string>();
  const [paid, setPaid] = useState<Sent>();
  const payer = app.signer;
  const tokens = info.data?.tokens ?? [];
  const tok = tokChoice && tokens.some((x) => x.id === tokChoice) ? tokChoice : (tokens.find((x) => x.symbol === 'XLM') ?? tokens[0])?.id ?? TOKENS[0].id;
  const bal = useAsync(async () => (payer ? tokenBalance(tok, payer.address) : undefined), [payer?.address, tok, paid?.hash]);
  const t = tokens.find((x) => x.id === tok) ?? tokens[0];
  const amount = parseAmount(amt);
  const tooSmall = amount !== undefined && t && amount < t.min;
  const url = payUrl(w);
  const local = async (kp: Keypair, fund: boolean) => {
    setErr(undefined);
    try { if (fund) { setBusy('Funding a testnet key with Friendbot'); await friendbot(kp.publicKey()); } saveLocalKey(kp); app.useLocal(localSigner(kp)); } catch (e) { setErr(explainError(e)); } finally { setBusy(undefined); }
  };
  const existing = storedLocalKey();
  const quick = [250n, 500n, 1000n, 2500n].map((n) => n * 10n ** BigInt(t?.decimals ?? 7));
  const active = info.data && !info.data.sub.frozen && !info.data.paused;

  return (
    <div className="pay">
      <PublicTopbar label="Verified Payment Link" />
      <main className="pay-main">
        {info.error ? <div className="sheet sheet-body" style={{ maxWidth: 520 }}><b>This payment link does not work</b><p className="muted" style={{ marginTop: 6 }}>{info.error}</p></div> : !info.data ? <div className="faint">Reading the receiver from Stellar Testnet…</div> : (
          <div className="pay-sheet">
            <div className="pay-left">
              <div>
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 18, borderBottom: '1px solid var(--db-border)' }}>
                  <div>
                    <div style={{ fontSize: 12.5, color: 'var(--db-ink-muted)', marginBottom: 3 }}>You are paying</div>
                    <h1 style={{ fontSize: 28, fontWeight: 700 }}>{info.data.sub.label}</h1>
                    <div style={{ fontSize: 13, color: 'var(--db-ink-secondary)', marginTop: 3 }}>Doorbell vault <a href={expertContract(target!.vaultId)} target="_blank" rel="noreferrer" className="mono">{trunc(target!.vaultId, 5, 4)}</a> · Verified Doorbell link</div>
                  </div>
                  {active ? <span className="tag tag-emerald"><span className="led dark" />Active link</span> : <span className="tag tag-warn">{info.data.paused ? 'Vault paused' : 'Link frozen'}</span>}
                </div>

                {paid ? (
                  <div className="stack" style={{ gap: 10, marginTop: 24 }}>
                    <span className="tag tag-emerald" style={{ alignSelf: 'flex-start' }}>Paid</span>
                    <b style={{ fontSize: 24 }} className="mono">{amount ? fmtDisplayAmount(amount) : amt} {t?.symbol}</b>
                    <span className="muted">Confirmed in ledger {paid.ledger.toLocaleString()}. The receiver's routing rules ran in the same transaction.</span>
                    <TxLink hash={paid.hash} label="Receipt & Stellar Expert proof" />
                    <button className="btn btn-outline" style={{ alignSelf: 'flex-start' }} onClick={() => { setPaid(undefined); setAmt(''); }}>Make another payment</button>
                  </div>
                ) : (
                  <>
                    <div style={{ marginTop: 24 }}>
                      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                        <label style={{ fontSize: 13, fontWeight: 600 }}>Payment amount</label>
                        <span style={{ fontSize: 12, color: 'var(--db-ink-muted)' }}>{payer && bal.data !== undefined ? <>Available in wallet: <span className="mono" style={{ color: 'var(--db-ink)', fontWeight: 600 }}>{fmtDisplayAmount(bal.data)} {t?.symbol}</span></> : t ? 'Minimum payment: ' + fmtDisplayAmount(t.min) + ' ' + t.symbol : ''}</span>
                      </div>
                      <div className="amt-box">
                        <input inputMode="decimal" placeholder="0.00" value={amt} onChange={(e) => setAmt(e.target.value)} aria-label="Payment amount" />
                        <select value={t?.id} onChange={(e) => setTok(e.target.value)} aria-label="Token">{tokens.map((x) => <option key={x.id} value={x.id}>{x.symbol}</option>)}</select>
                      </div>
                      <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
                        {quick.map((q) => <button key={String(q)} type="button" className={'tag quick-amt' + (amount === q ? ' tag-emerald' : '')} onClick={() => setAmt(String(q / 10n ** BigInt(t?.decimals ?? 7)))}>{fmtDisplayAmount(q)}</button>)}
                      </div>
                      {t && payer && bal.data !== undefined && <div className="hint" style={{ marginTop: 6 }}>Minimum payment: {fmtDisplayAmount(t.min)} {t.symbol}</div>}
                    </div>

                    <div style={{ marginTop: 24 }}>
                      {!payer ? (
                        <div className="stack" style={{ gap: 8 }}>
                          <button className="btn btn-emerald" style={{ width: '100%', height: 48, fontSize: 15.5 }} disabled={!!busy} onClick={async () => { setErr(undefined); try { await app.connectWallet(); } catch (e) { setErr(explainError(e)); } }}><Wallet {...I} />Connect a wallet to pay</button>
                          <button className="btn btn-outline" style={{ width: '100%' }} disabled={!!busy} onClick={() => (existing ? local(existing, false) : local(Keypair.random(), true))}><KeyRound {...I} />{busy ?? (existing ? "Use this browser's testnet key" : 'Use a throwaway testnet key')}</button>
                          <span className="hint" style={{ textAlign: 'center' }}>Freighter, xBull, Albedo or LOBSTR through Stellar Wallets Kit.</span>
                        </div>
                      ) : (
                        <ActionButton className="btn btn-emerald" label={'Pay ' + (amount ? fmtDisplayAmount(amount) + ' ' : '') + (t?.symbol ?? '') + ' now →'} disabled={!amount || !!tooSmall || !active || (bal.data !== undefined && amount > bal.data)}
                          run={async (stage) => { const r = await payDeposit(payer, target!.vaultId, t!.id, w, amount!, stage); setPaid(r); return r; }} />
                      )}
                      {payer && (
                        <div className="row" style={{ justifyContent: 'space-between', marginTop: 10, fontSize: 12.5, color: 'var(--db-ink-secondary)' }}>
                          <span>Paying from <span className="mono" style={{ color: 'var(--db-ink)', fontWeight: 600 }}>{trunc(payer.address, 4, 4)}</span> ({payer.label})</span>
                          <button className="link-btn" onClick={() => app.disconnect()}>Switch wallet</button>
                        </div>
                      )}
                      {tooSmall && <div className="err" style={{ marginTop: 6 }}>Below the minimum payment for {t?.symbol}.</div>}
                      {payer && bal.data !== undefined && amount !== undefined && amount > bal.data && <div className="err" style={{ marginTop: 6 }}>More than this wallet holds.</div>}
                      {err && <div className="err" style={{ marginTop: 6 }}>{err}</div>}
                    </div>

                    <div style={{ marginTop: 24, padding: '14px 16px', background: 'var(--db-canvas)', border: '1px solid var(--db-border)', borderRadius: 2 }}>
                      <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>One payment, automatically routed</div>
                      <p style={{ fontSize: 12.5, color: 'var(--db-ink-secondary)', lineHeight: 1.5 }}>You only pay once. When your payment confirms (~5 seconds), the recipient's Doorbell vault automatically runs their splits, savings locks, and sweeps in the same transaction.</p>
                    </div>
                  </>
                )}
              </div>

              <div className="powered-row" style={{ marginTop: 20, paddingTop: 14, borderTop: '1px solid var(--db-border)' }}>
                <span className="stellar-lockup"><span>Settled on</span><img src={asset('brand/stellar-logo-black.svg')} alt="Stellar" /></span>
                <span>Network fee paid in XLM · Testnet mode</span>
              </div>
            </div>

            <div className="pay-right flow-board">
              <div className="qr-desktop">
                <h2 style={{ fontSize: 18, fontWeight: 700, color: '#FFFFFF' }}>Scan to pay on mobile</h2>
                <p style={{ marginTop: 4, fontSize: 13, color: 'var(--db-ink-inverse-muted)' }}>Opens this exact Doorbell /pay link on another device.</p>
                <div style={{ marginTop: 20, display: 'flex', justifyContent: 'center' }}>
                  <div style={{ padding: 12, background: '#FFFFFF', border: '1px solid var(--db-obsidian-border)', borderRadius: 2 }}><QrBare text={url} size={176} /></div>
                </div>
                <div style={{ marginTop: 22 }}>
                  <div style={{ fontSize: 12, color: 'var(--db-ink-inverse-muted)', marginBottom: 7 }}>Vault routing address (W-address)</div>
                  <div className="w-dark"><WGroups a={w} dark /></div>
                  <p style={{ marginTop: 8, fontSize: 12, color: 'var(--db-ink-inverse-muted)', lineHeight: 1.45 }}>{W_COPY}</p>
                </div>
              </div>
              <div className="pay-mobile-qr">
                <div style={{ padding: 6, background: '#FFFFFF', borderRadius: 2, display: 'flex', justifyContent: 'center' }}><QrBare text={url} size={132} /></div>
                <div>
                  <div style={{ fontFamily: 'var(--db-font-display)', fontSize: 14, fontWeight: 700, color: '#fff' }}>W-address &amp; QR</div>
                  <div className="mono" style={{ marginTop: 6, fontSize: 11, lineHeight: 1.5, color: '#C8D3CC', wordBreak: 'break-all' }}><strong style={{ color: '#00D17A' }}>{w.slice(0, 4)}</strong>{w.slice(4, 8)}…<strong style={{ color: '#00D17A' }}>{w.slice(-4)}</strong></div>
                  <p style={{ marginTop: 6, fontSize: 11, color: 'var(--db-ink-inverse-muted)', lineHeight: 1.4 }}>{W_COPY}</p>
                </div>
              </div>
              <div style={{ paddingTop: 16, borderTop: '1px solid var(--db-obsidian-border)', display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: 'var(--db-ink-inverse-muted)' }}>
                <div className="row" style={{ color: '#fff' }}><span className="led" />Funds go directly to the recipient's smart vault</div>
                <div className="row"><span style={{ color: '#00D17A' }}>✓</span>Receipt &amp; Stellar Expert proof shown right after payment</div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

function QrBare({ text, size }: { text: string; size: number }) {
  return <Qr text={text} size={size} />;
}
