// Client side of doorbell-vault: W addresses (SEP-23 muxed contract
// addresses, CAP-84), contract-type encoders, and the SAC transfer-event
// decoder a keeper uses to turn real payments into `credit` batches.
import { Address, StrKey, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { rawEvent, type RawEvent } from './events.ts';

// ------------------------------------------------------------------ W addresses

/** The deposit address of sub-account `subId` in vault `vaultId` (C…). */
export function wAddress(vaultId: string, subId: bigint | number): string {
  const id = BigInt(subId);
  if (id < 0n || id > 0xffff_ffff_ffff_ffffn) throw new RangeError('sub id must be a u64');
  const raw = new Uint8Array(40);
  raw.set(StrKey.decodeContract(vaultId), 0);
  new DataView(raw.buffer).setBigUint64(32, id, false);
  return StrKey.encodeMuxedContract(raw);
}

/** Splits a W address into its vault (C…) and sub-account id. */
export function parseW(w: string): { vaultId: string; subId: bigint } {
  if (!StrKey.isValidMuxedContract(w)) throw new Error(`not a W address: ${w}`);
  const raw = StrKey.decodeMuxedContract(w);
  return {
    vaultId: StrKey.encodeContract(raw.slice(0, 32)),
    subId: new DataView(raw.buffer, raw.byteOffset).getBigUint64(32, false),
  };
}

// ------------------------------------------------------------------ event ids

/** RPC event id `<toid>-<index>` -> the u128 the vault's cursor stores. */
export function packEventId(id: string): bigint {
  const m = /^(\d+)-(\d+)$/.exec(id);
  if (!m) throw new Error(`unexpected event id: ${id}`);
  const toid = BigInt(m[1]!);
  const idx = BigInt(m[2]!);
  if (idx > 0xffff_ffffn) throw new RangeError('event index too large');
  return (toid << 32n) | idx;
}

export function unpackEventId(v: bigint): string {
  return `${(v >> 32n).toString().padStart(19, '0')}-${(v & 0xffff_ffffn).toString().padStart(10, '0')}`;
}

// ------------------------------------------------------------------ contract types

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const addr = (a: string) => Address.fromString(a).toScVal();
const u32 = (n: number) => xdr.ScVal.scvU32(n);
const u64 = (n: bigint | number) => nativeToScVal(BigInt(n), { type: 'u64' });
const u128 = (n: bigint) => nativeToScVal(n, { type: 'u128' });
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });
const opt = (v: xdr.ScVal | undefined) => v ?? xdr.ScVal.scvVoid();
/** `#[contracttype] struct`: a map with symbol keys in sorted order. */
const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k]! })),
  );
const variant = (name: string, ...vals: xdr.ScVal[]) => xdr.ScVal.scvVec([sym(name), ...vals]);

export type Dest = { sub: bigint } | { external: string };
export type Rule =
  | { kind: 'split'; token?: string; bps: number; dest: Dest }
  | { kind: 'beneficiaries'; token?: string; shares: { to: string; bps: number }[] }
  | { kind: 'timeLock'; token?: string; bps: number; releaseAt: bigint }
  | { kind: 'sweepOver'; token?: string; threshold: bigint; dest: string };
export interface SpendPolicy {
  perTxMax: bigint;
  periodMax: bigint;
  periodSecs: bigint;
  allowedDests: string[];
}
export type Controller = 'Admin' | 'Owner';
export interface Deposit {
  eventId: bigint;
  token: string;
  subId: bigint;
  amount: bigint;
}

export const NO_LIMITS: SpendPolicy = { perTxMax: 0n, periodMax: 0n, periodSecs: 0n, allowedDests: [] };

export const destScVal = (d: Dest): xdr.ScVal =>
  'sub' in d ? variant('Sub', u64(d.sub)) : variant('External', addr(d.external));

export function ruleScVal(r: Rule): xdr.ScVal {
  const token = opt(r.token ? addr(r.token) : undefined);
  switch (r.kind) {
    case 'split':
      return variant('Split', struct({ token, bps: u32(r.bps), dest: destScVal(r.dest) }));
    case 'beneficiaries':
      return variant(
        'Beneficiaries',
        struct({ token, shares: xdr.ScVal.scvVec(r.shares.map((s) => struct({ to: addr(s.to), bps: u32(s.bps) }))) }),
      );
    case 'timeLock':
      return variant('TimeLock', struct({ token, bps: u32(r.bps), release_at: u64(r.releaseAt) }));
    case 'sweepOver':
      return variant('SweepOver', struct({ token, threshold: i128(r.threshold), dest: addr(r.dest) }));
  }
}

export const rulesScVal = (rules: Rule[]): xdr.ScVal => xdr.ScVal.scvVec(rules.map(ruleScVal));

export const policyScVal = (p: SpendPolicy): xdr.ScVal =>
  struct({
    per_tx_max: i128(p.perTxMax),
    period_max: i128(p.periodMax),
    period_secs: u64(p.periodSecs),
    allowed_dests: xdr.ScVal.scvVec(p.allowedDests.map(addr)),
  });

export const controllerScVal = (c: Controller): xdr.ScVal => variant(c);

export const depositScVal = (d: Deposit): xdr.ScVal =>
  struct({ event_id: u128(d.eventId), token: addr(d.token), sub_id: u64(d.subId), amount: i128(d.amount) });

export const batchScVal = (batch: Deposit[]): xdr.ScVal => xdr.ScVal.scvVec(batch.map(depositScVal));

/** Same integer math as the contract (rule preview). */
export const bpsOf = (amount: bigint, bps: number): bigint => (amount * BigInt(bps)) / 10_000n;

// ------------------------------------------------------------------ SAC transfer events

export interface IncomingTransfer {
  /** RPC event id, e.g. `0026831846109089792-0000000000`. */
  id: string;
  eventId: bigint;
  ledger: number;
  txHash: string;
  token: string;
  from: string;
  to: string;
  amount: bigint;
  /** Only set for W-address payments (u64 `to_muxed_id`). */
  muxedId?: bigint;
}

/**
 * Decodes a SAC `transfer` event. Data is either a plain i128 amount or a
 * map `{ amount, to_muxed_id }`. Only a u64 `to_muxed_id` counts as a sub-account
 * id (memo-style string/bytes ids from M-accounts are ignored).
 */
export function decodeTransfer(ev: rpc.Api.EventResponse | RawEvent): IncomingTransfer | undefined {
  const e = 'type' in ev ? rawEvent(ev) : ev;
  if (!e) return undefined;
  const [t0, from, to] = e.topic;
  if (!t0 || !from || !to) return undefined;
  if (t0.type !== 'scvSymbol' || String(scValToNative(t0)) !== 'transfer') return undefined;
  let amount: bigint | undefined;
  let muxedId: bigint | undefined;
  const v = e.value;
  if (v.type === 'scvI128') {
    amount = BigInt(scValToNative(v) as bigint);
  } else if (v.type === 'scvMap') {
    for (const entry of v.map ?? []) {
      const k = String(scValToNative(entry.key));
      if (k === 'amount') amount = BigInt(scValToNative(entry.val) as bigint);
      if (k === 'to_muxed_id' && entry.val.type === 'scvU64') muxedId = BigInt(scValToNative(entry.val) as bigint);
    }
  }
  if (amount === undefined) return undefined;
  return {
    id: e.id,
    eventId: packEventId(e.id),
    ledger: e.ledger,
    txHash: e.txHash,
    token: e.contractId,
    from: Address.fromScVal(from).toString(),
    to: Address.fromScVal(to).toString(),
    amount,
    muxedId,
  };
}

/**
 * Reads real SAC transfer events into `vaultId` from `startLedger` and returns
 * the W-address payments not yet credited (event id above `cursor`), in order.
 */
export async function findDeposits(
  server: rpc.Server,
  opts: { vaultId: string; tokens: string[]; startLedger: number; cursor: bigint; limit?: number },
): Promise<{ deposits: Deposit[]; transfers: IncomingTransfer[]; clawbacks: Clawback[]; latestLedger: number }> {
  const vault = Address.fromString(opts.vaultId).toScVal().toXDR('base64');
  const transfer = sym('transfer').toXDR('base64');
  const clawback = sym('clawback').toXDR('base64');
  const out: IncomingTransfer[] = [];
  const clawbacks: Clawback[] = [];
  let cursor: string | undefined;
  let latestLedger = 0;
  for (let page = 0; page < 20; page++) {
    // RPC allows up to 5 filters with up to 5 contract ids each.
    const filters = [];
    for (let i = 0; i < opts.tokens.length; i += 5) {
      filters.push({ type: 'contract' as const, contractIds: opts.tokens.slice(i, i + 5), topics: [[transfer, '*', vault, '*'], [clawback, vault, '*']] });
    }
    if (filters.length === 0) return { deposits: [], transfers: [], clawbacks: [], latestLedger: (await server.getLatestLedger()).sequence };
    const req = { filters, limit: opts.limit ?? 200 };
    const res = await server.getEvents(cursor ? { ...req, cursor } : { ...req, startLedger: opts.startLedger });
    latestLedger = res.latestLedger;
    for (const e of res.events) {
      const t = decodeTransfer(e);
      if (t && t.to === opts.vaultId && t.muxedId !== undefined && t.eventId > opts.cursor && opts.tokens.includes(t.token)) out.push(t);
      const c = decodeClawback(e);
      if (c && c.from === opts.vaultId && c.eventId > opts.cursor && opts.tokens.includes(c.token)) clawbacks.push(c);
    }
    if (res.events.length < req.limit) break;
    cursor = res.cursor;
  }
  out.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
  clawbacks.sort((a, b) => (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0));
  return {
    transfers: out,
    deposits: out.map((t) => ({ eventId: t.eventId, token: t.token, subId: t.muxedId!, amount: t.amount })),
    clawbacks,
    latestLedger,
  };
}

/** A SAC `clawback` event (topics: clawback, from, asset; data: i128 amount). */
export interface Clawback {
  id: string;
  eventId: bigint;
  ledger: number;
  txHash: string;
  token: string;
  from: string;
  amount: bigint;
}

export function decodeClawback(ev: rpc.Api.EventResponse | RawEvent): Clawback | undefined {
  const e = 'type' in ev ? rawEvent(ev) : ev;
  if (!e) return undefined;
  const [t0, from] = e.topic;
  if (!t0 || !from || t0.type !== 'scvSymbol' || String(scValToNative(t0)) !== 'clawback') return undefined;
  if (e.value.type !== 'scvI128') return undefined;
  return {
    id: e.id,
    eventId: packEventId(e.id),
    ledger: e.ledger,
    txHash: e.txHash,
    token: e.contractId,
    from: Address.fromScVal(from).toString(),
    amount: BigInt(scValToNative(e.value) as bigint),
  };
}

/**
 * Which uncredited payments a clawback took. The vault only checks aggregate
 * solvency, so without this the shortfall would land on whichever payments
 * happen to be credited last (innocent later payers; seen live in the first
 * drill run). The keeper attributes each clawback of the vault's balance to
 * the uncredited payments in the same token that arrived *before* it, newest
 * first, until the clawed amount is covered, and quarantines those instead.
 * A clawback of funds that were already credited is not attributed here (the
 * vault is then short; see docs/security.md).
 */
export function attributeClawbacks(deposits: Deposit[], clawbacks: Pick<Clawback, 'eventId' | 'token' | 'amount'>[]): Set<bigint> {
  const hit = new Set<bigint>();
  for (const c of clawbacks) {
    let left = c.amount;
    const before = deposits.filter((d) => d.token === c.token && d.eventId < c.eventId && !hit.has(d.eventId));
    for (let i = before.length - 1; i >= 0 && left > 0n; i--) {
      hit.add(before[i]!.eventId);
      left -= before[i]!.amount;
    }
  }
  return hit;
}

/** The ledger an RPC event id (packed u128) belongs to: TOID = ledger << 32 | tx << 12 | op. */
export const ledgerOfEventId = (eventId: bigint): number => Number(eventId >> 64n);
