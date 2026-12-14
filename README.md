# Doorbell

**Programmable deposit addresses on Stellar.** One Doorbell vault gives every customer their own deposit address
(a Protocol 30 `W…` address), and each customer's rules run when money lands: auto-save a percentage, split between
people, lock until a date, or sweep anything over a threshold. The vault's admin is a guardian smart account with a
delegated primary signer (Protocol 27, CAP-71) and a post-quantum ML-DSA-65 recovery key (Protocol 30, CAP-87).

> Built for **Stellar Hacks: Full Orbit** (DoraHacks). Status: **days 9–10 of the build (hardening)** — testnet only, unaudited.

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
  Money out: the owner's `withdraw` (free balance only, never locked tranches) within a per-sub `SpendPolicy`
  (per-tx cap, per-period cap, allowed destinations). An owner can tighten their own policy alone; loosening needs the
  admin too. The admin can freeze a sub and reassign house funds to a sub (its rules run), but can never withdraw a sub's money.
- `contracts/guardian` — the admin account: CAP-71 delegated primary, ML-DSA-65 recovery with a delay that only the
  primary can cancel; key changes by the primary cancel a pending recovery.
- `packages/sdk` (`@doorbell/sdk`) — W addresses, guardian auth builders (delegated primary + ML-DSA), recovery keys,
  vault/guardian event decoders (tested against events captured from real testnet transactions), and the keeper engine.
- **Keeper robustness.** A payment that can't be credited (a USDC/SAC clawback, a token taken off the allow-list, a host trap) is
  **quarantined** on-chain: the cursor moves past it, everything behind it is still credited, and the dashboard lists it with
  Release / Drop for the guardian. The keeper reads SAC `clawback` events and attributes them to the right payment. A frozen
  beneficiary trustline turns that payout into a claim. Permissionless `extend_ttl` on both contracts keeps idle state alive
  (the daemon runs it every 6 h).
- `apps/keeper` — the keeper daemon (`npm run keeper`): batches of up to 10 (halves when a batch hits the per-tx event limit),
  stateless (restarts from the on-chain cursor), safe to run twice. Soaked for 36 min on testnet with real payments.
- `apps/web` — the dashboard and the public `/pay` page (`npm run web`). It connects through Stellar Wallets Kit or a throwaway testnet key and can create an org (guardian + vault + seed backup). It covers sub-accounts with W-addresses and /pay QR codes, a rules editor whose live preview matches the contract engine to the unit (golden vectors), spending policy, ML-DSA recovery, and keeper health. Every number is read from testnet. See [docs/dashboard.md](docs/dashboard.md).
- `npm run setup` — idempotent testnet deploy with throwaway keys; `npm run redeploy` for fresh addresses.
- Proven on testnet with real transactions: [day 1 gates](docs/gates/day1.md) · [vault, G3 budget and live e2e](docs/gates/day2-day3.md) ·
  [withdrawals, policy, keeper, E2E #1 with XLM + USDC, guardian hardening](docs/gates/day4-day5.md) ·
  [hardening: quarantine, soak, G3 re-measure](docs/gates/day9-day10.md) · [security pass](docs/security.md) ·
  [ADR 0001: DeFindex adapter cut](docs/adr/0001-cut-defindex-adapter.md).

Coming next: the CLI, demo video and submission polish.

## Quick start
Requirements: Node ≥ 22.12, and (only to rebuild contracts) Rust 1.91.1 via `rust-toolchain.toml` + Stellar CLI 30.0.1.
```bash
npm ci
npm run setup          # Friendbot-funds throwaway keys in .doorbell/, deploys guardian + vault, allow-lists XLM + USDC
npm run gates          # setup + G1 + G2 + platform check, prints tx links
npm run e2e            # live vault e2e on a fresh vault: keeper + atomic paths, replay/over-credit rejected on-chain
npm run gate:g3        # credit() budget for N=1,5,10 deposits with 4 rules (G3_SCENARIO=maxpayout for 16 payouts each)
npm run e2e:1          # live E2E #1: 4 subs, XLM + DEX-bought testnet USDC, keeper, withdraw/policy, house, claims
npm run e2e:quarantine # live clawback drill: clawed-back payment quarantined, the rest credited, admin release
npm run test:golden    # contract-generated golden vectors vs the SDK preview and the dashboard's validation
npm run web            # dashboard + /pay on http://127.0.0.1:5173 (Vite picks the next free port if it's taken)
npm run keeper         # keeper daemon for the setup vault (-- --once for one pass, -- --ttl for one TTL upkeep)
npm run soak -- --minutes 35   # with the keeper running: real payments trickle in, then every one is checked
npm test               # contract tests + typecheck + TS unit tests
```
Nothing is seeded or mocked: the app starts empty and every number comes from testnet.

**Open the setup vault in the dashboard.** `npm run setup` writes the vault id to `.doorbell/deployment.json` (`vault.contractId`).
In the dashboard: **Connect** → paste the `primary` secret from `.doorbell/keys.json` (it controls the guardian, so you can act
as admin) or create a throwaway key (view and pay only) → **Orgs** → **Open** → paste the vault id. Or create a new org from
the browser. Run `npm run keeper` next to it so payments to the W-addresses get credited.

On npm 11 `npm ci` warns that some install scripts aren't in `allowScripts`. That is harmless here: none of them is needed to run.

## Stack
Protocol 30 · soroban-sdk `=30.0.0` · Rust 1.91.1 · Stellar CLI 30.0.1 · `@stellar/stellar-sdk` 17.4.0 · `@noble/post-quantum` 0.8.0 · React 19 + Vite 8 · Stellar Wallets Kit 2.8.0 · Node ≥ 22.12

UI design (tokens, fonts, brand and mockups) comes from the project's design teammate; `apps/web` uses the tokens and component CSS as plain CSS. The fonts are SIL OFL (Familjen Grotesk, Instrument Sans, IBM Plex Mono).

## Security
Testnet only. Unaudited. Self-review, findings and accepted risks: [docs/security.md](docs/security.md). Keys live in `.doorbell/` (gitignored) and are throwaway testnet keys. Only the guardian's
*authorization* is post-quantum; the fee-paying transaction source is still Ed25519.

## License
MIT
