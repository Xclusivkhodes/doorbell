export function fmtAmount(v: bigint, decimals = 7, maxFrac = 2): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = a / base;
  let frac = (a % base).toString().padStart(decimals, '0');
  // show at least maxFrac digits, more only when needed to stay exact
  frac = frac.replace(/0+$/, '');
  if (frac.length < maxFrac) frac = frac.padEnd(maxFrac, '0');
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-' : '') + w + (frac ? '.' + frac : '');
}
export function parseAmount(s: string, decimals = 7): bigint | undefined {
  const t = s.trim().replace(/,/g, '');
  if (!/^\d*(\.\d*)?$/.test(t) || t === '' || t === '.') return undefined;
  const [w, f = ''] = t.split('.');
  if (f.length > decimals) return undefined;
  return BigInt(w || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
}
export const trunc = (a: string, h = 6, t = 4) => (a.length <= h + t + 1 ? a : a.slice(0, h) + '…' + a.slice(-t));
export const groups4 = (a: string) => a.match(/.{1,4}/g) ?? [];
export function ago(ts: number | undefined, now = Date.now()): string {
  if (!ts) return '';
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' d ago';
}
export function duration(secs: number): string {
  if (secs <= 0) return '0s';
  const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return [d && d + 'd', h && h + 'h', m && m + 'm', !d && !h && s && s + 's'].filter(Boolean).join(' ') || '0s';
}
export const pct = (bps: number) => (bps / 100).toFixed(bps % 100 ? 2 : 0) + '%';
export const utc = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

/** Primary UI amount: always exactly 2 decimals, rounded half-up (1,358.19). */
export function fmtDisplayAmount(v: bigint, decimals = 7): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const unit = 10n ** BigInt(Math.max(0, decimals - 2));
  const cents = decimals >= 2 ? (a + unit / 2n) / unit : a * 10n ** BigInt(2 - decimals);
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, '0');
  return (neg && (whole !== 0n || frac !== '00') ? '-' : '') + whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + frac;
}
/** On-chain proof amount: full stroop precision, always 7 decimals (1,358.1944642). */
export function fmtExactAmount(v: bigint, decimals = 7): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = (a / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-' : '') + whole + '.' + (a % base).toString().padStart(decimals, '0');
}
