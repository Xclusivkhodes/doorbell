// Gate G1: the guardian's __check_auth accepts its CAP-71 delegated primary
// signer on a real testnet call signed with JS SDK 17.4.0, and an impostor
// delegate is rejected on-chain.
import { Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import { guardianCall, guardianView, primaryAuthorizer, txUrl, type TxResult } from '@doorbell/sdk';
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
  const op = guardianCall(guardian, 'set_recovery_delay', [
    nativeToScVal(BigInt(dep.guardian.recoveryDelaySecs), { type: 'u64' }),
  ]);

  // 1. A real admin call authorized by the delegated primary.
  const ok = await chain.submitOp(op, primaryAuthorizer(chain, guardian, keys.primary));
  console.log(`delegated primary -> set_recovery_delay: ${ok.status} ${txUrl(ok.hash)}`);

  // 2. The same call, but an impostor G key attaches itself as the delegate and
  //    signs. Resources come from the honest simulation so the tx is applied
  //    and fails on-chain (the guardian requires exactly its stored primary).
  const impostor = Keypair.random();
  await chain.ensureFunded(impostor.publicKey());
  const forged = await chain.prepare(op, primaryAuthorizer(chain, guardian, keys.primary), (_signed, unsigned, until) =>
    primaryAuthorizer(chain, guardian, impostor)(unsigned, until),
  );
  const bad = await chain.send(forged.tx, forged.cpuInstructions);
  console.log(`impostor delegate -> set_recovery_delay: ${bad.status} ${bad.resultCode ?? ''} ${bad.opResult ?? ''} ${txUrl(bad.hash)}`);

  const primaryOnChain = await guardianView(chain, guardian, 'primary');
  const pass = ok.status === 'SUCCESS' && bad.status === 'FAILED' && primaryOnChain === keys.primary.publicKey();
  recordEvidence('day1-gates.json', 'G1', {
    gate: 'G1: guardian __check_auth with a CAP-71 delegated primary signer, signed with @stellar/stellar-sdk 17.4.0',
    result: pass ? 'PASS' : 'FAIL',
    at: new Date().toISOString(),
    guardian,
    primary: keys.primary.publicKey(),
    primaryOnChain,
    delegatedPrimaryCall: summary(ok),
    impostorDelegateCall: { ...summary(bad), impostor: impostor.publicKey() },
  });
  console.log(`G1 ${pass ? 'PASS' : 'FAIL'}`);
  if (!pass) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
