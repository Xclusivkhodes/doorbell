// Keeper queue logic against a scripted chain: no network, but the same
// error strings the RPC returns for a rejected simulation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, scValToNative, type xdr } from '@stellar/stellar-sdk';
import { DoorbellError, Keeper, REASON_CLAWED_BACK, attributeClawbacks, type Chain, type Deposit, type TickResult } from '../src/index.ts';

const VAULT = 'CBI5TTUHKRCNXA2H5FLK4H7OTTQYLLN7WSBE5452I7XWTTHMZYXLA4KU';
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const dep = (eventId: number, amount = 10_000_000n): Deposit => ({ eventId: BigInt(eventId), token: XLM, subId: 1n, amount });

interface Call { fn: string; ids: bigint[]; reason?: number }

/** A chain whose simulation rejects any credit() batch containing a "bad" event id. */
function scriptedChain(bad: Map<bigint, string>, sent: Call[]) {
  const decode = (op: xdr.Operation): Call => {
    const body = op.body;
    if (body.type !== 'invokeHostFunction') throw new Error('not a contract call');
    const hf = body.invokeHostFunctionOp.hostFunction;
    if (hf.type !== 'hostFunctionTypeInvokeContract') throw new Error('not invokeContract');
    const fn = String(hf.invokeContract.functionName);
    const args = hf.invokeContract.args;
    if (fn === 'credit') return { fn, ids: (scValToNative(args[1]!) as { event_id: bigint }[]).map((d) => BigInt(d.event_id)) };
    if (fn === 'quarantine') return { fn, ids: [BigInt((scValToNative(args[1]!) as { event_id: bigint }).event_id)], reason: Number(scValToNative(args[2]!)) };
    return { fn, ids: [] };
  };
  const chain = {
    source: Keypair.random(),
    async prepare(op: xdr.Operation) {
      const call = decode(op);
      if (call.fn === 'credit') {
        for (const id of call.ids) {
          const why = bad.get(id);
          if (why) throw new DoorbellError(`simulation failed: ${why}`, { error: why });
        }
      }
      return { tx: call, cpuInstructions: 1, resources: undefined };
    },
    async send(tx: Call) {
      sent.push(tx);
      return { hash: `h${sent.length}`, ledger: 1, status: 'SUCCESS', feeCharged: '1', envelopeBytes: 1 };
    },
  };
  return chain as unknown as Chain;
}

const fresh = (): Pick<TickResult, 'credited' | 'quarantined' | 'txs' | 'raced'> => ({ credited: [], quarantined: [], txs: [] });

test('a clawed-back payment is quarantined and the payments behind it still credit', async () => {
  const sent: Call[] = [];
  const bad = new Map([[3n, 'HostError: Error(Contract, #6)']]);
  const k = new Keeper({ chain: scriptedChain(bad, sent), vaultId: VAULT, floorLedger: 0, confirmDelayMs: 0 });
  const r = fresh();
  await k.process([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => dep(n)), r);
  // batch 1..10 rejected -> one by one, 3 quarantined (reason 6); 11..12 as a batch.
  assert.deepEqual(
    sent.map((c) => `${c.fn}:${c.ids.join(',')}${c.reason !== undefined ? '#' + c.reason : ''}`),
    ['credit:1', 'credit:2', 'quarantine:3#6', 'credit:4', 'credit:5', 'credit:6', 'credit:7', 'credit:8', 'credit:9', 'credit:10', 'credit:11,12'],
  );
  assert.equal(r.credited.length, 11);
  assert.equal(r.quarantined.length, 1);
  assert.equal(r.quarantined[0]!.reason, 6);
});

test('a host trap (no contract code) is quarantined with reason 0', async () => {
  const sent: Call[] = [];
  const k = new Keeper({ chain: scriptedChain(new Map([[1n, 'HostError: Error(WasmVm, InvalidAction)']]), sent), vaultId: VAULT, floorLedger: 0, confirmDelayMs: 0 });
  const r = fresh();
  await k.process([dep(1), dep(2)], r);
  assert.deepEqual(sent.map((c) => c.fn), ['quarantine', 'credit']);
  assert.equal(r.quarantined[0]!.reason, 0);
});

test('paused, not-a-keeper and RPC trouble never quarantine anything', async () => {
  for (const why of ['HostError: Error(Contract, #2)', 'HostError: Error(Contract, #1)']) {
    const sent: Call[] = [];
    const k = new Keeper({ chain: scriptedChain(new Map([[1n, why]]), sent), vaultId: VAULT, floorLedger: 0, confirmDelayMs: 0 });
    await assert.rejects(k.process([dep(1), dep(2)], fresh()));
    assert.equal(sent.length, 0);
  }
  const sent: Call[] = [];
  const chain = scriptedChain(new Map(), sent) as unknown as { prepare: () => Promise<never> };
  chain.prepare = async () => {
    throw new Error('fetch failed: ECONNRESET');
  };
  const k = new Keeper({ chain: chain as unknown as Chain, vaultId: VAULT, floorLedger: 0, confirmDelayMs: 0 });
  await assert.rejects(k.process([dep(1)], fresh()), /ECONNRESET/);
  assert.equal(sent.length, 0);
});

test('a replay (another keeper won) stops the pass without quarantining', async () => {
  const sent: Call[] = [];
  const k = new Keeper({ chain: scriptedChain(new Map([[1n, 'HostError: Error(Contract, #5)']]), sent), vaultId: VAULT, floorLedger: 0, confirmDelayMs: 0 });
  const r = fresh();
  await k.process([dep(1), dep(2)], r);
  assert.equal(sent.length, 0);
  assert.equal(r.raced, true);
});

test('a failure that clears on the confirm retry is credited, not quarantined', async () => {
  const sent: Call[] = [];
  const bad = new Map([[1n, 'HostError: Error(Contract, #6)']]);
  const chain = scriptedChain(bad, sent) as unknown as { prepare: (op: xdr.Operation) => Promise<unknown> };
  const real = chain.prepare.bind(chain);
  let calls = 0;
  chain.prepare = async (op) => {
    calls++;
    if (calls === 2) bad.delete(1n); // transient: gone by the confirm retry
    return real(op);
  };
  const k = new Keeper({ chain: chain as unknown as Chain, vaultId: VAULT, floorLedger: 0, confirmDelayMs: 0 });
  const r = fresh();
  await k.process([dep(1)], r);
  assert.deepEqual(sent.map((c) => c.fn), ['credit']);
  assert.equal(r.quarantined.length, 0);
});

test('a batch that exceeds the event-size limit on-chain is halved, not retried forever', async () => {
  const sent: Call[] = [];
  const chain = scriptedChain(new Map(), sent) as unknown as { send: (tx: Call) => Promise<unknown> };
  chain.send = async (tx: Call) => {
    sent.push(tx);
    // Testnet: max-payout deposits, more than 4 per tx exceed txMaxContractEventsSizeBytes.
    const ok = tx.ids.length <= 4;
    return { hash: 'h' + sent.length, ledger: 1, status: ok ? 'SUCCESS' : 'FAILED', opResult: ok ? undefined : 'invokeHostFunctionResourceLimitExceeded', feeCharged: '1', envelopeBytes: 1 };
  };
  const k = new Keeper({ chain: chain as unknown as Chain, vaultId: VAULT, floorLedger: 0, confirmDelayMs: 0 });
  const r = fresh();
  await k.process([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((n) => dep(n)), r);
  assert.equal(r.raced, undefined);
  assert.deepEqual(r.credited.map((d) => Number(d.eventId)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.equal(k.batchSize, 3);
  // 10 fails, 5 fails, then 3+2, and the rest at the learned size of 3 (no second failure).
  assert.deepEqual(sent.map((c) => c.ids.length), [10, 5, 3, 2, 3, 2, 3]);
  assert.equal(r.quarantined.length, 0);
});

test('attributeClawbacks: a clawback takes the uncredited payments before it, newest first', () => {
  // P1 100, clawback 60, P2 50, P3 30 (the live drill): P1 is the one clawed back.
  const deps = [dep(1, 100n), dep(3, 50n), dep(4, 30n)];
  assert.deepEqual([...attributeClawbacks(deps, [{ eventId: 2n, token: XLM, amount: 60n }])], [1n]);
  // 150 clawed after P1 and P2: both (newest first), never the later P3.
  assert.deepEqual([...attributeClawbacks([dep(1, 100n), dep(2, 100n), dep(4, 30n)], [{ eventId: 3n, token: XLM, amount: 150n }])].sort(), [1n, 2n]);
  // Other tokens, and clawbacks before any uncredited payment, attribute nothing.
  assert.equal(attributeClawbacks(deps, [{ eventId: 2n, token: 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU', amount: 60n }]).size, 0);
  assert.equal(attributeClawbacks(deps, [{ eventId: 0n, token: XLM, amount: 60n }]).size, 0);
});

test('process: clawed-back payments are quarantined (reason 100) in order, the rest credit in batches', async () => {
  const sent: Call[] = [];
  const k = new Keeper({ chain: scriptedChain(new Map(), sent), vaultId: VAULT, floorLedger: 0, confirmDelayMs: 0 });
  const r = fresh();
  await k.process([1, 2, 3, 4].map((n) => dep(n)), r, new Set([2n]));
  assert.deepEqual(
    sent.map((c) => `${c.fn}:${c.ids.join(',')}${c.reason !== undefined ? '#' + c.reason : ''}`),
    ['credit:1', `quarantine:2#${REASON_CLAWED_BACK}`, 'credit:3,4'],
  );
});
