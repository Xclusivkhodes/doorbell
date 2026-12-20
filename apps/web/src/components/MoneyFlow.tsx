import { useId } from 'react';
import { CHANNEL_DARK, fmtPct, type Segment } from '../lib/routing.ts';
import { fmtDisplayAmount } from '../lib/format.ts';

export interface MoneyFlowProps {
  amount: bigint;
  symbol: string;
  decimals?: number;
  sourceLabel: string;
  sourceSub: string;
  segments: Segment[];
  /** Footer line, e.g. "Sweep above 2,500.00 XLM → GABC…9T1V" */
  sweep?: string;
  compact?: boolean;
  emptyNote?: string;
}

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const MONO = "'JetBrains Mono', monospace";
const DISP = "'Space Grotesk', sans-serif";
const SANS = "'IBM Plex Sans', sans-serif";

/**
 * The v2 obsidian money-routing schematic (ported from the design's moneyFlowSvg),
 * driven by live rules and previewDeposit output.
 */
export function MoneyFlow({ amount, symbol, decimals = 7, sourceLabel, sourceSub, segments, sweep, compact = false, emptyNote }: MoneyFlowProps) {
  const uid = useId().replace(/:/g, '');
  const n = Math.max(1, segments.length);
  const rowGap = compact ? 44 : 56;
  const startY = compact ? 26 : 36;
  const baseH = compact ? 214 : 262;
  const contentBottom = startY + (n - 1) * rowGap + 24;
  const h = Math.max(baseH, contentBottom + (sweep ? 40 : 14));
  const midY = startY + ((n - 1) * rowGap) / 2;
  const w = 860;
  const fmt = (v: bigint) => fmtDisplayAmount(v, decimals);
  const rows = segments.length ? segments : [{ channel: 'operating', label: 'Operating Balance', short: '', note: emptyNote ?? 'Available immediately', amount, pct: 100 } as Segment];

  return (
    <svg viewBox={'0 0 ' + w + ' ' + h} width="100%" role="img" aria-label={'Money routing for ' + fmt(amount) + ' ' + symbol} className="money-flow" style={{ display: 'block', height: 'auto' }} data-uid={uid}>
      {/* Incoming payment node */}
      <rect x="12" y={midY - 38} width="214" height="76" rx="2" fill="#141C17" stroke="#00D17A" strokeWidth="1.5" />
      <rect x="24" y={midY - 25} width="7" height="7" rx="1" fill="#00D17A" />
      <text x="37" y={midY - 18} fill="#9AA8A0" fontFamily={SANS} fontSize="11.5">{cut(sourceLabel, 28)}</text>
      <text x="24" y={midY + 6} fill="#FFFFFF" fontFamily={MONO} fontSize={fmt(amount).length > 12 ? 16 : 20} fontWeight="700">{fmt(amount)}</text>
      <text x="24" y={midY + 25} fill="#00D17A" fontFamily={MONO} fontSize="11">{cut(symbol + ' · ' + sourceSub, 30)}</text>

      {/* Connector In -> Smart Vault */}
      <line x1="226" y1={midY} x2="270" y2={midY} stroke="#00D17A" strokeWidth="2" />
      <polygon points={'272,' + midY + ' 264,' + (midY - 4.5) + ' 264,' + (midY + 4.5)} fill="#00D17A" />

      {/* Center Doorbell Smart Vault node */}
      <rect x="276" y={midY - 44} width="178" height="88" rx="2" fill="#101914" stroke="#364A3E" strokeWidth="1.5" />
      <rect x="276" y={midY - 44} width="178" height="4" fill="#00D17A" />
      <text x="292" y={midY - 19} fill="#FFFFFF" fontFamily={DISP} fontSize="15" fontWeight="700">Doorbell Vault</text>
      <text x="292" y={midY - 1} fill="#9AA8A0" fontFamily={SANS} fontSize="11.5">Runs all rules in</text>
      <text x="292" y={midY + 13} fill="#9AA8A0" fontFamily={SANS} fontSize="11.5">one ~5s transaction</text>
      <rect x="292" y={midY + 21} width="146" height="16" rx="1" fill="#19261E" />
      <text x="365" y={midY + 32} textAnchor="middle" fill="#00D17A" fontFamily={MONO} fontSize="10">100% ROUTED AUTOMATICALLY</text>

      {/* Outgoing branches */}
      {rows.map((s, idx) => {
        const y = startY + idx * rowGap;
        const color = CHANNEL_DARK[s.channel];
        const pctText = fmtPct(Math.round(s.pct * 10) / 10);
        return (
          <g key={idx}>
            <path d={'M 454 ' + midY + ' L 490 ' + midY + ' L 490 ' + y + ' L 542 ' + y} stroke={color} strokeWidth="2" fill="none" strokeOpacity="0.9" />
            <polygon points={'542,' + y + ' 534,' + (y - 4.5) + ' 534,' + (y + 4.5)} fill={color} />
            <rect x={pctText.length > 4 ? 494 : 498} y={y - 11} width={pctText.length > 4 ? 42 : 34} height="22" rx="2" fill="#141C17" stroke={color} strokeWidth="1" />
            <text x={pctText.length > 4 ? 515 : 515} y={y + 4} textAnchor="middle" fill="#FFFFFF" fontFamily={MONO} fontSize={pctText.length > 4 ? 9.5 : 11} fontWeight="600">{pctText}</text>

            <rect x="548" y={y - 19} width="300" height="38" rx="2" fill="#141C17" stroke="#25332B" strokeWidth="1" />
            <rect x="548" y={y - 19} width="4" height="38" fill={color} />
            <text x="564" y={y - 3} fill="#FFFFFF" fontFamily={DISP} fontSize="13.5" fontWeight="600">{cut(s.label, 22)}</text>
            <text x="564" y={y + 12} fill="#9AA8A0" fontFamily={SANS} fontSize="11.5">{cut(s.note, 30)}</text>
            <text x="834" y={y + 4} textAnchor="end" fill="#FFFFFF" fontFamily={MONO} fontSize="14" fontWeight="600">{fmt(s.amount)}</text>
          </g>
        );
      })}

      {sweep && (
        <g>
          <rect x="276" y={h - 26} width="572" height="22" rx="2" fill="#171324" stroke="#6E3BC2" strokeWidth="1" strokeOpacity="0.75" />
          <rect x="286" y={h - 18} width="6" height="6" rx="1" fill="#9D72EB" />
          <text x="300" y={h - 11} fill="#D6C6F7" fontFamily={SANS} fontSize="11.5" fontWeight="500">{cut('Overflow rule: ' + sweep, 78)}</text>
          <text x="836" y={h - 11} textAnchor="end" fill="#9D72EB" fontFamily={MONO} fontSize="10.5">RUNS AFTER SPLITS</text>
        </g>
      )}
    </svg>
  );
}

/** Scroll container so the schematic stays legible on narrow screens. */
export function MoneyFlowScroll(props: MoneyFlowProps) {
  return <div className="flow-scroll"><MoneyFlow {...props} /></div>;
}
