import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Rule, SpendPolicy } from '@doorbell/sdk';
import { checkRules, contractRuleError, policyError, policyTightens, type RuleCtx } from '../src/lib/validate.ts';

// Produced by the contract's own rules::validate / validate_policy /
// policy_tightens (contracts/vault/src/test_golden_validation.rs).
const golden = JSON.parse(readFileSync(new URL('../../../contracts/vault/golden/validation-vectors.json', import.meta.url), 'utf8'));
const TOK: Record<string, string> = { A: 'TOKEN_A', B: 'TOKEN_B', U: 'TOKEN_UNLISTED' };
const ctx: RuleCtx = { selfId: BigInt(golden.selfId), subIds: golden.subIds.map(BigInt), now: BigInt(golden.now), vaultId: 'VAULT', allowedTokens: [TOK.A!, TOK.B!] };

function toRule(j: any): Rule {
  const token = j.token === null ? undefined : TOK[j.token];
  switch (j.kind) {
    case 'split': return { kind: 'split', token, bps: j.bps, dest: 'sub' in j.dest ? { sub: BigInt(j.dest.sub) } : { external: j.dest.external } };
    case 'beneficiaries': return { kind: 'beneficiaries', token, shares: j.shares };
    case 'timeLock': return { kind: 'timeLock', token, bps: j.bps, releaseAt: BigInt(j.releaseAt) };
    case 'sweepOver': return { kind: 'sweepOver', token, threshold: BigInt(j.threshold), dest: j.dest };
  }
  throw new Error('unknown rule kind ' + j.kind);
}
const toPolicy = (j: any): SpendPolicy => ({ perTxMax: BigInt(j.perTxMax), periodMax: BigInt(j.periodMax), periodSecs: BigInt(j.periodSecs), allowedDests: j.allowedDests });

test('golden validation vectors cover every rule error and both tighten verdicts', () => {
  const codes = new Set(golden.rules.map((v: any) => v.code));
  for (const c of [0, 3, 8, 9, 10, 11, 12, 13, 14, 25]) assert.ok(codes.has(c), 'no vector for code ' + c);
  assert.ok(golden.rules.length >= 400);
  const verdicts = new Set(golden.policies.map((p: any) => p.tightens));
  assert.deepEqual([...verdicts].sort(), [false, true]);
});

test('contractRuleError returns exactly the code rules::validate returned, for every vector', () => {
  const bad: string[] = [];
  golden.rules.forEach((v: any, i: number) => {
    const got = contractRuleError(v.rules.map(toRule), ctx) ?? 0;
    if (got !== v.code) bad.push(`#${i}: contract ${v.code}, mirror ${got}`);
  });
  assert.deepEqual(bad, []);
});

test('policyError and policyTightens match the contract for every vector', () => {
  const bad: string[] = [];
  golden.policies.forEach((v: any, i: number) => {
    const n = toPolicy(v.new);
    const o = toPolicy(v.old);
    if ((policyError(n) ?? 0) !== v.code) bad.push(`#${i} validate: contract ${v.code}, mirror ${policyError(n) ?? 0}`);
    if (policyTightens(n, o) !== v.tightens) bad.push(`#${i} tightens: contract ${v.tightens}, mirror ${policyTightens(n, o)}`);
  });
  assert.deepEqual(bad, []);
});

// Regressions the golden vectors caught in the first mirror (D10):
const G = 'GCMHJNPMPCDE2M77H5SRSZUD4UPC2NDBX23XSQJYNNTVTTUJCRK4G2E7';
const V = 'CDXMY65HXYOQSQQYRQ7LK4C2IZTTBITKF4NKOWFS6ZUUT6IFRZ67REJV';
const live: RuleCtx = { selfId: 2n, subIds: [1n, 2n], now: 1_000n, vaultId: V, allowedTokens: [TOK.A!] };

test('a 0% split or share is rejected (the contract needs 1..10000 bps)', () => {
  assert.match(checkRules([{ kind: 'split', bps: 0, dest: { sub: 1n } }], live)!, /more than 0%/);
  assert.match(checkRules([{ kind: 'beneficiaries', shares: [{ to: G, bps: 0 }] }], live)!, /more than 0%/);
  assert.match(checkRules([{ kind: 'timeLock', bps: 10_001, releaseAt: 2_000n }], live)!, /more than 0%/);
});

test('a lock more than 10 years out is rejected', () => {
  const tenYears = 10n * 365n * 86_400n;
  assert.equal(checkRules([{ kind: 'timeLock', bps: 100, releaseAt: 1_000n + tenYears }], live), undefined);
  assert.match(checkRules([{ kind: 'timeLock', bps: 100, releaseAt: 1_001n + tenYears }], live)!, /10 years/);
});

test('the vault itself is never a payout destination; unlisted tokens are refused', () => {
  assert.match(checkRules([{ kind: 'sweepOver', threshold: 0n, dest: V }], live)!, /vault itself/);
  assert.match(checkRules([{ kind: 'split', bps: 100, dest: { external: V } }], live)!, /vault itself/);
  assert.match(checkRules([{ kind: 'split', token: TOK.B, bps: 100, dest: { sub: 1n } }], live)!, /allow-list/);
});

test('per-token split sums count every allow-listed token, not just XLM and USDC', () => {
  const msg = checkRules([
    { kind: 'split', bps: 6_000, dest: { sub: 1n } },
    { kind: 'split', token: TOK.A, bps: 5_000, dest: { external: G } },
  ], live, () => 'DBQ');
  assert.match(msg!, /DBQ add up to 110%/);
});

test('address format is checked before anything else', () => {
  assert.match(checkRules([{ kind: 'split', bps: 100, dest: { external: 'not-an-address' } }], live)!, /G… or C…/);
});
