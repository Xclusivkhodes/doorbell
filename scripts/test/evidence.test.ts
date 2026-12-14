import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stamp, writeEvidence } from '../lib/evidence.ts';

test('stamp is file-name safe and sortable', () => {
  assert.equal(stamp(new Date('2026-12-14T20:05:52.097Z')), '2026-12-14T20-05-52-097Z');
});

test('re-runs keep every record and index them; latest view holds the newest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-'));
  const t = new Date('2026-12-14T20:00:00.000Z');
  const a = writeEvidence(dir, 'day1-gates.json', 'G1', { result: 'PASS', hash: 'a' }, { now: t, commit: 'abc1234' });
  const b = writeEvidence(dir, 'day1-gates.json', 'G1', { result: 'FAIL', hash: 'b' }, { now: t });
  const c = writeEvidence(dir, 'day1-gates.json', 'G2', { result: 'PASS' }, { now: new Date('2026-12-14T20:01:00.000Z') });

  assert.notEqual(a.run, b.run, 'same millisecond must not overwrite');
  assert.match(b.run, /-2\.json$/);
  assert.equal(readdirSync(join(dir, 'runs')).filter((f) => f !== 'index.json').length, 3);

  const index = JSON.parse(readFileSync(join(dir, 'runs', 'index.json'), 'utf8'));
  assert.deepEqual(index.map((e: { key: string; result: string }) => [e.key, e.result]), [['G1', 'PASS'], ['G1', 'FAIL'], ['G2', 'PASS']]);
  assert.equal(index[0].commit, 'abc1234');

  const first = JSON.parse(readFileSync(join(dir, a.run), 'utf8'));
  assert.equal(first.value.hash, 'a');

  const latest = JSON.parse(readFileSync(join(dir, 'day1-gates.json'), 'utf8'));
  assert.equal(latest.G1.hash, 'b');
  assert.equal(latest.G2.result, 'PASS');
  void c;
});
