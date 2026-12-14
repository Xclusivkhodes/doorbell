// Platform-feature check: confirms the public testnet services Doorbell
// depends on actually work today, with real calls (no mocks).
//   - RPC health / protocol version / event retention, getEvents, queryEvents (expected absent)
//   - Friendbot funding
//   - Circle testnet USDC: issuer + SAC exist, a G account can open a trustline,
//     faucet page reachable (the drip itself is a browser/captcha flow)
import { Address, Keypair, Operation, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import { TESTNET, TESTNET_USDC, txUrl, usdcSac, xlmSac } from '@doorbell/sdk';
import { chainFor, loadDeployment, loadOrCreateKeys, recordEvidence } from './lib/state.ts';

type Check = { name: string; ok: boolean; detail: unknown };
const checks: Check[] = [];
const check = (name: string, ok: boolean, detail: unknown) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
};

async function rpcRaw(method: string, params: unknown = {}): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
  const res = await fetch(process.env.DOORBELL_RPC_URL ?? TESTNET.rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return (await res.json()) as { result?: unknown; error?: { code: number; message: string } };
}

async function main(): Promise<void> {
  const keys = loadOrCreateKeys();
  const chain = chainFor(keys);

  // RPC
  const health = await chain.server.getHealth();
  check('rpc getHealth', health.status === 'healthy', {
    status: health.status,
    latestLedger: health.latestLedger,
    oldestLedger: health.oldestLedger,
    ledgerRetentionWindow: health.ledgerRetentionWindow,
  });
  const version = await chain.server.getVersionInfo();
  check('rpc protocol 30', version.protocolVersion === 30, {
    protocolVersion: version.protocolVersion,
    rpcVersion: version.version,
  });
  const q = await rpcRaw('queryEvents');
  check('queryEvents absent on public RPC (use getEvents)', q.error?.code === -32601, q.error ?? 'method exists');

  // getEvents: real SAC transfer events from the last ~1000 ledgers
  const start = Math.max(health.oldestLedger, health.latestLedger - 1000);
  const ev = await chain.server.getEvents({
    startLedger: start,
    filters: [{ type: 'contract', contractIds: [xlmSac()], topics: [[xdr.ScVal.scvSymbol('transfer').toXDR('base64'), '*', '*', '*']] }],
    limit: 20,
  });
  const first = ev.events[0];
  check('getEvents (XLM SAC transfer, topic filter + wildcards)', ev.events.length > 0, {
    startLedger: start,
    returned: ev.events.length,
    sample: first ? { id: first.id, ledger: first.ledger, txHash: first.txHash, value: String(scValToNative(first.value) ?? '') } : null,
  });
  const dep = loadDeployment();
  if (dep) {
    const gev = await chain.server.getEvents({
      startLedger: start,
      filters: [{ type: 'contract', contractIds: [dep.guardian.contractId] }],
      limit: 50,
    });
    // Our gate transactions are recent; run this after npm run gates to see them.
    check('getEvents (our guardian contract events, last ~1000 ledgers)', true, {
      note: gev.events.length > 0 ? 'events found' : 'no guardian activity in the window (run npm run gate:g1 first)',
      guardian: dep.guardian.contractId,
      returned: gev.events.length,
      topics: [...new Set(gev.events.map((e) => String(scValToNative(e.topic[0]!))))],
    });
  }

  // Friendbot
  const fresh = Keypair.random();
  let fundTx: string | undefined;
  try {
    fundTx = await chain.ensureFunded(fresh.publicKey());
  } catch (e) {
    check('friendbot', false, String(e));
  }
  if (fundTx) check('friendbot funds a new account', true, { account: fresh.publicKey(), tx: txUrl(fundTx) });

  // Circle USDC
  const issuerRes = await fetch(`${TESTNET.horizonUrl}/accounts/${TESTNET_USDC.getIssuer()}`);
  check('Circle USDC issuer account exists', issuerRes.ok, { issuer: TESTNET_USDC.getIssuer(), http: issuerRes.status });
  check('Circle USDC SAC deployed', await chain.contractExists(usdcSac()), usdcSac());
  if (fundTx) {
    const acct = await chain.server.getAccount(fresh.publicKey());
    const tx = new TransactionBuilder(acct, { fee: '1000', networkPassphrase: chain.passphrase })
      .addOperation(Operation.changeTrust({ asset: TESTNET_USDC }))
      .setTimeout(60)
      .build();
    tx.sign(fresh);
    const trust = await chain.send(tx);
    check('USDC trustline (changeTrust) for a G account', trust.status === 'SUCCESS', { account: fresh.publicKey(), tx: txUrl(trust.hash) });
    // The trustline is visible through the SAC too.
    const bal = await chain.simulateOp(
      Operation.invokeContractFunction({
        contract: usdcSac(),
        function: 'balance',
        args: [Address.fromString(fresh.publicKey()).toScVal()],
      }),
    );
    check('USDC SAC balance() readable for the new trustline', bal !== undefined, { balance: bal ? String(scValToNative(bal)) : null });
  }
  const faucet = await fetch('https://faucet.circle.com/', { redirect: 'follow' });
  check('Circle faucet page reachable', faucet.ok, { url: 'https://faucet.circle.com', http: faucet.status, note: 'drip itself is an interactive web form (not automated here)' });

  const pass = checks.every((c) => c.ok);
  recordEvidence('day1-gates.json', 'platform', {
    gate: 'Platform features on public testnet (Friendbot, Circle USDC + trustline, RPC getEvents)',
    result: pass ? 'PASS' : 'FAIL',
    at: new Date().toISOString(),
    rpc: process.env.DOORBELL_RPC_URL ?? TESTNET.rpcUrl,
    checks,
  });
  console.log(`platform check ${pass ? 'PASS' : 'FAIL'}`);
  if (!pass) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
