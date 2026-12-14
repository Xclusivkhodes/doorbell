// The keeper engine: turns real SAC transfer events to the vault's W
// addresses into credit() batches. It stores nothing: on every tick it reads
// the vault's on-chain cursor and scans from the cursor's ledger, so a restart
// (or a second keeper) cannot credit anything twice: the contract rejects any
// event id at or below its cursor.
import { Address, Operation, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { DoorbellError, type Chain, type TxResult } from './chain.ts';
import { attributeClawbacks, batchScVal, depositScVal, findDeposits, ledgerOfEventId, type Deposit } from './vault.ts';

/**
 * Measured on testnet (G3, day 9): with 4 rules 13 deposits fit the 16 KiB
 * event budget; with the maximum payouts (16 SAC transfers each) only 4 do.
 * The keeper starts at 10 and halves on an on-chain resource-limit failure.
 */
export const KEEPER_BATCH = 10;
/** Vault error codes the keeper reacts to. */
export const VAULT_ERR = { NotKeeper: 1, Paused: 2, TokenNotAllowed: 3, Replay: 5, Insolvent: 6, BadBatch: 20 } as const;
/** Errors that say "stop and retry later", never "this payment is bad". */
const NOT_THE_PAYMENTS_FAULT: number[] = [VAULT_ERR.NotKeeper, VAULT_ERR.Paused, VAULT_ERR.Replay, VAULT_ERR.BadBatch];
/** Quarantine reason for a payment a SAC clawback took before it was credited (vault error codes are < 100). */
export const REASON_CLAWED_BACK = 100;
/** How often the daemon runs the permissionless TTL upkeep (vault + guardian). */
export const TTL_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface KeeperOptions {
  /** Signs and pays for credit(); must be in the vault's keeper list. */
  chain: Chain;
  vaultId: string;
  /** Never scan before this ledger (the vault's deploy ledger). */
  floorLedger: number;
  batchSize?: number;
  /** Wait before re-simulating a lone failing payment to confirm the failure is not transient. */
  confirmDelayMs?: number;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

export interface TickResult {
  cursorBefore: bigint;
  cursorAfter: bigint;
  found: number;
  credited: Deposit[];
  txs: TxResult[];
  /** Payments credit() could not process; the cursor moved past them (vault `quarantine`). */
  quarantined: { deposit: Deposit; reason: number; hash: string }[];
  /** Set when another keeper got there first (on-chain or in simulation). */
  raced?: boolean;
  scannedFrom: number;
  latestLedger: number;
}

const view = async (chain: Chain, vaultId: string, fn: string): Promise<unknown> => {
  const v = await chain.simulateOp(Operation.invokeContractFunction({ contract: vaultId, function: fn, args: [] }));
  return v === undefined ? undefined : scValToNative(v);
};

/**
 * True when simulation itself ran and rejected the call (contract error or
 * host trap). RPC/network trouble throws something else and is just retried.
 */
export function isSimulationRejection(err: unknown): boolean {
  return err instanceof DoorbellError && err.message.startsWith('simulation failed');
}

/** True when a transaction failed on-chain because it exceeded its resource limits (e.g. the event-size cap). */
export function isResourceLimit(opResult: string | undefined): boolean {
  return !!opResult && /ResourceLimitExceeded/.test(opResult);
}

/** Contract error code from a failed simulation, if any. */
export function contractErrorCode(err: unknown): number | undefined {
  const text = err instanceof DoorbellError ? `${err.message} ${JSON.stringify((err.detail as { error?: string })?.error ?? '')}` : String(err);
  const m = /Error\(Contract, #(\d+)\)/.exec(text);
  return m ? Number(m[1]) : undefined;
}

export class Keeper {
  /** Current batch size: starts at the configured size, shrinks when a batch exceeds a network limit. */
  batchSize: number;
  constructor(readonly opts: KeeperOptions) {
    this.batchSize = Math.min(opts.batchSize ?? KEEPER_BATCH, KEEPER_BATCH);
  }

  private log(msg: string, data?: Record<string, unknown>): void {
    this.opts.log?.(msg, data);
  }

  async cursor(): Promise<bigint> {
    return BigInt((await view(this.opts.chain, this.opts.vaultId, 'cursor')) as bigint);
  }

  async tokens(): Promise<string[]> {
    const cfg = (await view(this.opts.chain, this.opts.vaultId, 'config')) as { tokens: string[]; paused: boolean };
    return cfg.tokens.map(String);
  }

  private creditOp(batch: Deposit[]): xdr.Operation {
    return Operation.invokeContractFunction({
      contract: this.opts.vaultId,
      function: 'credit',
      args: [Address.fromString(this.opts.chain.source.publicKey()).toScVal(), batchScVal(batch)],
    });
  }

  /** One pass: read the cursor, find uncredited W payments, credit them in batches. */
  async tick(): Promise<TickResult> {
    const { chain, vaultId, floorLedger } = this.opts;
    const cursorBefore = await this.cursor();
    const tokens = await this.tokens();
    const health = await chain.server.getHealth();
    const fromCursor = cursorBefore > 0n ? ledgerOfEventId(cursorBefore) : 0;
    const scannedFrom = Math.max(floorLedger, fromCursor, health.oldestLedger);
    const { deposits, clawbacks, latestLedger } = await findDeposits(chain.server, { vaultId, tokens, startLedger: scannedFrom, cursor: cursorBefore });
    const result: TickResult = { cursorBefore, cursorAfter: cursorBefore, found: deposits.length, credited: [], quarantined: [], txs: [], scannedFrom, latestLedger };
    await this.process(deposits, result, attributeClawbacks(deposits, clawbacks));
    result.cursorAfter = await this.cursor();
    return result;
  }

  /** Credits `deposits` (in event order) in batches, quarantining any that credit() rejects on its own. */
  async process(
    deposits: Deposit[],
    result: Pick<TickResult, 'credited' | 'quarantined' | 'txs' | 'raced'>,
    clawedBack: Set<bigint> = new Set(),
  ): Promise<void> {
    let batch: Deposit[] = [];
    const flush = async (): Promise<'ok' | 'stop'> => {
      const b = batch;
      batch = [];
      return b.length ? this.creditBatch(b, result) : 'ok';
    };
    for (const d of deposits) {
      if (clawedBack.has(d.eventId)) {
        if ((await flush()) === 'stop') return;
        if ((await this.sendQuarantine(d, REASON_CLAWED_BACK, result)) === 'stop') return;
        continue;
      }
      batch.push(d);
      if (batch.length === this.batchSize && (await flush()) === 'stop') return;
    }
    await flush();
  }

  private quarantineOp(d: Deposit, reason: number): xdr.Operation {
    return Operation.invokeContractFunction({
      contract: this.opts.vaultId,
      function: 'quarantine',
      args: [Address.fromString(this.opts.chain.source.publicKey()).toScVal(), depositScVal(d), xdr.ScVal.scvU32(reason)],
    });
  }

  /**
   * Credits one batch. If simulation rejects it because of a payment (not
   * because we are paused, raced or not a keeper), the batch is retried one
   * payment at a time, in order, and a payment that still fails on its own is
   * quarantined: the cursor moves past it, so one clawed-back or otherwise
   * uncreditable payment can never stall everything behind it.
   */
  private async creditBatch(batch: Deposit[], result: Pick<TickResult, 'credited' | 'quarantined' | 'txs' | 'raced'>): Promise<'ok' | 'stop'> {
    const { chain } = this.opts;
    let prepared;
    try {
      prepared = await chain.prepare(this.creditOp(batch));
    } catch (err) {
      const code = contractErrorCode(err);
      if (code === VAULT_ERR.Replay) {
        this.log('another keeper credited these first (simulation); re-reading the cursor');
        result.raced = true;
        return 'stop';
      }
      if (!isSimulationRejection(err) || (code !== undefined && NOT_THE_PAYMENTS_FAULT.includes(code))) throw err;
      if (batch.length > 1) {
        this.log(`batch of ${batch.length} rejected (${code === undefined ? 'host error' : 'vault error #' + code}); crediting one by one`);
        for (const d of batch) if ((await this.creditBatch([d], result)) === 'stop') return 'stop';
        return 'ok';
      }
      return this.quarantine(batch[0]!, code ?? 0, result);
    }
    const tx = await chain.send(prepared.tx, prepared.cpuInstructions);
    result.txs.push({ ...tx, resources: prepared.resources });
    if (tx.status !== 'SUCCESS' && isResourceLimit(tx.opResult) && batch.length > 1) {
      // Simulation does not enforce the per-tx event-size limit, so a batch of
      // payments with many payouts each can pass simulation and fail on-chain.
      // Nothing was credited: halve the batch (and keep the smaller size).
      const size = Math.ceil(batch.length / 2);
      this.batchSize = Math.min(this.batchSize, size);
      this.log(`batch of ${batch.length} hit a network resource limit on-chain; retrying in batches of ${size}`, { hash: tx.hash, opResult: tx.opResult });
      for (let i = 0; i < batch.length; ) {
        const n = this.batchSize; // may shrink further inside the recursive call
        if ((await this.creditBatch(batch.slice(i, i + n), result)) === 'stop') return 'stop';
        i += n;
      }
      return 'ok';
    }
    if (tx.status !== 'SUCCESS') {
      // Most likely a race (Replay) between simulation and the ledger. The
      // cursor is the truth: stop and let the next tick start from it.
      this.log('credit failed on-chain; will re-read the cursor', { hash: tx.hash, opResult: tx.opResult });
      result.raced = true;
      return 'stop';
    }
    result.credited.push(...batch);
    this.log(`credited ${batch.length}`, { hash: tx.hash, lastEventId: String(batch[batch.length - 1]!.eventId) });
    return 'ok';
  }

  private async quarantine(d: Deposit, reason: number, result: Pick<TickResult, 'credited' | 'quarantined' | 'txs' | 'raced'>): Promise<'ok' | 'stop'> {
    const { chain } = this.opts;
    // Confirm once: a lone payment must fail the same way twice before we skip it.
    await new Promise((r) => setTimeout(r, this.opts.confirmDelayMs ?? 3_000));
    try {
      const again = await chain.prepare(this.creditOp([d]));
      const tx = await chain.send(again.tx, again.cpuInstructions);
      result.txs.push({ ...tx, resources: again.resources });
      if (tx.status !== 'SUCCESS') {
        result.raced = true;
        return 'stop';
      }
      result.credited.push(d);
      this.log('credited 1 on retry', { hash: tx.hash });
      return 'ok';
    } catch (err) {
      const code = contractErrorCode(err);
      if (!isSimulationRejection(err) || (code ?? 0) !== reason) throw err;
    }
    return this.sendQuarantine(d, reason, result);
  }

  private async sendQuarantine(d: Deposit, reason: number, result: Pick<TickResult, 'credited' | 'quarantined' | 'txs' | 'raced'>): Promise<'ok' | 'stop'> {
    const { chain } = this.opts;
    const prepared = await chain.prepare(this.quarantineOp(d, reason));
    const tx = await chain.send(prepared.tx, prepared.cpuInstructions);
    result.txs.push({ ...tx, resources: prepared.resources });
    if (tx.status !== 'SUCCESS') {
      result.raced = true;
      return 'stop';
    }
    result.quarantined.push({ deposit: d, reason, hash: tx.hash });
    this.log('quarantined a payment credit() cannot process', { eventId: String(d.eventId), subId: String(d.subId), amount: String(d.amount), reason, hash: tx.hash });
    return 'ok';
  }

  /**
   * Permissionless TTL upkeep: vault.extend_ttl over every sub-account (32 per
   * call) and guardian.extend_ttl when the vault's admin is a contract.
   */
  async extendTtl(): Promise<TxResult[]> {
    const { chain, vaultId } = this.opts;
    const cfg = (await view(chain, vaultId, 'config')) as { next_sub_id: bigint; admin: string };
    const out: TxResult[] = [];
    const next = BigInt(cfg.next_sub_id);
    let start = 1n;
    do {
      const ids: xdr.ScVal[] = [];
      for (let id = start; id < next && id < start + 32n; id++) ids.push(nativeToScVal(id, { type: 'u64' }));
      out.push(await chain.submitOp(Operation.invokeContractFunction({ contract: vaultId, function: 'extend_ttl', args: [xdr.ScVal.scvVec(ids)] })));
      start += 32n;
    } while (start < next);
    const admin = String(cfg.admin);
    if (admin.startsWith('C')) {
      out.push(await chain.submitOp(Operation.invokeContractFunction({ contract: admin, function: 'extend_ttl', args: [] })));
    }
    return out;
  }

  /** Polls until `signal` aborts. Errors are logged and retried on the next tick. */
  async run(
    opts: { intervalMs?: number; ttlIntervalMs?: number; signal?: AbortSignal; onTick?: (r: TickResult) => void; onTtl?: (txs: TxResult[]) => void } = {},
  ): Promise<void> {
    const interval = opts.intervalMs ?? 5_000;
    const ttlEvery = opts.ttlIntervalMs ?? TTL_INTERVAL_MS;
    let lastTtl = 0;
    while (!opts.signal?.aborted) {
      if (ttlEvery > 0 && Date.now() - lastTtl >= ttlEvery) {
        try {
          opts.onTtl?.(await this.extendTtl());
          lastTtl = Date.now();
        } catch (err) {
          this.log(`ttl upkeep failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      try {
        const r = await this.tick();
        opts.onTick?.(r);
      } catch (err) {
        this.log(`tick failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      await new Promise<void>((res) => {
        const t = setTimeout(res, interval);
        opts.signal?.addEventListener('abort', () => (clearTimeout(t), res()), { once: true });
      });
    }
  }
}
