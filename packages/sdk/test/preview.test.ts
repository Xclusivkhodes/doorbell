import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { previewDeposit, type Rule, type SubBalance } from '../src/index.ts';

// Golden vectors produced by the real contract engine
// (contracts/vault/src/test.rs golden_preview_vectors). The preview must agree
// with the engine to the unit, for every step of every scenario.
const golden = JSON.parse(readFileSync(new URL('../../../contracts/vault/golden/preview-vectors.json', import.meta.url), 'utf8'));
const SAVE = 1n; // the scenario registers the "save" sub first

function toRule(j: any): Rule {
  const token = j.token ?? undefined;
  switch (j.kind) {
    case 'split': return { kind: 'split', token, bps: j.bps, dest: j.dest.sub ? { sub: SAVE } : { external: j.dest.external } };
    case 'beneficiaries': return { kind: 'beneficiaries', token, shares: j.shares };
    case 'timeLock': return { kind: 'timeLock', token, bps: j.bps, releaseAt: BigInt(j.releaseAt) };
    case 'sweepOver': return { kind: 'sweepOver', token, threshold: BigInt(j.threshold), dest: j.dest };
  }
  throw new Error('unknown rule ' + j.kind);
}

test('golden vectors cover enough of the engine', () => {
  const steps = golden.scenarios.flatMap((s: any) => s.steps);
  assert.ok(golden.scenarios.length >= 40);
  assert.ok(steps.length >= 100, String(steps.length));
});

for (const s of golden.scenarios) {
  test('preview matches engine: ' + s.name, () => {
    const rules = s.rules.map(toRule);
    const bal: Record<string, SubBalance> = { A: { free: 0n, locked: [] }, B: { free: 0n, locked: [] } };
    s.steps.forEach((st: any, k: number) => {
      const p = previewDeposit(rules, st.token, BigInt(st.amount), bal[st.token]!, BigInt(st.at));
      bal[st.token] = p.balance;
      const where = s.name + ' step ' + k;
      assert.equal(p.balance.free.toString(), st.expect.free, where + ' free');
      assert.deepEqual(p.balance.locked.map((t) => ({ releaseAt: t.releaseAt.toString(), amount: t.amount.toString() })), st.expect.locked, where + ' locked');
      const toSave = p.legs.reduce((a, l) => a + (l.kind === 'split' && 'sub' in l.dest ? l.amount : 0n), 0n);
      assert.equal(toSave.toString(), st.expect.toSave, where + ' toSave');
      const ext = [0n, 0n, 0n, 0n];
      for (const l of p.legs) {
        const to = l.kind === 'share' || l.kind === 'sweep' ? l.to : l.kind === 'split' && 'external' in l.dest ? l.dest.external : null;
        if (to) ext[Number(to.slice(1))]! += (l as { amount: bigint }).amount;
      }
      assert.deepEqual(ext.map(String), st.expect.external, where + ' external');
      // conservation within the deposit
      const out = p.applied.toSubs + p.applied.paidOut + p.applied.locked + p.applied.kept;
      assert.equal(out, BigInt(st.amount), where + ' conservation');
    });
  });
}
