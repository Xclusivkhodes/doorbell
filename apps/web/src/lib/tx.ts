import {
  Account, Address, Keypair, Operation, TransactionBuilder, authorizeEntry, buildWithDelegatesEntry, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { primarySigScVal, recoverySigScVal, signRecovery } from '@doorbell/sdk';
import { NET, server } from './net.ts';
import type { Signer } from './signer.ts';

export interface Sent { hash: string; ledger: number; returnValue?: xdr.ScVal }

export class TxError extends Error {
  constructor(message: string, readonly hash?: string, readonly code?: number) {
    super(message);
  }
}

/** Contract error code (#n) in a simulation or RPC error, if any. */
export const contractErr = (e: unknown): number | undefined => {
  const m = /Error\(Contract, #(\d+)\)/.exec(String((e as Error)?.message ?? e));
  return m ? Number(m[1]) : undefined;
};

// Simulation needs no funded account: a random source with sequence 0 is fine for reads.
const READER = Keypair.random().publicKey();

export async function simulateRead(contract: string, fn: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal | undefined> {
  const tx = new TransactionBuilder(new Account(READER, '0'), { fee: '100', networkPassphrase: NET.passphrase })
    .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
    .setTimeout(0)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new TxError(('error' in sim && sim.error) || 'simulation failed', undefined, contractErr((sim as { error?: string }).error));
  return sim.result?.retval;
}
export async function view<T = unknown>(contract: string, fn: string, args: xdr.ScVal[] = []): Promise<T> {
  const v = await simulateRead(contract, fn, args);
  return (v === undefined ? undefined : scValToNative(v)) as T;
}

const credAddr = (e: xdr.SorobanAuthorizationEntry): string | undefined => {
  const c = e.credentials;
  switch (c.type) {
    case 'sorobanCredentialsAddress':
      return Address.fromScAddress(c.address.address).toString();
    case 'sorobanCredentialsAddressV2':
      return Address.fromScAddress(c.addressV2.address).toString();
    default:
      return undefined;
  }
};

export interface AuthPlan {
  /** Guardian contracts whose entries the signer authorizes as primary (CAP-71 delegate). */
  guardians?: string[];
  /** ML-DSA-65 secret key: authorizes guardian entries on the recovery path instead. */
  recoverySecret?: Uint8Array;
}

/**
 * Simulate, authorize (guardian primary via delegated auth, the signer's own
 * non-source entries, or the ML-DSA recovery path), re-simulate in enforcing
 * mode, assemble, sign with the signer and submit.
 */
export async function invoke(signer: Signer, op: xdr.Operation, plan: AuthPlan = {}, onStage?: (s: string) => void): Promise<Sent> {
  const stage = (s: string) => onStage?.(s);
  stage('Simulating');
  const account = await server.getAccount(signer.address);
  const build = (o: xdr.Operation, auth?: xdr.SorobanAuthorizationEntry[]) => {
    let finalOp = o;
    if (auth) {
      const body = o.body;
      if (body.type !== 'invokeHostFunction') throw new TxError('auth can only be attached to invokeHostFunction');
      finalOp = Operation.invokeHostFunction({ func: body.invokeHostFunctionOp.hostFunction, auth });
    }
    return new TransactionBuilder(new Account(account.accountId(), account.sequenceNumber()), { fee: '10000000', networkPassphrase: NET.passphrase })
      .addOperation(finalOp)
      .setTimeout(180)
      .build();
  };
  const first = await server.simulateTransaction(build(op));
  if (!rpc.Api.isSimulationSuccess(first)) throw new TxError(simError(first), undefined, contractErr(simError(first)));
  let sim = first;
  let auth = first.result?.auth ?? [];
  const needs = auth.filter((e) => credAddr(e) !== undefined);
  if (needs.length) {
    stage('Authorizing');
    const latest = await server.getLatestLedger();
    const validUntil = latest.sequence + 100;
    auth = await Promise.all(
      auth.map(async (entry) => {
        const who = credAddr(entry);
        if (!who) return entry;
        if (plan.guardians?.includes(who)) {
          if (plan.recoverySecret) {
            const sk = plan.recoverySecret;
            return authorizeEntry(entry, async (_p, payload) => ({ signatureScVal: recoverySigScVal(signRecovery(payload, sk)) }), validUntil, NET.passphrase);
          }
          const withDelegates = buildWithDelegatesEntry({ entry, validUntilLedgerSeq: validUntil, delegates: [{ address: signer.address }], signature: primarySigScVal() });
          return authorizeEntry(withDelegates, async (preimage, payload) => ({ signature: await signer.signAuth(preimage, payload), publicKey: signer.address }), validUntil, NET.passphrase, signer.address);
        }
        if (who === signer.address) {
          return authorizeEntry(entry, async (preimage, payload) => ({ signature: await signer.signAuth(preimage, payload), publicKey: signer.address }), validUntil, NET.passphrase);
        }
        throw new TxError('This call needs a signature from ' + who + ', which the connected key cannot give.');
      }),
    );
    const second = await server.simulateTransaction(build(op, auth));
    if (!rpc.Api.isSimulationSuccess(second)) throw new TxError(simError(second), undefined, contractErr(simError(second)));
    sim = second;
  }
  const assembled = rpc.assembleTransaction(build(op, needs.length ? auth : undefined), sim).build();
  stage('Waiting for signature');
  const signed = TransactionBuilder.fromXDR(await signer.signTx(assembled.toXDR()), NET.passphrase);
  stage('Submitting');
  const sent = await server.sendTransaction(signed);
  if (sent.status === 'ERROR') throw new TxError('Rejected before reaching a ledger: ' + sent.errorResult?.result.type, sent.hash);
  stage('Confirming');
  const got = await server.pollTransaction(sent.hash, { attempts: 40, sleepStrategy: () => 1000 });
  if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash: sent.hash, ledger: got.ledger, returnValue: got.returnValue };
  if (got.status === rpc.Api.GetTransactionStatus.FAILED) throw new TxError('Transaction failed on-chain', sent.hash);
  throw new TxError('Transaction not confirmed in time', sent.hash);
}

function simError(sim: rpc.Api.SimulateTransactionResponse): string {
  return 'error' in sim && sim.error ? String(sim.error) : 'simulation failed';
}

export const call = (contract: string, fn: string, args: xdr.ScVal[] = []) =>
  Operation.invokeContractFunction({ contract, function: fn, args });

export { recoverySigScVal };
