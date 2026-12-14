import { useState } from 'react';
import { asset, payUrl } from '../lib/live.ts';
import { useParams } from 'react-router-dom';
import { Keypair } from '@stellar/stellar-sdk';
import { parseW } from '@doorbell/sdk';
import { Clock, DoorOpen, KeyRound, ShieldCheck, Split, Wallet } from 'lucide-react';
import { useApp, useAsync } from '../state.tsx';
import { ActionButton, AddrGroups, I, Qr, TxLink, explainError } from '../ui.tsx';
import { friendbot, localSigner, saveLocalKey, storedLocalKey } from '../lib/signer.ts';
import { addr, payDeposit, readConfig, readSub, tokenBalance } from '../lib/vault.ts';
import { view, type Sent } from '../lib/tx.ts';
import { TOKENS, expertContract } from '../lib/net.ts';
import { fmtAmount, parseAmount, trunc } from '../lib/format.ts';

export default function Pay() {
  const { w = '' } = useParams();
  const app = useApp();
  let target: { vaultId: string; subId: bigint } | undefined;
  try { target = parseW(w); } catch { target = undefined; }
  const info = useAsync(async () => {
    if (!target) throw new Error('This link does not contain a valid W-address.');
    const [sub, cfg] = await Promise.all([readSub(target.vaultId, target.subId), readConfig(target.vaultId)]);
    if (!sub) throw new Error('No sub-account #' + target.subId + ' in this vault.');
    const tokens = TOKENS.filter((t) => cfg.tokens.includes(t.id));
    const mins = await Promise.all(tokens.map((t) => view<bigint | undefined>(target!.vaultId, 'min_credit', [addr(t.id)])));
    return { sub, tokens: tokens.map((t, i) => ({ ...t, min: BigInt(mins[i] ?? 0n) })), paused: cfg.paused };
  }, [w]);
  const [tok, setTok] = useState(TOKENS[0].id);
  const [amt, setAmt] = useState('');
  const [busy, setBusy] = useState<string>();
  const [err, setErr] = useState<string>();
  const [paid, setPaid] = useState<Sent>();
  const payer = app.signer;
  const bal = useAsync(async () => (payer ? tokenBalance(tok, payer.address) : undefined), [payer?.address, tok, paid?.hash]);
  const t = info.data?.tokens.find((x) => x.id === tok) ?? info.data?.tokens[0];
  const amount = parseAmount(amt);
  const tooSmall = amount !== undefined && t && amount < t.min;
  const url = payUrl(w);
  const local = async (kp: Keypair, fund: boolean) => {
    setErr(undefined);
    try { if (fund) { setBusy('Funding a testnet key with Friendbot'); await friendbot(kp.publicKey()); } saveLocalKey(kp); app.useLocal(localSigner(kp)); } catch (e) { setErr(explainError(e)); } finally { setBusy(undefined); }
  };
  const existing = storedLocalKey();

  return (
    <div className="pay">
      <header className="ph"><img src={asset('brand/logo-wordmark.svg')} alt="Doorbell" /><span className="faint">/pay</span><span style={{ flex: 1 }} /><span className="net-pill"><span className="dot" />Stellar testnet</span></header>
      <main className="pm">
        {info.error ? <div className="card card-pad" style={{ maxWidth: 520 }}><b>This payment link does not work</b><p className="muted" style={{ marginTop: 6 }}>{info.error}</p></div> : !info.data ? <div className="faint">Reading the receiver from the chain…</div> : (
          <div className="sheet">
            <div className="col-l">
              <div className="payee"><div className="pe-av"><DoorOpen {...I} size={22} /></div><div className="stack"><span className="faint" style={{ fontSize: 13 }}>You are paying</span><b className="pe-name">{info.data.sub.label}</b><span className="faint" style={{ fontSize: 13 }}>sub-account #{String(target!.subId)} of vault <a href={expertContract(target!.vaultId)} target="_blank" rel="noreferrer" className="mono">{trunc(target!.vaultId, 5, 4)}</a></span></div></div>
              <div className="divider" />
              {paid ? (
                <div className="gap3">
                  <span className="badge badge-success" style={{ alignSelf: 'flex-start' }}>Paid</span>
                  <b style={{ fontSize: 20 }} className="num">{amt} {t?.symbol}</b>
                  <span className="muted">Confirmed in ledger {paid.ledger.toLocaleString()}. The receiver's rules ran in the same transaction.</span>
                  <TxLink hash={paid.hash} label="View the transaction on Stellar Expert" />
                  <button className="btn btn-secondary" style={{ alignSelf: 'flex-start' }} onClick={() => { setPaid(undefined); setAmt(''); }}>Make another payment</button>
                </div>
              ) : (
                <>
                  <div className="field"><span className="label">Amount</span>
                    <div className="amt-row"><input inputMode="decimal" placeholder="0.00" value={amt} onChange={(e) => setAmt(e.target.value)} />
                      <select value={t?.id} onChange={(e) => setTok(e.target.value)}>{info.data.tokens.map((x) => <option key={x.id} value={x.id}>{x.symbol}</option>)}</select></div>
                    <span className="hint">{t ? 'Minimum ' + fmtAmount(t.min) + ' ' + t.symbol + ' (min_credit). ' : ''}{payer && bal.data !== undefined ? 'You have ' + fmtAmount(bal.data) + ' ' + t?.symbol + '. ' : ''}Network fee is paid in XLM from your key.</span>
                  </div>
                  {!payer ? (
                    <div className="gap3" style={{ gap: 8 }}>
                      <button className="btn btn-primary btn-lg btn-block" disabled={!!busy} onClick={async () => { setErr(undefined); try { await app.connectWallet(); } catch (e) { setErr(explainError(e)); } }}><Wallet {...I} />Connect a wallet to pay</button>
                      <button className="btn btn-secondary btn-block" disabled={!!busy} onClick={() => (existing ? local(existing, false) : local(Keypair.random(), true))}><KeyRound {...I} />{busy ?? (existing ? 'Use this browser\'s testnet key' : 'Use a throwaway testnet key')}</button>
                      <span className="hint" style={{ textAlign: 'center' }}>Freighter, xBull, Albedo or LOBSTR through Stellar Wallets Kit.</span>
                    </div>
                  ) : (
                    <ActionButton className="btn btn-primary btn-lg btn-block" label={'Pay ' + (amount ? amt : '') + ' ' + (t?.symbol ?? '')} disabled={!amount || !!tooSmall || info.data.paused || (bal.data !== undefined && amount > bal.data)}
                      run={async (stage) => { const r = await payDeposit(payer, target!.vaultId, t!.id, w, amount!, stage); setPaid(r); return r; }} />
                  )}
                  {payer && <span className="hint">Paying from <span className="mono">{trunc(payer.address, 6, 4)}</span> ({payer.label}) · <button className="link-btn" style={{ fontSize: 12 }} onClick={() => app.disconnect()}>switch</button></span>}
                  {tooSmall && <span className="err">Below the minimum for {t?.symbol}.</span>}
                  {err && <span className="err">{err}</span>}
                  <div className="callout callout-neutral"><DoorOpen {...I} /><span>This is a Doorbell smart account. Your payment is one contract call, <span className="mono">deposit</span>: when it confirms (about 5 seconds), the receiver's own rules run automatically. You only pay once.</span></div>
                </>
              )}
            </div>
            <div className="col-r">
              <span className="label">Open this page on another device</span>
              <Qr text={url} size={168} />
              <div className="field"><span className="label">W-address</span><AddrGroups a={w} small /></div>
              <span className="hint">W-addresses take contract payments only: a classic wallet "send" cannot reach this address. Pay on this page, or call the contract yourself:</span>
              <pre className="cmd">{'stellar contract invoke --network testnet \\\n  --id ' + target!.vaultId + ' --source <you> -- deposit \\\n  --from <you> --token ' + (t?.id ?? '') + ' \\\n  --to ' + w + ' --amount <units>'}</pre>
            </div>
          </div>
        )}
        <div className="trust"><span><Clock {...I} />Settles in one ledger on Stellar</span><span><Split {...I} />The receiver's rules run on-chain, in your transaction</span><span><ShieldCheck {...I} />Funds go straight to the receiver's vault contract</span></div>
      </main>
      <footer className="pf"><span className="row">Built on <img src={asset('brand/stellar-logo-black.svg')} style={{ height: 13 }} alt="Stellar" /></span><span>Testnet only.</span></footer>
    </div>
  );
}
