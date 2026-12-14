# Doorbell

**Programmable deposit addresses on Stellar.** One Doorbell vault gives every customer their own deposit address
(a Protocol 30 `W…` address), and each customer's rules run when money lands: auto-save a percentage, split between
people, lock until a date, or sweep anything over a threshold. The vault's admin is a guardian smart account with a
delegated primary signer (Protocol 27, CAP-71) and a post-quantum ML-DSA-65 recovery key (Protocol 30, CAP-87).

> Built for **Stellar Hacks: Full Orbit** (DoraHacks). Status: **day 1 of the build** — testnet only, unaudited.

## Provenance
The idea and technical design were researched before the hackathon opened (reading Stellar docs and running throwaway
experiments). **None of that research code is in this repository. All code here was written during the submission
period, starting Dec 14, 2026 16:00 UTC**; the git history shows it.

## What works today
- `contracts/vault` — pooled sub-accounts, each with a `W…` deposit address and up to 8 rules (split to a sub-account or address,
  multi-beneficiary split, time lock, sweep over threshold). Two ways money comes in:
  - **atomic** `deposit(from, token, W…, amount)` — rules run in the sender's own transaction;
  - **keeper** `credit(batch)` — for plain SAC transfers to a `W…` address; strictly increasing event cursor (no replays),
    on-chain solvency check (a keeper can't credit money that never arrived), dust floor, unknown ids parked in a house account.
  Failed payouts become claims; the admin can only take slack (funds nobody is owed).
- `contracts/guardian` — the admin account: CAP-71 delegated primary, ML-DSA-65 recovery with a cancellable delay.
- `packages/sdk` (`@doorbell/sdk`) — RPC helpers, guardian auth builders (delegated primary + ML-DSA), recovery keys.
- `npm run setup` — idempotent testnet deploy with throwaway keys; `npm run redeploy` for fresh addresses.
- Proven on testnet with real transactions: [day 1 gates](docs/gates/day1.md) · [vault, G3 budget and live e2e](docs/gates/day2-day3.md).

Coming next: the keeper daemon, withdrawals with spending policies, the CLI, the dashboard and `/pay` page.

## Quick start
Requirements: Node ≥ 22.12, and (only to rebuild contracts) Rust 1.91.1 via `rust-toolchain.toml` + Stellar CLI 30.0.1.
```bash
npm ci
npm run setup          # funds throwaway testnet keys with Friendbot, deploys the guardian
npm run gates          # setup + G1 + G2 + platform check, prints tx links
npm run e2e            # live vault e2e on a fresh vault: keeper + atomic paths, replay/over-credit rejected on-chain
npm run gate:g3        # credit() budget for N=1,5,10 deposits with 4 rules
npm test               # contract tests + typecheck + TS unit tests
```
Nothing is seeded or mocked: the app starts empty and every number comes from testnet.

## Stack
Protocol 30 · soroban-sdk `=30.0.0` · Rust 1.91.1 · Stellar CLI 30.0.1 · `@stellar/stellar-sdk` 17.4.0 · `@noble/post-quantum` 0.8.0 · Node ≥ 22.12

## Security
Testnet only. Unaudited. Keys live in `.doorbell/` (gitignored) and are throwaway testnet keys. Only the guardian's
*authorization* is post-quantum; the fee-paying transaction source is still Ed25519.

## License
MIT
