// Client-side mirrors of the vault's validation, for instant feedback in the
// rules editor and the policy page. The contract re-checks everything; these
// must agree with it exactly, which apps/web/test/validate.test.ts proves
// against golden vectors produced by the contract's own code
// (contracts/vault/golden/validation-vectors.json).
import type { Rule, SpendPolicy } from '@doorbell/sdk';

export const BPS_DENOM = 10_000;
export const MAX_RULES = 8;
export const MAX_SHARES = 8;
export const MAX_ROUTES = 16;
export const MAX_LOCK_SECS = 10n * 365n * 24n * 60n * 60n;
export const MAX_ALLOWED_DESTS = 8;

export interface RuleCtx {
  /** The sub-account being edited (0 while registering). */
  selfId: bigint;
  /** Every existing sub-account id. */
  subIds: bigint[];
  /** Ledger timestamp, seconds. */
  now: bigint;
  /** The vault itself may never be an external destination. */
  vaultId: string;
  /** config().tokens */
  allowedTokens: string[];
}

/** Vault error codes (error.rs) the rule and policy checks can return. */
export const ERR = { TokenNotAllowed: 3, TooManyRules: 8, BpsOutOfRange: 9, BpsSumTooHigh: 10, BadReleaseTime: 11, BadThreshold: 12, BadDest: 13, BadShares: 14, BadPolicy: 22, TooManyRoutes: 25 } as const;

const tokenOf = (r: Rule) => r.token;
const splitBps = (r: Rule) => (r.kind === 'split' ? r.bps : r.kind === 'beneficiaries' ? r.shares.reduce((a, s) => a + s.bps, 0) : 0);
const badBps = (bps: number) => !Number.isInteger(bps) || bps <= 0 || bps > BPS_DENOM;

/** Exact mirror of rules::validate: the vault error code it would return, or undefined when the rules are valid. Same checks, same order. */
export function contractRuleError(rules: Rule[], ctx: RuleCtx): number | undefined {
  if (rules.length > MAX_RULES) return ERR.TooManyRules;
  for (const r of rules) {
    const t = tokenOf(r);
    if (t !== undefined && !ctx.allowedTokens.includes(t)) return ERR.TokenNotAllowed;
    switch (r.kind) {
      case 'split':
        if (badBps(r.bps)) return ERR.BpsOutOfRange;
        if ('sub' in r.dest) {
          const id = r.dest.sub;
          if (id === 0n || id === ctx.selfId || !ctx.subIds.includes(id)) return ERR.BadDest;
        } else if (r.dest.external === ctx.vaultId) return ERR.BadDest;
        break;
      case 'beneficiaries':
        if (r.shares.length === 0 || r.shares.length > MAX_SHARES) return ERR.BadShares;
        for (const s of r.shares) {
          if (badBps(s.bps)) return ERR.BpsOutOfRange;
          if (s.to === ctx.vaultId) return ERR.BadDest;
        }
        break;
      case 'timeLock':
        if (badBps(r.bps)) return ERR.BpsOutOfRange;
        if (r.releaseAt <= ctx.now || r.releaseAt > ctx.now + MAX_LOCK_SECS) return ERR.BadReleaseTime;
        break;
      case 'sweepOver':
        if (r.threshold < 0n) return ERR.BadThreshold;
        if (r.dest === ctx.vaultId) return ERR.BadDest;
        break;
    }
  }
  const routes = rules.reduce((n, r) => n + (r.kind === 'split' || r.kind === 'sweepOver' ? 1 : r.kind === 'beneficiaries' ? r.shares.length : 0), 0);
  if (routes > MAX_ROUTES) return ERR.TooManyRoutes;
  const any = rules.filter((r) => tokenOf(r) === undefined).reduce((a, r) => a + splitBps(r), 0);
  if (any > BPS_DENOM) return ERR.BpsSumTooHigh;
  for (const r of rules) {
    const t = tokenOf(r);
    if (t === undefined) continue;
    const sum = any + rules.filter((q) => tokenOf(q) === t).reduce((a, q) => a + splitBps(q), 0);
    if (sum > BPS_DENOM) return ERR.BpsSumTooHigh;
  }
  return undefined;
}

const isAddr = (a: string) => /^[GC][A-Z2-7]{55}$/.test(a);

/** What the editor shows: address format first (the contract can't even decode a bad one), then the contract's own verdict in words. */
export function checkRules(rules: Rule[], ctx: RuleCtx, symbolOf: (token: string) => string = (t) => t.slice(0, 4) + '…'): string | undefined {
  for (const r of rules) {
    if (r.kind === 'split' && 'external' in r.dest && !isAddr(r.dest.external)) return 'Split destination must be a G… or C… address';
    if (r.kind === 'beneficiaries' && r.shares.some((s) => !isAddr(s.to))) return 'Every beneficiary needs a G… or C… address';
    if (r.kind === 'sweepOver' && !isAddr(r.dest)) return 'Sweep destination must be a G… or C… address';
  }
  const code = contractRuleError(rules, ctx);
  switch (code) {
    case undefined:
      return undefined;
    case ERR.TooManyRules:
      return 'At most ' + MAX_RULES + ' rules';
    case ERR.TokenNotAllowed:
      return 'A rule names a token this vault does not allow-list';
    case ERR.BpsOutOfRange:
      return 'Every percentage must be more than 0% and at most 100%';
    case ERR.BadDest:
      return rules.some((r) => r.kind === 'split' && 'sub' in r.dest && (r.dest.sub === ctx.selfId || !ctx.subIds.includes(r.dest.sub)))
        ? 'Pick another existing sub-account as the split destination'
        : 'The vault itself cannot be a payout destination';
    case ERR.BadShares:
      return 'A beneficiaries rule needs 1 to ' + MAX_SHARES + ' shares';
    case ERR.BadReleaseTime:
      return 'Lock release time must be in the future and at most 10 years out';
    case ERR.BadThreshold:
      return 'Sweep threshold must not be negative';
    case ERR.TooManyRoutes:
      return 'At most ' + MAX_ROUTES + ' payout routes (splits + beneficiaries + sweeps)';
    case ERR.BpsSumTooHigh: {
      const any = rules.filter((r) => !r.token).reduce((a, r) => a + splitBps(r), 0);
      const toks = [...new Set(rules.map(tokenOf).filter((t): t is string => !!t))];
      const worst = toks.map((t) => [t, any + rules.filter((r) => r.token === t).reduce((a, r) => a + splitBps(r), 0)] as const).sort((a, b) => b[1] - a[1])[0];
      return worst && worst[1] > any
        ? 'Splits and beneficiaries for ' + symbolOf(worst[0]) + ' add up to ' + worst[1] / 100 + '% (max 100%)'
        : 'Splits and beneficiaries add up to ' + any / 100 + '% (max 100%)';
    }
    default:
      return 'The contract would reject these rules (error #' + code + ')';
  }
}

/** Exact mirror of rules::validate_policy. */
export function policyError(p: SpendPolicy): number | undefined {
  if (p.perTxMax < 0n || p.periodMax < 0n || p.allowedDests.length > MAX_ALLOWED_DESTS) return ERR.BadPolicy;
  if (p.periodMax > 0n && p.periodSecs === 0n) return ERR.BadPolicy;
  return undefined;
}

/** Exact mirror of rules::policy_tightens: true when the new policy allows nothing the old one did not. */
export function policyTightens(n: SpendPolicy, o: SpendPolicy): boolean {
  const tighter = (a: bigint, b: bigint) => b === 0n || (a > 0n && a <= b);
  if (!tighter(n.perTxMax, o.perTxMax)) return false;
  if (o.periodMax > 0n && (n.periodMax === 0n || n.periodMax > o.periodMax || n.periodSecs < o.periodSecs)) return false;
  if (o.allowedDests.length && (!n.allowedDests.length || n.allowedDests.some((d) => !o.allowedDests.includes(d)))) return false;
  return true;
}
