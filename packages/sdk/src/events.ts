// Decoders for the events doorbell-vault and doorbell-guardian publish.
// A #[contractevent] has topic[0] = the event name (snake_case symbol), then
// its #[topic] fields in order; the remaining fields are a map in the value.
// Fixtures captured from real testnet transactions (packages/sdk/test/fixtures)
// keep these in sync with the contracts.
import { Address, scValToNative, xdr, type rpc } from '@stellar/stellar-sdk';

/** The parts of an RPC event the decoders need (also the fixture format, decoded). */
export interface RawEvent {
  id: string;
  ledger: number;
  txHash: string;
  contractId: string;
  topic: xdr.ScVal[];
  value: xdr.ScVal;
}

/** Fixture / storage form of an event: XDR as base64. */
export interface RawEventJson {
  id: string;
  ledger: number;
  txHash: string;
  contractId: string;
  topic: string[];
  value: string;
}

export function rawEvent(e: rpc.Api.EventResponse): RawEvent | undefined {
  if (e.type !== 'contract' || !e.contractId) return undefined;
  return { id: e.id, ledger: e.ledger, txHash: e.txHash, contractId: e.contractId.toString(), topic: e.topic, value: e.value };
}

export const rawEventToJson = (e: RawEvent): RawEventJson => ({
  id: e.id,
  ledger: e.ledger,
  txHash: e.txHash,
  contractId: e.contractId,
  topic: e.topic.map((t) => t.toXDR('base64')),
  value: e.value.toXDR('base64'),
});

export const rawEventFromJson = (j: RawEventJson): RawEvent => ({
  ...j,
  topic: j.topic.map((t) => xdr.ScVal.fromXDR(t, 'base64')),
  value: xdr.ScVal.fromXDR(j.value, 'base64'),
});

/** Topic field names after topic[0], per event (mirrors events.rs / guardian lib.rs). */
export const VAULT_EVENT_TOPICS = {
  sub_registered: ['sub_id'],
  rules_set: ['sub_id'],
  policy_set: ['sub_id'],
  token_allowed: ['token'],
  credited: ['sub_id'],
  moved: ['to_sub'],
  payout_to_claim: ['to'],
  claimed: ['to'],
  unattributed: [],
  dust_skipped: [],
  slack_claimed: [],
  frozen: ['sub_id'],
  withdrawn: ['sub_id'],
  house_assigned: ['to_sub'],
  quarantined: ['sub_id'],
  quarantine_released: ['sub_id'],
  quarantine_dropped: [],
} as const satisfies Record<string, readonly string[]>;

export const GUARDIAN_EVENT_TOPICS = {
  primary_changed: ['new_primary'],
  recovery_key_changed: [],
  recovery_started: ['new_primary'],
  recovery_cancelled: ['new_primary'],
  recovery_finished: ['new_primary'],
} as const satisfies Record<string, readonly string[]>;

export type VaultEventName = keyof typeof VAULT_EVENT_TOPICS;
export type GuardianEventName = keyof typeof GUARDIAN_EVENT_TOPICS;

export interface DecodedEvent<N extends string = string> {
  name: N;
  id: string;
  ledger: number;
  txHash: string;
  contractId: string;
  /** All fields, camelCased: integers as bigint, addresses as strings, bytes as hex, None as null. */
  fields: Record<string, unknown>;
}

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

function nativeOf(v: xdr.ScVal): unknown {
  switch (v.type) {
    case 'scvVoid':
      return null;
    case 'scvAddress':
      return Address.fromScVal(v).toString();
    case 'scvBytes':
      return Buffer.from(scValToNative(v) as Uint8Array).toString("hex");
    case 'scvU32':
    case 'scvI32':
      return Number(scValToNative(v));
    case 'scvU64':
    case 'scvI64':
    case 'scvU128':
    case 'scvI128':
    case 'scvU256':
    case 'scvI256':
      return BigInt(scValToNative(v) as bigint);
    case 'scvMap': {
      const o: Record<string, unknown> = {};
      for (const e of v.map ?? []) o[camel(String(scValToNative(e.key)))] = nativeOf(e.val);
      return o;
    }
    case 'scvVec':
      return (v.vec ?? []).map(nativeOf);
    default:
      return scValToNative(v);
  }
}

function decodeWith<N extends string>(schema: Record<N, readonly string[]>, e: RawEvent): DecodedEvent<N> | undefined {
  const [t0, ...rest] = e.topic;
  if (!t0 || t0.type !== 'scvSymbol') return undefined;
  const name = String(scValToNative(t0));
  if (!Object.prototype.hasOwnProperty.call(schema, name)) return undefined;
  const topicNames = schema[name as N];
  if (rest.length !== topicNames.length) return undefined;
  const fields: Record<string, unknown> = {};
  topicNames.forEach((n, i) => (fields[camel(n)] = nativeOf(rest[i]!)));
  const data = nativeOf(e.value);
  if (data && typeof data === 'object' && !Array.isArray(data)) Object.assign(fields, data);
  else if (data !== null) fields.value = data;
  return { name: name as N, id: e.id, ledger: e.ledger, txHash: e.txHash, contractId: e.contractId, fields };
}

export const decodeVaultEvent = (e: RawEvent): DecodedEvent<VaultEventName> | undefined => decodeWith(VAULT_EVENT_TOPICS, e);
export const decodeGuardianEvent = (e: RawEvent): DecodedEvent<GuardianEventName> | undefined =>
  decodeWith(GUARDIAN_EVENT_TOPICS, e);

/** The typed shape of the vault's per-deposit summary event. */
export interface CreditedFields {
  subId: bigint;
  token: string;
  amount: bigint;
  /** 0 for atomic deposits and house assignments. */
  eventId: bigint;
  toSubs: bigint;
  paidOut: bigint;
  toClaims: bigint;
  locked: bigint;
  kept: bigint;
}

export interface WithdrawnFields {
  subId: bigint;
  token: string;
  to: string;
  toMuxedId: bigint | null;
  amount: bigint;
}

/** A payment the keeper moved the cursor past without crediting (see vault `quarantine`). */
export interface QuarantinedFields {
  subId: bigint;
  eventId: bigint;
  token: string;
  amount: bigint;
  /** Vault error code credit() failed with for this payment alone; 0 = host error. */
  reason: number;
}

export function asQuarantined(e: DecodedEvent): QuarantinedFields | undefined {
  return e.name === 'quarantined' ? (e.fields as unknown as QuarantinedFields) : undefined;
}

export function asCredited(e: DecodedEvent): CreditedFields | undefined {
  return e.name === 'credited' ? (e.fields as unknown as CreditedFields) : undefined;
}

export function asWithdrawn(e: DecodedEvent): WithdrawnFields | undefined {
  if (e.name !== 'withdrawn') return undefined;
  // An Option::None field may be absent from the event's data map.
  const f = e.fields as unknown as WithdrawnFields;
  return { ...f, toMuxedId: f.toMuxedId ?? null };
}

/** Reads and decodes every vault event in [startLedger, latest]. */
export async function vaultEvents(
  server: rpc.Server,
  opts: { vaultId: string; startLedger: number; limit?: number; maxPages?: number },
): Promise<{ events: DecodedEvent<VaultEventName>[]; raw: RawEvent[]; latestLedger: number }> {
  const raw: RawEvent[] = [];
  let cursor: string | undefined;
  let latestLedger = 0;
  const limit = opts.limit ?? 200;
  for (let page = 0; page < (opts.maxPages ?? 20); page++) {
    const req = { filters: [{ type: 'contract' as const, contractIds: [opts.vaultId] }], limit };
    const res = await server.getEvents(cursor ? { ...req, cursor } : { ...req, startLedger: opts.startLedger });
    latestLedger = res.latestLedger;
    for (const e of res.events) {
      const r = rawEvent(e);
      if (r) raw.push(r);
    }
    if (res.events.length < limit) break;
    cursor = res.cursor;
  }
  return { raw, events: raw.map(decodeVaultEvent).filter((x): x is DecodedEvent<VaultEventName> => !!x), latestLedger };
}
