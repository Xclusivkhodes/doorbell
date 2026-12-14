// Thin, explicit wrapper over Stellar RPC for building, authorizing and
// submitting Soroban invocations. Every result carries the real tx hash.
import {
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  hash,
  rpc,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { TESTNET } from './network.ts';
import { toHex } from './pq.ts';

export interface TxResult {
  hash: string;
  ledger: number;
  status: 'SUCCESS' | 'FAILED';
  feeCharged: string;
  cpuInstructions?: number;
  envelopeBytes: number;
  returnValue?: xdr.ScVal;
  /** Simulated resources the transaction declared (Soroban txs only). */
  resources?: Resources;
  /** Contract events emitted (successful Soroban txs). */
  contractEvents?: number;
  /** Their total XDR size; the network caps this per tx (16 KiB on testnet today). */
  contractEventBytes?: number;
  /** For failures: the transaction / operation result codes. */
  resultCode?: string;
  opResult?: string;
}

export interface Resources {
  instructions: number;
  diskReadBytes: number;
  writeBytes: number;
  readOnlyEntries: number;
  readWriteEntries: number;
  minResourceFee: string;
}

/** Rewrites the auth entries of a simulated call. */
export type Authorizer = (
  entries: xdr.SorobanAuthorizationEntry[],
  validUntilLedger: number,
) => Promise<xdr.SorobanAuthorizationEntry[]>;

/**
 * Replaces the signed auth entries after resources were computed from the
 * honest ones. Receives the signed entries, the unsigned simulation entries
 * and the expiry ledger the honest entries were signed for.
 */
export type Tamper = (
  signed: xdr.SorobanAuthorizationEntry[],
  unsigned: xdr.SorobanAuthorizationEntry[],
  validUntilLedger: number,
) => Promise<xdr.SorobanAuthorizationEntry[]> | xdr.SorobanAuthorizationEntry[];

export class DoorbellError extends Error {
  readonly detail?: unknown;
  constructor(message: string, detail?: unknown) {
    super(message);
    this.name = 'DoorbellError';
    this.detail = detail;
  }
}

/** How long a signed auth entry stays valid (~8 minutes). */
export const AUTH_VALID_LEDGERS = 100;

export class Chain {
  readonly server: rpc.Server;
  readonly passphrase: string;
  readonly friendbotUrl: string;

  constructor(
    readonly source: Keypair,
    opts: { rpcUrl?: string; passphrase?: string; friendbotUrl?: string } = {},
  ) {
    this.server = new rpc.Server(opts.rpcUrl ?? TESTNET.rpcUrl);
    this.passphrase = opts.passphrase ?? TESTNET.passphrase;
    this.friendbotUrl = opts.friendbotUrl ?? TESTNET.friendbotUrl;
  }

  async accountExists(g: string): Promise<boolean> {
    try {
      await this.server.getAccount(g);
      return true;
    } catch {
      return false;
    }
  }

  /** Funds a G account with Friendbot unless it already exists. Returns the funding tx hash, if any. */
  async ensureFunded(g: string): Promise<string | undefined> {
    if (await this.accountExists(g)) return undefined;
    const res = await this.server.fundAddress(g, this.friendbotUrl);
    return res.txHash;
  }

  async contractExists(contractId: string): Promise<boolean> {
    const key = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
      }),
    );
    const res = await this.server.getLedgerEntries(key);
    return res.entries.length > 0;
  }

  /** Uploads the wasm unless the network already has it. */
  async ensureWasm(wasm: Uint8Array): Promise<{ wasmHash: string; upload?: TxResult }> {
    const wasmHash = toHex(hash(Buffer.from(wasm)));
    try {
      await this.server.getContractWasmByHash(wasmHash, 'hex');
      return { wasmHash };
    } catch {
      const upload = await this.submitOp(Operation.uploadContractWasm({ wasm: Buffer.from(wasm) }));
      if (upload.status !== 'SUCCESS') throw new DoorbellError('wasm upload failed', upload);
      return { wasmHash, upload };
    }
  }

  /** The contract id a (deployer, salt) pair deploys to. */
  contractIdFor(salt: Uint8Array): string {
    const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
      new xdr.HashIdPreimageContractId({
        networkId: hash(Buffer.from(this.passphrase)),
        contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
          new xdr.ContractIdPreimageFromAddress({
            address: Address.fromString(this.source.publicKey()).toScAddress(),
            salt: Buffer.from(salt),
          }),
        ),
      }),
    );
    return Address.contract(hash(preimage.toXDR())).toString();
  }

  /** Deploys with a deterministic salt; does nothing if that contract already exists. */
  async ensureContract(
    wasmHash: string,
    salt: Uint8Array,
    constructorArgs: xdr.ScVal[],
  ): Promise<{ contractId: string; deploy?: TxResult }> {
    const contractId = this.contractIdFor(salt);
    if (await this.contractExists(contractId)) return { contractId };
    const deploy = await this.submitOp(
      Operation.createCustomContract({
        address: Address.fromString(this.source.publicKey()),
        wasmHash: Buffer.from(wasmHash, 'hex'),
        salt: Buffer.from(salt),
        constructorArgs,
      }),
    );
    if (deploy.status !== 'SUCCESS') throw new DoorbellError('deploy failed', deploy);
    return { contractId, deploy };
  }

  private async build(op: xdr.Operation, auth?: xdr.SorobanAuthorizationEntry[]): Promise<Transaction> {
    const account = await this.server.getAccount(this.source.publicKey());
    let finalOp = op;
    if (auth) {
      const body = op.body;
      if (body.type !== 'invokeHostFunction') throw new DoorbellError('auth can only be attached to invokeHostFunction');
      finalOp = Operation.invokeHostFunction({ func: body.invokeHostFunctionOp.hostFunction, auth });
    }
    return new TransactionBuilder(account, { fee: '10000000', networkPassphrase: this.passphrase })
      .addOperation(finalOp)
      .setTimeout(120)
      .build();
  }

  async simulate(tx: Transaction): Promise<rpc.Api.SimulateTransactionSuccessResponse> {
    const sim = await this.server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim)) {
      throw new DoorbellError(`simulation failed: ${'error' in sim ? sim.error : 'unknown'}`, sim);
    }
    return sim;
  }

  /** Read-only call: simulates and returns the return value. */
  async simulateOp(op: xdr.Operation): Promise<xdr.ScVal | undefined> {
    const sim = await this.simulate(await this.build(op));
    return sim.result?.retval;
  }

  /** Simulate, optionally authorize, re-simulate with the signed auth, sign and submit. */
  async submitOp(op: xdr.Operation, authorize?: Authorizer): Promise<TxResult> {
    const prepared = await this.prepare(op, authorize);
    const res = await this.send(prepared.tx, prepared.cpuInstructions);
    return { ...res, resources: prepared.resources };
  }

  /**
   * Builds a ready-to-send transaction. `tamper` lets a caller change the
   * signed auth entries *after* resources were computed from the honest ones
   * (used to show that a forged signature fails on-chain, not just in simulation).
   */
  async prepare(
    op: xdr.Operation,
    authorize?: Authorizer,
    tamper?: Tamper,
  ): Promise<{
    tx: Transaction;
    cpuInstructions: number;
    auth: xdr.SorobanAuthorizationEntry[];
    resources: Resources;
    sorobanData: xdr.SorobanTransactionData;
  }> {
    const first = await this.simulate(await this.build(op));
    const unsigned = first.result?.auth ?? [];
    let auth = unsigned;
    let sim = first;
    let withAuth: Transaction | undefined;
    let validUntil = 0;
    if (authorize && auth.length > 0) {
      const latest = await this.server.getLatestLedger();
      validUntil = latest.sequence + AUTH_VALID_LEDGERS;
      auth = await authorize(auth, validUntil);
      withAuth = await this.build(op, auth);
      sim = await this.simulate(withAuth); // enforcing mode: runs __check_auth
    }
    const finalAuth = tamper ? await tamper(auth, unsigned, validUntil) : auth;
    const base = await this.build(op, withAuth || tamper ? finalAuth : undefined);
    const tx = rpc.assembleTransaction(base, sim).build();
    tx.sign(this.source);
    const r = sim.transactionData.build().resources;
    const resources: Resources = {
      instructions: r.instructions,
      diskReadBytes: r.diskReadBytes,
      writeBytes: r.writeBytes,
      readOnlyEntries: r.footprint.readOnly.length,
      readWriteEntries: r.footprint.readWrite.length,
      minResourceFee: sim.minResourceFee,
    };
    return { tx, cpuInstructions: r.instructions, auth: finalAuth, resources, sorobanData: sim.transactionData.build() };
  }

  /**
   * Builds and signs `op` with resources taken from an earlier honest
   * simulation, skipping simulation. Used to show that an invalid call (replay,
   * over-credit, forged auth) is rejected on-chain rather than only in simulation.
   */
  async buildWithData(op: xdr.Operation, data: xdr.SorobanTransactionData): Promise<Transaction> {
    const account = await this.server.getAccount(this.source.publicKey());
    const tx = new TransactionBuilder(account, { fee: '10000000', networkPassphrase: this.passphrase })
      .addOperation(op)
      .setSorobanData(data)
      .setTimeout(120)
      .build();
    tx.sign(this.source);
    return tx;
  }

  async send(tx: Transaction, cpuInstructions?: number): Promise<TxResult> {
    const envelopeBytes = tx.toEnvelope().toXDR().length;
    const sent = await this.server.sendTransaction(tx);
    if (sent.status === 'ERROR') {
      throw new DoorbellError(`rejected before reaching a ledger: ${sent.errorResult?.result.type}`, sent);
    }
    const got = await this.server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 });
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        hash: sent.hash,
        ledger: got.ledger,
        status: 'SUCCESS',
        feeCharged: got.resultXdr.feeCharged.toString(),
        cpuInstructions,
        envelopeBytes,
        returnValue: got.returnValue,
        contractEvents: got.events?.contractEventsXdr?.reduce((n, op) => n + op.length, 0),
        contractEventBytes: got.events?.contractEventsXdr?.flat().reduce((n, e) => n + e.toXDR().length, 0),
      };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      const r = got.resultXdr.result;
      let opResult: string | undefined;
      if (r.type === 'txFailed') {
        const first = r.results[0];
        if (first?.type === 'opInner' && first.tr.type === 'invokeHostFunction') {
          opResult = first.tr.invokeHostFunctionResult.type;
        } else {
          opResult = first?.type;
        }
      }
      return {
        hash: sent.hash,
        ledger: got.ledger,
        status: 'FAILED',
        feeCharged: got.resultXdr.feeCharged.toString(),
        cpuInstructions,
        envelopeBytes,
        resultCode: r.type,
        opResult,
      };
    }
    throw new DoorbellError(`transaction ${sent.hash} not found after polling`, got);
  }
}
