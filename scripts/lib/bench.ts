// Helpers for live testnet measurements and e2e runs. Each run deploys its
// own fresh vault (admin = the guardian from setup) so the app's vault stays
// empty. Everything here is a real transaction.
import { Address, Keypair, Operation, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import {
  Chain,
  NO_LIMITS,
  controllerScVal,
  findDeposits,
  policyScVal,
  rulesScVal,
  txUrl,
  wAddress,
  type Deposit,
  type Rule,
  type Controller,
  type SpendPolicy,
  type TxResult,
} from '@doorbell/sdk';
import { asAdmin, ensureToken, ensureVault, vaultCall, vaultView } from './vault-admin.ts';
import type { Deployment, Keys } from './state.ts';

export const XLM = 10_000_000n; // stroops per XLM

export const txSummary = (r: TxResult) => ({
  hash: r.hash,
  status: r.status,
  ledger: r.ledger,
  feeCharged: r.feeCharged,
  resources: r.resources,
  contractEvents: r.contractEvents,
  contractEventBytes: r.contractEventBytes,
  envelopeBytes: r.envelopeBytes,
  resultCode: r.resultCode,
  opResult: r.opResult,
  url: txUrl(r.hash),
});

export function must(r: TxResult, what: string): TxResult {
  if (r.status !== 'SUCCESS') throw new Error(`${what} failed: ${r.resultCode} ${r.opResult} ${txUrl(r.hash)}`);
  return r;
}

/** A fresh throwaway key funded by Friendbot (retried; waits until RPC sees the account). */
export async function newFundedKey(chain: Chain): Promise<Keypair> {
  const kp = Keypair.random();
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await chain.ensureFunded(kp.publicKey());
    } catch {
      // Friendbot hiccup or rate limit: retry below
    }
    for (let i = 0; i < 5; i++) {
      if (await chain.accountExists(kp.publicKey())) return kp;
      await new Promise((r) => setTimeout(r, 1_500));
    }
  }
  throw new Error(`Friendbot did not fund ${kp.publicKey()}`);
}

export interface Bench {
  vaultId: string;
  deployTx?: string;
  token: string;
}

export async function deployBenchVault(chain: Chain, keys: Keys, dep: Deployment, label: string, token: string, minCredit: bigint): Promise<Bench> {
  if (!dep.vault) throw new Error('no vault wasm in deployment; run npm run setup');
  const v = await ensureVault(chain, dep.vault.wasmHash, dep.guardian.contractId, keys.keeper.publicKey(), label);
  await ensureToken(chain, keys, dep.guardian.contractId, v.contractId, token, minCredit);
  return { vaultId: v.contractId, deployTx: v.deploy?.hash, token };
}

export async function registerSub(
  chain: Chain,
  keys: Keys,
  dep: Deployment,
  vaultId: string,
  owner: string,
  label: string,
  rules: Rule[],
  opts: { controller?: Controller; policy?: SpendPolicy } = {},
): Promise<{ subId: bigint; tx: TxResult }> {
  const tx = must(
    await asAdmin(
      chain,
      keys,
      dep.guardian.contractId,
      vaultCall(vaultId, 'register_sub', [
        Address.fromString(owner).toScVal(),
        xdr.ScVal.scvString(label),
        controllerScVal(opts.controller ?? 'Admin'),
        rulesScVal(rules),
        policyScVal(opts.policy ?? NO_LIMITS),
      ]),
    ),
    'register_sub',
  );
  if (!tx.returnValue) throw new Error('register_sub returned nothing');
  return { subId: BigInt(scValToNative(tx.returnValue) as bigint), tx };
}

/** A plain SAC transfer to a W address: exactly what any sender's wallet/CLI does. */
export async function payW(payer: Chain, token: string, w: string, amount: bigint): Promise<TxResult> {
  return must(
    await payer.submitOp(
      Operation.invokeContractFunction({
        contract: token,
        function: 'transfer',
        args: [
          Address.fromString(payer.source.publicKey()).toScVal(),
          Address.fromString(w).toScVal(),
          nativeToScVal(amount, { type: 'i128' }),
        ],
      }),
    ),
    'transfer to W',
  );
}

/** Waits until RPC shows at least `n` uncredited W payments to the vault. */
export async function waitForDeposits(chain: Chain, vaultId: string, token: string, startLedger: number, n: number): Promise<Deposit[]> {
  const cursor = BigInt((await vaultView(chain, vaultId, 'cursor')) as bigint);
  for (let i = 0; i < 30; i++) {
    const { deposits } = await findDeposits(chain.server, { vaultId, tokens: [token], startLedger, cursor });
    if (deposits.length >= n) return deposits;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`expected ${n} deposits for ${vaultId}, RPC did not return them`);
}

export const creditOp = (vaultId: string, keeper: string, batch: xdr.ScVal): xdr.Operation =>
  vaultCall(vaultId, 'credit', [Address.fromString(keeper).toScVal(), batch]);

export { wAddress };
