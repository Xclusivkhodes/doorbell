// Gate G2: an ML-DSA-65 recovery signature (@noble/post-quantum, FIPS 204
// context "doorbell-guardian:v1") is verified inside the guardian on testnet,
// and a forged (one-bit-flipped) signature fails on-chain. The pending
// recovery is then cancelled by the primary, so the guardian keeps its key.
import { Address } from '@stellar/stellar-sdk';
import {
  RECOVERY_CONTEXT,
  forgeRecoverySignature,
  guardianCall,
  guardianView,
  primaryAuthorizer,
  recoveryAuthorizer,
  txUrl,
  type TxResult,
} from '@doorbell/sdk';
import { Keypair } from '@stellar/stellar-sdk';
import { chainFor, loadOrCreateKeys, recordEvidence, requireDeployment } from '../lib/state.ts';

const summary = (r: TxResult) => ({
  hash: r.hash,
  status: r.status,
  ledger: r.ledger,
  feeCharged: r.feeCharged,
  cpuInstructions: r.cpuInstructions,
  envelopeBytes: r.envelopeBytes,
  resultCode: r.resultCode,
  opResult: r.opResult,
  url: txUrl(r.hash),
});

async function main(): Promise<void> {
  const keys = loadOrCreateKeys();
  const dep = requireDeployment();
  const chain = chainFor(keys);
  const guardian = dep.guardian.contractId;
  // The would-be new primary for this recovery attempt (fresh, throwaway).
  const candidate = Keypair.random().publicKey();
  const start = guardianCall(guardian, 'start_recovery', [Address.fromString(candidate).toScVal()]);
  const recover = recoveryAuthorizer(chain, guardian, keys.recovery.secretKey);

  // 1. Forged: sign honestly, compute resources, then flip one signature bit.
  const forgedTx = await chain.prepare(start, recover, forgeRecoverySignature(chain, guardian, keys.recovery.secretKey));
  const forged = await chain.send(forgedTx.tx, forgedTx.cpuInstructions);
  console.log(`forged ML-DSA start_recovery: ${forged.status} ${forged.resultCode ?? ''} ${forged.opResult ?? ''} ${txUrl(forged.hash)}`);
  const pendingAfterForged = await guardianView(chain, guardian, 'pending_recovery');

  // 2. Genuine ML-DSA-65 signature.
  const ok = await chain.submitOp(start, recover);
  console.log(`ML-DSA start_recovery: ${ok.status} ${txUrl(ok.hash)}`);
  const pending = (await guardianView(chain, guardian, 'pending_recovery')) as { new_primary: string; ready_at: bigint } | undefined;

  // 3. The primary cancels it (proves the cancel path and leaves the guardian as it was).
  const cancel = await chain.submitOp(guardianCall(guardian, 'cancel_recovery'), primaryAuthorizer(chain, guardian, keys.primary));
  console.log(`primary cancel_recovery: ${cancel.status} ${txUrl(cancel.hash)}`);

  const pass =
    forged.status === 'FAILED' &&
    pendingAfterForged == null &&
    ok.status === 'SUCCESS' &&
    pending?.new_primary === candidate &&
    cancel.status === 'SUCCESS';
  recordEvidence('day1-gates.json', 'G2', {
    gate: 'G2: ML-DSA-65 recovery signature verified inside doorbell-guardian on testnet; forged signature fails on-chain',
    result: pass ? 'PASS' : 'FAIL',
    at: new Date().toISOString(),
    guardian,
    context: RECOVERY_CONTEXT,
    recoveryPublicKeyBytes: keys.recovery.publicKey.length,
    candidatePrimary: candidate,
    forgedSignatureCall: { ...summary(forged), pendingAfter: pendingAfterForged ?? null },
    validSignatureCall: { ...summary(ok), pendingAfter: pending ? { new_primary: pending.new_primary, ready_at: String(pending.ready_at) } : null },
    primaryCancel: summary(cancel),
  });
  console.log(`G2 ${pass ? 'PASS' : 'FAIL'}`);
  if (!pass) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
