// Vault administration through the guardian (CAP-71 delegated primary).
import { Address, Operation, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { createHash } from 'node:crypto';
import { primaryAuthorizer, type Chain, type TxResult } from '@doorbell/sdk';
import type { Keys } from './state.ts';

export const vaultCall = (vaultId: string, fn: string, args: xdr.ScVal[] = []): xdr.Operation =>
  Operation.invokeContractFunction({ contract: vaultId, function: fn, args });

/** Submit a vault call that needs the admin (guardian) signature. */
export const asAdmin = (chain: Chain, keys: Keys, guardianId: string, op: xdr.Operation): Promise<TxResult> =>
  chain.submitOp(op, primaryAuthorizer(chain, guardianId, keys.primary));

export async function vaultView(chain: Chain, vaultId: string, fn: string, args: xdr.ScVal[] = []): Promise<unknown> {
  const v = await chain.simulateOp(vaultCall(vaultId, fn, args));
  return v === undefined ? undefined : scValToNative(v);
}

/** Deploys a vault (admin = guardian) with a deterministic salt, if not deployed yet. */
export async function ensureVault(
  chain: Chain,
  wasmHash: string,
  guardianId: string,
  keeper: string,
  saltLabel: string,
): Promise<{ contractId: string; deploy?: TxResult }> {
  const salt = createHash('sha256').update(`doorbell-vault|${guardianId}|${wasmHash}|${saltLabel}`).digest();
  return chain.ensureContract(wasmHash, salt, [Address.fromString(guardianId).toScVal(), Address.fromString(keeper).toScVal()]);
}

/** Allow-lists a token unless it already is with the same min_credit. */
export async function ensureToken(
  chain: Chain,
  keys: Keys,
  guardianId: string,
  vaultId: string,
  token: string,
  minCredit: bigint,
): Promise<TxResult | undefined> {
  const current = await vaultView(chain, vaultId, 'min_credit', [Address.fromString(token).toScVal()]);
  if (current !== undefined && current !== null && BigInt(current as bigint) === minCredit) return undefined;
  return asAdmin(
    chain,
    keys,
    guardianId,
    vaultCall(vaultId, 'allow_token', [Address.fromString(token).toScVal(), nativeToScVal(minCredit, { type: 'i128' })]),
  );
}
