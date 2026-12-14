// The keeper engine: turns real SAC transfer events to the vault's W
// addresses into credit() batches. It stores nothing: on every tick it reads
// the vault's on-chain cursor and scans from the cursor's ledger, so a restart
// (or a second keeper) cannot credit anything twice: the contract rejects any
// event id at or below its cursor.
import { Address, Operation, scValToNative, type xdr } from '@stellar/stellar-sdk';
import { DoorbellError, type Chain, type TxResult } from './chain.ts';
import { batchScVal, findDeposits, ledgerOfEventId, type Deposit } from './vault.ts';

/** Measured on testnet (G3): 13 deposits fit the 16 KiB event budget, 14 do not. */
export const KEEPER_BATCH = 10;
/** Vault error codes the keeper reacts to. */
export const VAULT_ERR = { NotKeeper: 1, Paused: 2, Replay: 5, Insolvent: 6 } as const;

export interface KeeperOptions {
  /** Signs and pays for credit(); must be in the vault's keeper list. */
  chain: Chain;
  vaultId: string;
  /** Never scan before this ledger (the vault's deploy ledger). */
  floorLedger: number;
  batchSize?: number;
  log?: (msg: string, data?: Record<string, unknown>) => void;
}

export interface TickResult {
  cursorBefore: bigint;
  cursorAfter: bigint;
  found: number;
  credited: Deposit[];
  txs: TxResult[];
  /** Set when another keeper got there first (on-chain or in simulation). */
  raced?: boolean;
  scannedFrom: number;
  latestLedger: number;
}

const view = async (chain: Chain, vaultId: string, fn: string): Promise<unknown> => {
  const v = await chain.simulateOp(Operation.invokeContractFunction({ contract: vaultId, function: fn, args: [] }));
  return v === undefined ? undefined : scValToNative(v);
};

/** Contract error code from a failed simulation, if any. */
export function contractErrorCode(err: unknown): number | undefined {
  const text = err instanceof DoorbellError ? `${err.message} ${JSON.stringify((err.detail as { error?: string })?.error ?? '')}` : String(err);
  const m = /Error\(Contract, #(\d+)\)/.exec(text);
  return m ? Number(m[1]) : undefined;
}

export class Keeper {
  readonly batchSize: number;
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
    const { deposits, latestLedger } = await findDeposits(chain.server, { vaultId, tokens, startLedger: scannedFrom, cursor: cursorBefore });
    const result: TickResult = { cursorBefore, cursorAfter: cursorBefore, found: deposits.length, credited: [], txs: [], scannedFrom, latestLedger };
    for (let i = 0; i < deposits.length; i += this.batchSize) {
      const batch = deposits.slice(i, i + this.batchSize);
      let prepared;
      try {
        prepared = await chain.prepare(this.creditOp(batch));
      } catch (err) {
        const code = contractErrorCode(err);
        if (code === VAULT_ERR.Replay) {
          this.log('another keeper credited these first (simulation); re-reading the cursor');
          result.raced = true;
          break;
        }
        throw err;
      }
      const tx = await chain.send(prepared.tx, prepared.cpuInstructions);
      result.txs.push({ ...tx, resources: prepared.resources });
      if (tx.status !== 'SUCCESS') {
        // Most likely a race (Replay) between simulation and the ledger. The
        // cursor is the truth: stop and let the next tick start from it.
        this.log('credit failed on-chain; will re-read the cursor', { hash: tx.hash, opResult: tx.opResult });
        result.raced = true;
        break;
      }
      result.credited.push(...batch);
      this.log(`credited ${batch.length}`, { hash: tx.hash, lastEventId: String(batch[batch.length - 1]!.eventId) });
    }
    result.cursorAfter = await this.cursor();
    return result;
  }

  /** Polls until `signal` aborts. Errors are logged and retried on the next tick. */
  async run(opts: { intervalMs?: number; signal?: AbortSignal; onTick?: (r: TickResult) => void } = {}): Promise<void> {
    const interval = opts.intervalMs ?? 5_000;
    while (!opts.signal?.aborted) {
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
