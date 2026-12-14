import { Address, Operation, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import {
  controllerScVal, decodeGuardianEvent, decodeTransfer, decodeVaultEvent, guardianConstructorArgs, ledgerOfEventId, policyScVal,
  rawEvent, rulesScVal, wAddress, type Controller, type DecodedEvent, type IncomingTransfer, type Rule, type SpendPolicy,
  type SubBalance,
} from '@doorbell/sdk';
import { registerToken, server, tokenById, TOKENS } from './net.ts';
import { call, invoke, view, type Sent } from './tx.ts';
import type { Signer } from './signer.ts';

export const u64 = (v: bigint | number) => nativeToScVal(BigInt(v), { type: 'u64' });
export const i128 = (v: bigint) => nativeToScVal(v, { type: 'i128' });
export const u128 = (v: bigint) => nativeToScVal(v, { type: 'u128' });
export const addr = (a: string) => Address.fromString(a).toScVal();

export interface VaultConfig { admin: string; keepers: string[]; nextSubId: bigint; cursor: bigint; paused: boolean; tokens: string[] }
export interface SubView {
  id: bigint; owner: string; label: string; controller: Controller; frozen: boolean; rules: Rule[]; policy: SpendPolicy;
  w: string;
}
export interface GuardianView { primary: string; recoveryKey: Uint8Array; delay: bigint; pending: { newPrimary: string; readyAt: bigint } | null }

type N = Record<string, unknown>;
const variantName = (v: unknown): string => (Array.isArray(v) ? String(v[0]) : String(v));
const optAddr = (v: unknown): string | undefined => (v === undefined || v === null ? undefined : String(v));

export function decodeRule(v: unknown): Rule {
  const [tag, body] = v as [string, N];
  switch (tag) {
    case 'Split': {
      const d = body.dest as [string, unknown];
      return { kind: 'split', token: optAddr(body.token), bps: Number(body.bps), dest: d[0] === 'Sub' ? { sub: BigInt(d[1] as bigint) } : { external: String(d[1]) } };
    }
    case 'Beneficiaries':
      return { kind: 'beneficiaries', token: optAddr(body.token), shares: (body.shares as N[]).map((s) => ({ to: String(s.to), bps: Number(s.bps) })) };
    case 'TimeLock':
      return { kind: 'timeLock', token: optAddr(body.token), bps: Number(body.bps), releaseAt: BigInt(body.release_at as bigint) };
    case 'SweepOver':
      return { kind: 'sweepOver', token: optAddr(body.token), threshold: BigInt(body.threshold as bigint), dest: String(body.dest) };
  }
  throw new Error('unknown rule ' + tag);
}
const decodePolicy = (p: N): SpendPolicy => ({
  perTxMax: BigInt(p.per_tx_max as bigint), periodMax: BigInt(p.period_max as bigint), periodSecs: BigInt(p.period_secs as bigint),
  allowedDests: ((p.allowed_dests as unknown[]) ?? []).map(String),
});

export async function readConfig(vaultId: string): Promise<VaultConfig> {
  const c = await view<N>(vaultId, 'config');
  return {
    admin: String(c.admin), keepers: (c.keepers as unknown[]).map(String), nextSubId: BigInt(c.next_sub_id as bigint),
    cursor: BigInt(c.cursor as bigint), paused: Boolean(c.paused), tokens: (c.tokens as unknown[]).map(String),
  };
}
export async function readSub(vaultId: string, id: bigint): Promise<SubView | undefined> {
  const s = await view<N | undefined>(vaultId, 'sub', [u64(id)]);
  if (!s) return undefined;
  return {
    id, owner: String(s.owner), label: String(s.label), controller: variantName(s.controller) as Controller, frozen: Boolean(s.frozen),
    rules: ((s.rules as unknown[]) ?? []).map(decodeRule), policy: decodePolicy(s.policy as N), w: wAddress(vaultId, id),
  };
}
export async function readBalance(vaultId: string, id: bigint, token: string): Promise<SubBalance> {
  const b = await view<N>(vaultId, 'balance', [u64(id), addr(token)]);
  return { free: BigInt(b.free as bigint), locked: ((b.locked as N[]) ?? []).map((t) => ({ releaseAt: BigInt(t.release_at as bigint), amount: BigInt(t.amount as bigint) })) };
}
export const readI128 = async (vaultId: string, fn: string, args: xdr.ScVal[]) => BigInt((await view<bigint>(vaultId, fn, args)) ?? 0n);
export async function readSpent(vaultId: string, id: bigint, token: string): Promise<{ start: bigint; spent: bigint }> {
  const s = await view<N>(vaultId, 'spent', [u64(id), addr(token)]);
  return { start: BigInt(s.start as bigint), spent: BigInt(s.spent as bigint) };
}
export async function readGuardian(guardianId: string): Promise<GuardianView> {
  const [primary, key, delay, pending] = await Promise.all([
    view<string>(guardianId, 'primary'), view<Uint8Array>(guardianId, 'recovery_key'), view<bigint>(guardianId, 'recovery_delay'),
    view<N | undefined>(guardianId, 'pending_recovery'),
  ]);
  return {
    primary: String(primary), recoveryKey: new Uint8Array(key), delay: BigInt(delay),
    pending: pending ? { newPrimary: String(pending.new_primary), readyAt: BigInt(pending.ready_at as bigint) } : null,
  };
}
/** Token balance of any address (SAC balance view). */
export const tokenBalance = (token: string, who: string) => view<bigint>(token, 'balance', [addr(who)]).then((v) => BigInt(v ?? 0n));

/** Runs fn over items with limited concurrency (RPC rate limits). */
export async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]);
    }
  }));
  return out;
}

export interface OrgSnapshot {
  vaultId: string; config: VaultConfig; guardian?: GuardianView; subs: SubView[];
  balances: Record<string, Record<string, SubBalance>>; // subId -> token -> balance
  liabilities: Record<string, bigint>; slack: Record<string, bigint>; held: Record<string, bigint>;
  latestLedger: number; ledgerTime: bigint; readAt: number;
}

export async function latestLedger(): Promise<{ sequence: number; time: bigint }> {
  const l = await server.getLatestLedger();
  const ct = (l as unknown as { closeTime?: string }).closeTime;
  const t = ct ? (/^\d+$/.test(ct) ? BigInt(ct) : BigInt(Math.floor(Date.parse(ct) / 1000))) : BigInt(Math.floor(Date.now() / 1000));
  return { sequence: l.sequence, time: t };
}

export async function readOrg(vaultId: string): Promise<OrgSnapshot> {
  const [config, ledger] = await Promise.all([readConfig(vaultId), latestLedger()]);
  const ids: bigint[] = [];
  for (let i = 1n; i < config.nextSubId; i++) ids.push(i);
  // Known tokens first (XLM, USDC), then any other allow-listed SAC, named by its own symbol().
  const tokens = [...TOKENS.map((t) => t.id).filter((t) => config.tokens.includes(t)), ...config.tokens.filter((t) => !TOKENS.some((k) => k.id === t))];
  await pool(tokens.filter((t) => tokenById(t).symbol.includes('…')), 4, async (t) => {
    const sym = await view<string>(t, 'symbol', []).catch(() => undefined);
    if (sym) registerToken(t, String(sym));
  });
  const [guardian, subs, lia, sl, held] = await Promise.all([
    readGuardian(config.admin).catch(() => undefined),
    pool(ids, 6, (id) => readSub(vaultId, id)),
    pool(tokens, 4, (t) => readI128(vaultId, 'liabilities', [addr(t)])),
    pool(tokens, 4, (t) => readI128(vaultId, 'slack', [addr(t)])),
    pool(tokens, 4, (t) => tokenBalance(t, vaultId)),
  ]);
  const present = subs.filter((s): s is SubView => !!s);
  const pairs = present.flatMap((s) => tokens.map((t) => [s, t] as const));
  const bals = await pool(pairs, 6, ([s, t]) => readBalance(vaultId, s.id, t));
  const balances: OrgSnapshot['balances'] = {};
  pairs.forEach(([s, t], i) => ((balances[String(s.id)] ??= {})[t] = bals[i]));
  const rec = (vals: bigint[]) => Object.fromEntries(tokens.map((t, i) => [t, vals[i]]));
  return { vaultId, config, guardian, subs: present, balances, liabilities: rec(lia), slack: rec(sl), held: rec(held), latestLedger: ledger.sequence, ledgerTime: ledger.time, readAt: Date.now() };
}

// ---------------------------------------------------------------- events
export interface TimedEvent<T> { ev: T; closedAt: number }
export interface Activity {
  vault: TimedEvent<DecodedEvent>[];
  transfers: TimedEvent<IncomingTransfer>[];
  guardian: TimedEvent<DecodedEvent>[];
  fromLedger: number; latestLedger: number; oldestLedger: number;
}

async function scan(filters: Parameters<typeof server.getEvents>[0]['filters'], startLedger: number) {
  const out: { e: Awaited<ReturnType<typeof server.getEvents>>['events'][number] }[] = [];
  let cursor: string | undefined;
  let latest = 0;
  for (let page = 0; page < 15; page++) {
    const req = { filters, limit: 200 };
    const res = await server.getEvents(cursor ? { ...req, cursor } : { ...req, startLedger });
    latest = res.latestLedger;
    for (const e of res.events) out.push({ e });
    if (res.events.length < 200) break;
    cursor = res.cursor;
  }
  return { events: out.map((x) => x.e), latest };
}

/** Real events for the org, from the later of its deploy ledger and the RPC retention window. */
export async function readActivity(vaultId: string, guardianId: string | undefined, floorLedger = 0): Promise<Activity> {
  const health = await server.getHealth();
  const oldest = (health as unknown as { oldestLedger: number }).oldestLedger;
  const from = Math.max(oldest + 1, floorLedger || 0);
  const vaultScv = Address.fromString(vaultId).toScVal().toXDR('base64');
  const transfer = xdr.ScVal.scvSymbol('transfer').toXDR('base64');
  // Every allow-listed token, not just XLM/USDC (RPC: up to 5 contract ids per filter).
  const tokens = [...new Set([...TOKENS.map((x) => x.id), ...(await readConfig(vaultId)).tokens])];
  const tokenFilters = [];
  for (let i = 0; i < tokens.length; i += 5) tokenFilters.push({ type: 'contract' as const, contractIds: tokens.slice(i, i + 5), topics: [[transfer, '*', vaultScv, '*']] });
  const [v, t, g] = await Promise.all([
    scan([{ type: 'contract', contractIds: [vaultId] }], from),
    scan(tokenFilters, from),
    guardianId ? scan([{ type: 'contract', contractIds: [guardianId] }], from) : Promise.resolve({ events: [], latest: 0 }),
  ]);
  const at = (s: string) => Date.parse(s);
  const vault = v.events.flatMap((e) => { const r = rawEvent(e); const d = r && decodeVaultEvent(r); return d ? [{ ev: d as DecodedEvent, closedAt: at(e.ledgerClosedAt) }] : []; });
  const transfers = t.events.flatMap((e) => { const d = decodeTransfer(e); return d && d.to === vaultId ? [{ ev: d, closedAt: at(e.ledgerClosedAt) }] : []; });
  const guardian = g.events.flatMap((e) => { const r = rawEvent(e); const d = r && decodeGuardianEvent(r); return d ? [{ ev: d as DecodedEvent, closedAt: at(e.ledgerClosedAt) }] : []; });
  return { vault, transfers, guardian, fromLedger: from, latestLedger: Math.max(v.latest, t.latest), oldestLedger: oldest };
}

// ---------------------------------------------------------------- quarantine
export interface QuarantineItem {
  eventId: bigint; subId: bigint; token: string; amount: bigint; reason: number;
  quarantineTx: string; closedAt: number; paymentTx?: string;
}
/** Payments the keeper quarantined and the admin has not released or dropped yet (events, confirmed by the quarantined() view). */
export async function readQuarantine(vaultId: string, act: Activity): Promise<QuarantineItem[]> {
  const settled = new Set(act.vault.filter((e) => e.ev.name === 'quarantine_released' || e.ev.name === 'quarantine_dropped').map((e) => String(e.ev.fields.eventId)));
  const open = act.vault.filter((e) => e.ev.name === 'quarantined' && !settled.has(String(e.ev.fields.eventId)));
  const live = await pool(open, 4, (e) => view<unknown>(vaultId, 'quarantined', [u128(BigInt(e.ev.fields.eventId as bigint))]));
  return open.flatMap((e, i) => {
    if (live[i] === undefined || live[i] === null) return [];
    const f = e.ev.fields;
    const eventId = BigInt(f.eventId as bigint);
    return [{ eventId, subId: BigInt(f.subId as bigint), token: String(f.token), amount: BigInt(f.amount as bigint), reason: Number(f.reason), quarantineTx: e.ev.txHash, closedAt: e.closedAt, paymentTx: act.transfers.find((t) => t.ev.eventId === eventId)?.ev.txHash }];
  });
}
export const QUARANTINE_REASONS: Record<number, string> = {
  100: 'Clawed back by the asset issuer before it was credited',
  6: 'The vault no longer holds it (crediting would be insolvent)',
  3: 'Token is not allow-listed',
  0: 'The contract trapped while crediting it',
};

/** Keeper health from chain state: payments to W addresses after the on-chain cursor are waiting. */
export function keeperHealth(cfg: VaultConfig, act: Activity) {
  const pending = act.transfers.filter((t) => t.ev.muxedId !== undefined && t.ev.eventId > cfg.cursor);
  const keeperCredits = act.vault.filter((e) => e.ev.name === 'credited' && BigInt(e.ev.fields.eventId as bigint) !== 0n);
  const last = keeperCredits[keeperCredits.length - 1];
  const cursorLedger = cfg.cursor > 0n ? ledgerOfEventId(cfg.cursor) : undefined;
  const oldestPending = pending[0];
  return { pending, lastCredit: last, cursorLedger, lagLedgers: oldestPending ? act.latestLedger - oldestPending.ev.ledger : 0, keeperCredits: keeperCredits.length };
}

// ---------------------------------------------------------------- writes
const G = (cfg: { admin: string }) => ({ guardians: [cfg.admin] });

export const registerSub = (s: Signer, vaultId: string, cfg: VaultConfig, owner: string, label: string, controller: Controller, rules: Rule[], policy: SpendPolicy, onStage?: (x: string) => void) =>
  invoke(s, call(vaultId, 'register_sub', [addr(owner), nativeToScVal(label, { type: 'string' }), controllerScVal(controller), rulesScVal(rules), policyScVal(policy)]), G(cfg), onStage);

export const setRules = (s: Signer, vaultId: string, cfg: VaultConfig, id: bigint, rules: Rule[], onStage?: (x: string) => void) =>
  invoke(s, call(vaultId, 'set_rules', [u64(id), rulesScVal(rules)]), G(cfg), onStage);

export const setPolicy = (s: Signer, vaultId: string, cfg: VaultConfig, id: bigint, p: SpendPolicy, onStage?: (x: string) => void) =>
  invoke(s, call(vaultId, 'set_policy', [u64(id), policyScVal(p)]), G(cfg), onStage);

export const withdraw = (s: Signer, vaultId: string, id: bigint, token: string, to: string, amount: bigint, onStage?: (x: string) => void) =>
  invoke(s, call(vaultId, 'withdraw', [u64(id), addr(token), addr(to), i128(amount)]), {}, onStage);

export const releaseQuarantined = (s: Signer, vaultId: string, cfg: VaultConfig, eventId: bigint, amount: bigint, onStage?: (x: string) => void) =>
  invoke(s, call(vaultId, 'release_quarantined', [u128(eventId), i128(amount)]), G(cfg), onStage);

export const dropQuarantined = (s: Signer, vaultId: string, cfg: VaultConfig, eventId: bigint, onStage?: (x: string) => void) =>
  invoke(s, call(vaultId, 'drop_quarantined', [u128(eventId)]), G(cfg), onStage);

export const payDeposit = (s: Signer, vaultId: string, token: string, w: string, amount: bigint, onStage?: (x: string) => void) =>
  invoke(s, call(vaultId, 'deposit', [addr(s.address), addr(token), addr(w), i128(amount)]), {}, onStage);

export async function deployContract(s: Signer, wasmHash: string, args: xdr.ScVal[], onStage?: (x: string) => void): Promise<{ id: string; sent: Sent }> {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const sent = await invoke(s, Operation.createCustomContract({ address: Address.fromString(s.address), wasmHash: Buffer.from(wasmHash, 'hex'), salt: Buffer.from(salt), constructorArgs: args }), {}, onStage);
  const id = Address.fromScVal(sent.returnValue!).toString();
  return { id, sent };
}
export { guardianConstructorArgs };
