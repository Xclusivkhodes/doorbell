// D5 live checks for doorbell-guardian on testnet, on a fresh throwaway
// guardian (its own random primary and ML-DSA-65 recovery key, kept only in
// memory) so the app's guardian is untouched. Every rejection below is a
// transaction that was applied and FAILED on the ledger, not just a failed
// simulation:
//  1. wrong FIPS 204 context string                 -> FAILED
//  2. valid ML-DSA signature on set_primary          -> FAILED (not whitelisted)
//  3. valid ML-DSA start_recovery                     -> SUCCESS (pending, delay)
//  4. valid ML-DSA signature on cancel_recovery      -> FAILED (cancel is primary-only)
//  5. finish_recovery before the delay               -> FAILED (RecoveryNotReady)
//  6. finish_recovery after the delay                -> SUCCESS, primary rotated
//  7. the old primary                                 -> FAILED (BadDelegates)
//  8. the new primary administers a vault whose admin is this guardian -> SUCCESS
import { randomBytes } from 'node:crypto';
import {
  Address,
  Keypair,
  SorobanDataBuilder,
  authorizeInvocation,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import {
  Chain,
  guardianCall,
  guardianConstructorArgs,
  guardianView,
  newRecoverySeed,
  primaryAuthorizer,
  recoveryAuthorizer,
  recoveryKeysFromSeed,
  recoverySigScVal,
  signRecovery,
  xlmSac,
  type TxResult,
} from '@doorbell/sdk';
import { chainFor, loadOrCreateKeys, recordEvidence, requireDeployment } from '../lib/state.ts';
import { must, newFundedKey, txSummary } from '../lib/bench.ts';
import { ensureVault, vaultCall, vaultView } from '../lib/vault-admin.ts';

const DELAY = 30;
const results: Record<string, unknown> = {};
let failures = 0;
function check(name: string, ok: boolean, detail: Record<string, unknown>): void {
  results[name] = { ok, ...detail };
  if (!ok) failures++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const keys = loadOrCreateKeys();
  const dep = requireDeployment();
  const chain = chainFor(keys);
  const p1 = await newFundedKey(chain);
  const p2 = await newFundedKey(chain);
  const rk = recoveryKeysFromSeed(newRecoverySeed());
  const { contractId: g, deploy } = await chain.ensureContract(
    dep.guardian.wasmHash,
    randomBytes(32),
    guardianConstructorArgs(p1.publicKey(), rk.publicKey, BigInt(DELAY)),
  );
  console.log(`throwaway guardian ${g}`);
  results.setup = { guardian: g, wasmHash: dep.guardian.wasmHash, deployTx: deploy?.hash, primary: p1.publicKey(), newPrimary: p2.publicKey(), delaySecs: DELAY };
  const recover = recoveryAuthorizer(chain, g, rk.secretKey);
  const asP1 = primaryAuthorizer(chain, g, p1);
  const asP2 = primaryAuthorizer(chain, g, p2);
  const start = guardianCall(g, 'start_recovery', [Address.fromString(p2.publicKey()).toScVal()]);

  // 1. wrong context: honest resources, then re-sign with another context string
  const wrongCtx = recoveryAuthorizer(chain, g, rk.secretKey, {
    sign: (payload) => ml_dsa65.sign(payload, rk.secretKey, { context: new TextEncoder().encode('doorbell-guardian:v0') }),
  });
  const w = await chain.prepare(start, recover, (_s, unsigned, until) => wrongCtx(unsigned, until));
  const r1 = await chain.send(w.tx);
  check('wrong-context ML-DSA signature rejected on-chain', r1.status === 'FAILED' && (await guardianView(chain, g, 'pending_recovery')) == null, txSummary(r1));

  // Calls the recovery key may not make are refused by simulation, so they are
  // built by hand: a recovery-signed auth entry for the call, and the footprint
  // of an honestly simulated recovery call with this entry's nonce swapped in.
  const template = (await chain.prepare(start, recover)).sorobanData;
  const { Operation } = await import('@stellar/stellar-sdk');
  async function forceRecoveryCall(fn: string, args: xdr.ScVal[]): Promise<TxResult> {
    const latest = (await chain.server.getLatestLedger()).sequence;
    const invocation = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({ contractAddress: Address.fromString(g).toScAddress(), functionName: fn, args }),
      ),
      subInvocations: [],
    });
    const entry = await authorizeInvocation({
      signer: async (_preimage, payload) => ({ signatureScVal: recoverySigScVal(signRecovery(payload, rk.secretKey)) }),
      validUntilLedgerSeq: latest + 100,
      invocation,
      publicKey: g,
      networkPassphrase: chain.passphrase,
      authV2: false,
    });
    const c = entry.credentials;
    if (c.type !== 'sorobanCredentialsAddress') throw new Error("unexpected credentials " + c.type);
    const nonceKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(g).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: c.address.nonce })),
        durability: xdr.ContractDataDurability.temporary,
      }),
    );
    const fp = template.resources.footprint;
    const isNonce = (k: xdr.LedgerKey) => k.type === 'contractData' && k.contractData.key.type === 'scvLedgerKeyNonce';
    const res = template.resources;
    const data = new SorobanDataBuilder(template)
      .setFootprint(fp.readOnly, [...fp.readWrite.filter((k) => !isNonce(k)), nonceKey])
      .setResources(res.instructions + 2_000_000, res.diskReadBytes, res.writeBytes + 1_000)
      .setResourceFee(BigInt(template.resourceFee.toString()) + 1_000_000n)
      .build();
    const body = guardianCall(g, fn, args).body;
    if (body.type !== 'invokeHostFunction') throw new Error('unexpected op');
    const op = Operation.invokeHostFunction({ func: body.invokeHostFunctionOp.hostFunction, auth: [entry] });
    return chain.send(await chain.buildWithData(op, data));
  }

  // 2. valid recovery signature on a non-whitelisted fn
  const r2 = await forceRecoveryCall('set_primary', [Address.fromString(p2.publicKey()).toScVal()]);
  check('valid ML-DSA signature cannot call set_primary (on-chain)', r2.status === 'FAILED' && (await guardianView(chain, g, 'primary')) === p1.publicKey(), txSummary(r2));

  // 3. genuine start_recovery
  const r3 = must(await chain.submitOp(start, recover), 'start_recovery');
  const pending = (await guardianView(chain, g, 'pending_recovery')) as { new_primary: string; ready_at: bigint };
  check('ML-DSA start_recovery succeeds and sets a delayed pending recovery', pending?.new_primary === p2.publicKey(), {
    ...txSummary(r3),
    readyAt: String(pending?.ready_at),
  });

  // 4. valid recovery signature on cancel_recovery
  const r4 = await forceRecoveryCall('cancel_recovery', []);
  check('recovery key cannot cancel (cancel is primary-only, on-chain)', r4.status === 'FAILED' && (await guardianView(chain, g, 'pending_recovery')) != null, txSummary(r4));

  // 5. finish before the delay
  const r5 = await forceRecoveryCall('finish_recovery', []);
  check('finish_recovery before the delay rejected on-chain', r5.status === 'FAILED' && (await guardianView(chain, g, 'primary')) === p1.publicKey(), txSummary(r5));

  // 6. wait out the delay (ledger time), then finish
  const readyAt = Number(pending.ready_at);
  for (;;) {
    const now = Number((await chain.server.getLatestLedger()).sequence);
    const hdr = await chain.server.getLedgers({ startLedger: now, pagination: { limit: 1 } });
    const closeTime = Number(hdr.ledgers[0]?.ledgerCloseTime ?? 0);
    if (closeTime > readyAt + 5) break;
    await sleep(5_000);
  }
  // Positive control: the same hand-built path succeeds once the call is allowed,
  // so the rejections above are the contract's decisions, not a bad footprint.
  const r6 = must(await forceRecoveryCall('finish_recovery', []), 'finish_recovery');
  check('finish_recovery after the delay rotates the primary (same hand-built tx path)', (await guardianView(chain, g, 'primary')) === p2.publicKey(), txSummary(r6));

  // 7. the old primary is locked out (honest resources from the new primary, then signed by the old one)
  const setDelay = guardianCall(g, 'set_recovery_delay', [nativeToScVal(BigInt(DELAY), { type: 'u64' })]);
  const op7 = await chain.prepare(setDelay, asP2, (_s, unsigned, until) => asP1(unsigned, until));
  const r7 = await chain.send(op7.tx);
  check('old primary rejected on-chain after recovery', r7.status === 'FAILED', txSummary(r7));

  // 8. the recovered primary administers a vault whose admin is this guardian
  const v = await ensureVault(chain, dep.vault!.wasmHash, g, keys.keeper.publicKey(), `d5-${g}`);
  const allow = vaultCall(v.contractId, 'allow_token', [Address.fromString(xlmSac()).toScVal(), nativeToScVal(1_000_000n, { type: 'i128' })]);
  const r8 = must(await chain.submitOp(allow, asP2), 'allow_token by new primary');
  const min = await vaultView(chain, v.contractId, 'min_credit', [Address.fromString(xlmSac()).toScVal()]);
  check('recovered primary administers the vault through the guardian', BigInt(min as bigint) === 1_000_000n, {
    vault: v.contractId,
    vaultDeployTx: v.deploy?.hash,
    ...txSummary(r8),
  });

  recordEvidence('day5-guardian.json', 'D5', { result: failures === 0 ? 'PASS' : 'FAIL', at: new Date().toISOString(), ...results });
  console.log(`D5 guardian live: ${failures === 0 ? 'PASS' : `${failures} FAILED`}`);
  if (failures) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

export type { TxResult, Keypair, Chain };
