import { useEffect, useState, type ReactNode } from 'react';
import { asset } from './lib/live.ts';
import { Link, useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import {
  Activity as ActivityIcon, Check, ChevronDown, Copy, DoorOpen, ExternalLink, KeyRound, LayoutDashboard, Loader2, RefreshCw, Server, Shield, Building2,
} from 'lucide-react';
import type { Rule } from '@doorbell/sdk';
import { useApp, useOrgData } from './state.tsx';
import { expertTx, tokenById } from './lib/net.ts';
import { fmtAmount, groups4, pct, trunc } from './lib/format.ts';
import type { Sent } from './lib/tx.ts';
import { TxError } from './lib/tx.ts';
import { keeperHealth } from './lib/vault.ts';

export const I = { size: 16, strokeWidth: 1.75, className: 'icon' } as const;

export function CopyBtn({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="copy-btn" title="Copy" onClick={(e) => { e.stopPropagation(); void navigator.clipboard?.writeText(text); setDone(true); setTimeout(() => setDone(false), 1200); }}>
      {done ? <Check {...I} size={14} /> : <Copy {...I} size={14} />}
    </button>
  );
}

export function Addr({ a, h = 6, t = 4, copy = true }: { a: string; h?: number; t?: number; copy?: boolean }) {
  return <span className="addr" title={a}>{trunc(a, h, t)}{copy && <CopyBtn text={a} />}</span>;
}

export function AddrGroups({ a, small }: { a: string; small?: boolean }) {
  const g = groups4(a);
  return (
    <div className="addr-block">
      <span className={'groups' + (small ? ' sm' : '')}>
        {g.map((x, i) => <span key={i} className={i < 2 || i >= g.length - 2 ? 'b' : ''}>{x}</span>)}
      </span>
      <span className="icon-btn"><CopyBtn text={a} /></span>
    </div>
  );
}

export function Qr({ text, size = 168 }: { text: string; size?: number }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    void QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, width: size, color: { dark: '#0F1E3DFF', light: '#FFFFFFFF' } }).then(setSvg);
  }, [text, size]);
  return <div className="qr" style={{ width: size + 14, height: size + 14 }} dangerouslySetInnerHTML={{ __html: svg }} />;
}

export function TxLink({ hash, label = 'Stellar Expert' }: { hash: string; label?: string }) {
  return <a className="explorer" href={expertTx(hash)} target="_blank" rel="noreferrer">{label}<ExternalLink {...I} size={12} /></a>;
}

export function Amt({ v, token, sign }: { v: bigint; token: string; sign?: boolean }) {
  const t = tokenById(token);
  return <span className={'num' + (sign && v > 0n ? ' pos' : '')}>{sign && v > 0n ? '+' : ''}{fmtAmount(v, t.decimals)} <span className="faint">{t.symbol}</span></span>;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="orb">{icon ?? <DoorOpen {...I} size={22} />}</div>
      <h3>{title}</h3>
      {children && <p style={{ maxWidth: 440 }}>{children}</p>}
      {action}
    </div>
  );
}

const ERRORS: Record<number, string> = {
  1: 'Not a keeper', 2: 'The vault is paused', 3: 'Token not allow-listed', 4: 'Invalid amount', 5: 'Already credited', 6: 'Vault would be insolvent', 7: 'Unknown sub-account',
  8: 'Too many rules (max 8)', 9: 'Percentage out of range', 10: 'Splits add up to more than 100% for a token', 11: 'Release time must be in the future (max 10 years)',
  12: 'Threshold must not be negative', 13: 'Bad destination', 14: 'A beneficiaries rule needs 1 to 8 shares', 15: 'Label too long (32 bytes)', 18: 'Not a W-address of this vault',
  21: 'Nothing to claim', 22: 'Invalid spending policy', 23: 'Below the token minimum', 25: 'Too many payout routes (max 16)', 26: 'Sub-account is frozen',
  27: 'Over the per-transaction limit', 28: 'Over the period limit', 29: 'Destination not on the allow-list', 30: 'Not enough free balance',
  31: 'No quarantined payment with this id',
};
export const explainError = (e: unknown): string => {
  const m = String((e as Error)?.message ?? e);
  const code = e instanceof TxError ? e.code : undefined;
  const short = m.length > 240 ? m.slice(0, 240) + '…' : m;
  return code !== undefined && ERRORS[code] ? ERRORS[code] + ' (contract error #' + code + ')' : short;
};

/** A button that runs one on-chain action and shows its progress and transaction link. */
export function ActionButton({ label, run, onDone, className = 'btn btn-primary', disabled, icon }: {
  label: string; run: (stage: (s: string) => void) => Promise<Sent | Sent[] | void>; onDone?: (r: Sent | Sent[] | void) => void; className?: string; disabled?: boolean; icon?: ReactNode;
}) {
  const [stage, setStage] = useState<string>();
  const [err, setErr] = useState<string>();
  const [hash, setHash] = useState<string[]>([]);
  const busy = stage !== undefined;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <button className={className} disabled={disabled || busy} onClick={async () => {
        setErr(undefined); setHash([]); setStage('Starting');
        try {
          const r = await run(setStage);
          const list = Array.isArray(r) ? r : r ? [r] : [];
          setHash(list.map((x) => x.hash));
          onDone?.(r);
        } catch (e) {
          setErr(explainError(e));
          if (e instanceof TxError && e.hash) setHash([e.hash]);
        } finally {
          setStage(undefined);
        }
      }}>
        {busy ? <Loader2 {...I} className="icon spin" /> : icon}{busy ? stage + '…' : label}
      </button>
      {err && <span className="err">{err}</span>}
      {hash.length > 0 && <span className="row wrap" style={{ gap: 10 }}>{!err && <span className="ok">Confirmed on testnet</span>}{hash.map((h) => <TxLink key={h} hash={h} label={'tx ' + h.slice(0, 8)} />)}</span>}
    </div>
  );
}

export const RULE_COLORS = { save: 'var(--rule-savings)', split: 'var(--rule-split-a)', shares: ['var(--rule-split-a)', 'var(--rule-split-b)', 'var(--rule-split-c)'], lock: 'var(--rule-lock)', sweep: 'var(--rule-sweep)', keep: 'var(--rule-remain)' };

export function ruleColor(r: Rule): string {
  switch (r.kind) {
    case 'split': return 'sub' in r.dest ? RULE_COLORS.save : RULE_COLORS.split;
    case 'beneficiaries': return RULE_COLORS.shares[1];
    case 'timeLock': return RULE_COLORS.lock;
    case 'sweepOver': return RULE_COLORS.sweep;
  }
}
export function describeRule(r: Rule, subLabel: (id: bigint) => string): { title: string; detail: string } {
  const tok = r.token ? tokenById(r.token).symbol : 'any token';
  switch (r.kind) {
    case 'split':
      return { title: pct(r.bps) + ' split', detail: 'to ' + ('sub' in r.dest ? subLabel(r.dest.sub) : trunc(r.dest.external)) + ' · ' + tok };
    case 'beneficiaries':
      return { title: r.shares.length + ' beneficiar' + (r.shares.length === 1 ? 'y' : 'ies'), detail: r.shares.map((s) => pct(s.bps) + ' ' + trunc(s.to, 4, 4)).join(', ') + ' · ' + tok };
    case 'timeLock':
      return { title: pct(r.bps) + ' time-locked', detail: 'until ' + new Date(Number(r.releaseAt) * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC · ' + tok };
    case 'sweepOver':
      return { title: 'Sweep above ' + fmtAmount(r.threshold, 7), detail: 'to ' + trunc(r.dest) + ' · ' + tok };
  }
}
export function RuleChip({ r, subLabel }: { r: Rule; subLabel: (id: bigint) => string }) {
  const d = describeRule(r, subLabel);
  return <span className="rule-chip" title={d.detail}><span className="sw" style={{ background: ruleColor(r) }} />{d.title}</span>;
}

// ---------------------------------------------------------------- app shell
const NAV: [string, ReactNode, string][] = [
  ['/overview', <LayoutDashboard {...I} />, 'Overview'],
  ['/subs', <DoorOpen {...I} />, 'Sub-accounts'],
  ['/activity', <ActivityIcon {...I} />, 'Activity'],
];
const NAV2: [string, ReactNode, string][] = [
  ['/recovery', <Shield {...I} />, 'Recovery'],
  ['/orgs', <Building2 {...I} />, 'Organisations'],
];

export function Shell({ active, crumbs, children }: { active: string; crumbs: ReactNode; children: ReactNode }) {
  const { org, signer } = useApp();
  const { snap, act, loading, reload } = useOrgData();
  const nav = useNavigate();
  const kh = snap && act ? keeperHealth(snap.config, act) : undefined;
  const initials = (org?.name ?? '?').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  const item = ([to, ic, label]: [string, ReactNode, string]) => (
    <Link key={to} to={to} className={active === to ? 'active' : ''}>{ic}{label}{to === '/subs' && snap && <span className="count">{snap.subs.length}</span>}</Link>
  );
  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand"><img src={asset('brand/logo-wordmark.svg')} alt="Doorbell" /></div>
        <div className="org-switch">
          <div className="org-avatar">{initials}</div>
          <div className="stack" style={{ minWidth: 0 }}>
            <span className="name">{org?.name}</span>
            <span className="sub mono">{org ? trunc(org.vaultId, 5, 4) : ''}</span>
          </div>
        </div>
        <nav className="nav">
          {NAV.map(item)}
          <div className="nav-label">Account security</div>
          {NAV2.map(item)}
        </nav>
        <div className="sidebar-foot">
          <div className="card" style={{ padding: 12, boxShadow: 'none', background: 'var(--bg-subtle)' }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="label row" style={{ fontSize: 12 }}><Server {...I} size={14} />Keeper</span>
              {kh ? (kh.pending.length ? <span className="badge badge-warning">{kh.pending.length} waiting</span> : <span className="badge badge-success">Up to date</span>) : <span className="badge badge-neutral">Reading…</span>}
            </div>
            <div className="hint" style={{ marginTop: 6 }}>{snap ? 'Ledger ' + snap.latestLedger.toLocaleString() : ''}</div>
          </div>
          <div className="built-on">Built on <img src={asset('brand/stellar-logo-black.svg')} alt="Stellar" style={{ height: 13 }} /></div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="crumbs">{crumbs}</div>
          <span className="spacer" />
          <button className="btn btn-ghost btn-sm" onClick={() => void reload()} title="Read the chain again">
            <RefreshCw {...I} size={14} className={'icon' + (loading ? ' spin' : '')} />{loading ? 'Reading chain' : 'Live from testnet'}
          </button>
          <span className="net-pill"><span className="dot" />Stellar testnet</span>
          {signer ? (
            <span className="wallet-chip" onClick={() => nav('/connect')} title={signer.address}>
              <span className="av"><KeyRound {...I} size={14} /></span>
              <span className="mono" style={{ fontSize: 12 }}>{trunc(signer.address, 5, 4)}</span>
              <span className="faint" style={{ fontSize: 12 }}>{signer.label}</span>
              <ChevronDown {...I} size={14} />
            </span>
          ) : <Link className="btn btn-secondary btn-sm" to="/connect">Connect</Link>}
        </header>
        <section className="content">{children}</section>
      </div>
    </div>
  );
}

export function PageHead({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>
      <span className="spacer" />
      {actions}
    </div>
  );
}

export function Loading({ what = 'Reading the chain' }: { what?: string }) {
  return <div className="empty"><Loader2 {...I} size={22} className="icon spin" /><span>{what}…</span></div>;
}
