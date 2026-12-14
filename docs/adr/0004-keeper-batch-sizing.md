# ADR 0004: Keeper batch size 10, halved on an on-chain resource-limit failure

- Status: accepted
- Date: Mon Dec 14, 2026 (D2–D3; adaptive halving added D9)

## Context
`credit(batch)` is all-or-nothing. The binding per-transaction limit on testnet is **contract event size** (`txMaxContractEventsSizeBytes` 16,384). CPU is
far below its 400 M instruction limit. Event size per deposit depends on the sub-account's rules: one `credited` summary per deposit, plus one SAC
`transfer` event per external payout. **Simulation doesn't enforce the event-size limit**: an oversized batch simulates fine and then fails on-chain with
`ResourceLimitExceeded` (seen on D2 and again on D9).

Measured on testnet ([day9-g3.json](../evidence/day9-g3.json)):

| Rules per deposit | Event bytes per deposit | Deposits that fit |
|---|---|---|
| 4 rules (split, 2 beneficiaries, time lock, sweep) | 1,176 | 13 (14 fails) |
| Maximum payouts (`MAX_ROUTES` = 16 SAC transfers) | 3,408 | 4 (5 fails) |

## Decision
- The keeper starts at **10**, which covers the common case with headroom.
- When a credit tx fails on-chain with `ResourceLimitExceeded` and the batch has more than one payment, nothing was credited. The keeper **halves** the batch,
  keeps the smaller size for the rest of the run, and retries in order. Other on-chain failures are still treated as a race: stop and re-read the cursor.
- The contract keeps `MAX_ROUTES` = 16 so that any **single** deposit always fits in one transaction. Batch size can then always shrink to a size that works.
- Keep events compact: no per-rule events.

## Consequences
- `+` No configuration. Mixed traffic gets the largest batches that fit, and a heavy sub-account can't stall the queue.
- `−` The first oversized batch costs one or two failed transactions (about 0.005–0.006 XLM each) before the keeper adapts.
- `−` A restart forgets the learned size. That costs at most another two failed transactions.

Evidence: live run handing 10 max-payout deposits to the real `Keeper`: 10 → FAILED [`7724e37d…`](https://stellar.expert/explorer/testnet/tx/7724e37d4bc144ad715cd8ae6464add68179a50c6980d76bc957975210c59467),
5 → FAILED [`b24cb211…`](https://stellar.expert/explorer/testnet/tx/b24cb21111b4e520586c9d80a1d99ec27a3a6fcb8fd50da38171e1cd56b2f9a7), then 3/2/3/2 all SUCCESS, starting with
[`a0de13af…`](https://stellar.expert/explorer/testnet/tx/a0de13afce308d3a0056c51b5786f31402ae8ac6e32c8040eeef9b4308acda0f). Unit test: `packages/sdk/test/keeper.test.ts`.
