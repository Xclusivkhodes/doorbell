# ADR 0002: W-addresses plus a keeper `credit()`, with an atomic `deposit()` path

- Status: accepted
- Date: Mon Dec 14, 2026 (D2–D3)

## Context
A business that holds pooled customer money must know who each incoming payment belongs to. Memos get forgotten and contract calls
can't carry them, and a contract per customer costs fees and clutter. Protocol 30 adds **W-addresses** (CAP-84, SEP-23 muxed contract
addresses): one contract `C…` plus a `u64` id gives every customer a unique deposit address at no cost. But a W-address only *tags* a
payment. A plain SAC `transfer(from, W…, amount)` credits the contract's token balance and emits
`transfer{to: C…, data: {amount, to_muxed_id}}`. **No contract code runs**, so rules can't fire inside that transaction.

## Decision
Two ways money comes in, and both use the W-address:
1. **Keeper path, for any sender.** An off-chain keeper reads the SAC `transfer` events whose `to` is the vault and whose data has a `u64`
   `to_muxed_id`, and calls `credit(batch)`. The contract never trusts the keeper on amounts:
   - **Strictly increasing event cursor.** Event ids pack `(toid << 32) | index`, so a replay or reorder fails with #5 Replay.
   - **Per-token solvency.** After crediting, `liabilities ≤ vault token balance` (#6 Insolvent), so a keeper can't credit money that never arrived.
   - **Dust floor** per token (skipped, cursor advances), **unknown ids → house account** (id 0), and keeper auth plus keeper-list membership.
   - **Payment-specific failures are quarantined, not retried forever** (see [security.md](../security.md) F1).
2. **Atomic path, for contract-aware senders.** `deposit(from, token, to: MuxedAddress, amount)` pulls the funds and runs the rules in the
   sender's own transaction. It pulls to the plain `C…` (no muxed id), so a keeper never double-counts it. The `/pay` page uses this path.

The keeper is **stateless**: each tick reads `cursor()` from chain and scans from `max(deploy ledger, ledger of cursor, RPC oldest ledger)`.
Restarts and a second keeper are safe; the loser of a race fails on-chain with Replay.

## Consequences
- `+` Every customer gets a free deposit address on one contract. Any SAC holder can pay it with a contract call (CLI, `/pay`, other contracts).
- `+` Rules run in seconds (soak: p50 5 s from payment ledger to credit ledger, max 25 s; [day9-day10](../gates/day9-day10.md)).
- `−` Classic `Payment` ops can't target a W-address, so plain wallets can't pay it. The UI never says "any Stellar wallet"; it links `/pay`.
- `−` Liveness depends on someone running a keeper. It's permissionless to *run* but the admin chooses who may *credit*. Funds are never at
  risk if the keeper stops; only rule execution waits.
- `−` The keeper is trusted for attribution (which payment a clawback took). Accepted risk, see [security.md](../security.md).

Evidence: keeper path pay [`044d9c9f…`](https://stellar.expert/explorer/testnet/tx/044d9c9f4d6ee304242cb25e65f1fbe87a7f71191c135ab2b806783827ae60e6) → credit [`deae8537…`](https://stellar.expert/explorer/testnet/tx/deae853750b839637b3112dd2ec17a92c112ba1d89b1b0b12c31f63a72150b5b), atomic deposit
[`7b8aaca6…`](https://stellar.expert/explorer/testnet/tx/7b8aaca627088b37d325db7913ac8f8102579af74cc8b75a092c94fef5d2a014) ([day3-e2e.json](../evidence/day3-e2e.json)); keeper race lost on-chain with Replay
[`ca0594cc…`](https://stellar.expert/explorer/testnet/tx/ca0594cc79970f568c65ed9c65ef63dca7173f26d737a83a39bfbd15c99b5ab8) ([day4-day5](../gates/day4-day5.md)).
