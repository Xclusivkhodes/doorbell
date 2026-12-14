// Evidence history: every gate / e2e / ops run writes its own immutable,
// timestamped file under docs/evidence/runs/ and appends one line to
// docs/evidence/runs/index.json. The per-day files (docs/evidence/dayN-*.json)
// stay as the "latest result per key" view that the gate write-ups link to;
// older results are never lost because each run also lands in runs/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RunIndexEntry {
  /** ISO time the record was written. */
  at: string;
  /** Per-day evidence file the record also updates (latest view). */
  file: string;
  /** Key inside that file (e.g. "G1", "E2E1", "soak"). */
  key: string;
  /** Path of the immutable run file, relative to the evidence dir. */
  run: string;
  /** "PASS" / "FAIL" when the record carries a result field. */
  result?: string;
  /** Git commit of the checkout that produced it, when known. */
  commit?: string;
}

/** File-name-safe UTC timestamp: 2026-12-14T20-05-52-097Z. */
export const stamp = (d: Date): string => d.toISOString().replace(/[:.]/g, '-');

const slug = (s: string): string => s.replace(/\.json$/, '').replace(/[^A-Za-z0-9_-]+/g, '-');

/**
 * Writes one evidence record. Never overwrites a run file: if two records
 * land in the same millisecond the second gets a -2, -3, ... suffix.
 */
export function writeEvidence(
  dir: string,
  file: string,
  key: string,
  value: unknown,
  opts: { now?: Date; commit?: string } = {},
): RunIndexEntry {
  const now = opts.now ?? new Date();
  const runsDir = join(dir, 'runs');
  mkdirSync(runsDir, { recursive: true });

  const base = `${slug(file)}.${slug(key)}.${stamp(now)}`;
  let name = `${base}.json`;
  for (let i = 2; existsSync(join(runsDir, name)); i++) name = `${base}-${i}.json`;
  const result =
    value && typeof value === 'object' && typeof (value as { result?: unknown }).result === 'string'
      ? ((value as { result: string }).result)
      : undefined;
  const entry: RunIndexEntry = { at: now.toISOString(), file, key, run: `runs/${name}`, ...(result ? { result } : {}), ...(opts.commit ? { commit: opts.commit } : {}) };
  writeFileSync(join(runsDir, name), JSON.stringify({ ...entry, value }, null, 2) + '\n', { flag: 'wx' });

  const indexPath = join(runsDir, 'index.json');
  const index = existsSync(indexPath) ? (JSON.parse(readFileSync(indexPath, 'utf8')) as RunIndexEntry[]) : [];
  index.push(entry);
  writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n');

  const latestPath = join(dir, file);
  const latest = existsSync(latestPath) ? (JSON.parse(readFileSync(latestPath, 'utf8')) as Record<string, unknown>) : {};
  latest[key] = value;
  writeFileSync(latestPath, JSON.stringify(latest, null, 2) + '\n');
  return entry;
}
