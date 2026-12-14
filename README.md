# Doorbell

**Programmable deposit addresses on Stellar.** One Doorbell vault gives every customer their own deposit address, a
Protocol 30 `W…` address, and runs that customer's rules the moment money lands: auto-save a percentage, split it between
people, lock part of it until a date, or sweep anything over a threshold. Each sub-account has its own spending policy. The
business's admin key is a guardian smart account with a **post-quantum ML-DSA-65 recovery key that's verified on-chain**, so
losing the main key (or one day having it broken) is recoverable without a custodian.

> Built for **Stellar Hacks: Full Orbit** (DoraHacks). Testnet only, unaudited. Every number and link below comes from a real
> testnet transaction; nothing is seeded or mocked.

**Try it live (testnet, no install):** [dashboard](https://xclusivkhodes.github.io/doorbell/) → **Just looking? Explore the live vault** · [pay this live address](https://xclusivkhodes.github.io/doorbell/pay/WDXMY65HXYOQSQQYRQ7LK4C2IZTTBITKF4NKOWFS6ZUUT6IFRZ67QAAAAAAAAAAAASVP6)
(sub-account 4; pay from a throwaway testnet key) · [hosted keeper runs](https://github.com/Xclusivkhodes/doorbell/actions/workflows/keeper.yml) (every 5 minutes; GitHub can delay scheduled runs).

**What's new compared with existing tools:** memos and muxed `M…`/`W…` addresses only *label* a payment, and with a pooled account
"you can no longer rely on the Stellar ledger to accumulate value, handle errors and atomicity" ([Stellar docs](https://developers.stellar.org/docs/build/guides/transactions/pooled-accounts-muxed-accounts-memos)). Doorbell
keeps each customer's balance, rules and spending policy **on-chain behind their `W…` address** and runs the rules when money lands.

## Provenance
The idea and technical design were researched before the hackathon opened (reading Stellar docs and running throwaway
experiments). **None of that research code is in this repository. All code here was written during the submission
period, starting Dec 14, 2026 16:00 UTC**; the git history shows it.

## The problem, and who it's for
Apps that hold pooled customer money (payroll, remittance, marketplaces, neobanks, savings apps, community treasuries) have to
work out **who each incoming payment belongs to**, then **do something with it**: put 20% into savings, pay a supplier their
share, hold a deposit until a date. Today that's memos people forget (and contract calls can't carry), one account per customer
(fees and clutter), or an off-chain ledger the customer has to trust.

Protocol 30's W-addresses solve the first half: one contract plus a `u64` id is a unique address per customer, for free. But a
W-address only *tags* a payment; no code runs when money arrives. **Doorbell is the second half:** each W-address belongs to a
sub-account with on-chain rules and a spending policy, enforced by the contract, with every balance provable on-chain.

## Where it fits: three scenarios
Each scenario compares the three ways to give customers their own deposit address on Stellar. The reserve and fee numbers come from the
Stellar docs ([lumens and reserves](https://developers.stellar.org/docs/learn/fundamentals/lumens), [fees](https://developers.stellar.org/docs/learn/fundamentals/fees-resource-limits-metering), [pooled accounts, muxed accounts and memos](https://developers.stellar.org/docs/build/guides/transactions/pooled-accounts-muxed-accounts-memos)); Doorbell's own
numbers come from real testnet txs in [day12-hosted.json](docs/evidence/day12-hosted.json) and [day9-keeper.json](docs/evidence/day9-keeper.json).

| Per customer | One Stellar account each | Pooled account + memo | Doorbell (pooled vault + `W…` sub-account) |
|---|---|---|---|
| Locked reserve | Minimum balance of 2 base reserves = **1 XLM**, plus **0.5 XLM** per trustline, so **1.5 XLM** to receive USDC. A sponsor can carry it, but someone locks it. | None: "no base reserves are needed for each account" | None: a `W…` address is not a ledger account ("muxed accounts do not exist on the ledger") |
| Setup cost | A create-account tx (network minimum fee 100 stroops per operation) plus the reserve above | None (pick a memo id) | One `register_sub` call: **0.060–0.109 XLM** in fees, measured on 4 real registrations (a fee, not a refundable reserve; the entry's TTL is extended by the keeper's upkeep) |
| Ongoing cost | Normal tx fees | Normal tx fees | Keeper fees: **0.2875666 XLM** in total for the 36-minute soak's 72 real payments (52 keeper txs) |
| Who knows each balance | The ledger | Only your off-chain database | The vault contract, on-chain, per sub-account and token |
| Mis-tagged payment | Can't happen (separate addresses) | Missing or wrong memo lands in the pool unattributed; the docs call copy-pasting memo ids "error-prone" | Unknown sub id goes to the house account (id 0), dust is skipped, uncreditable payments are quarantined, all on-chain ([day3-e2e.json](docs/evidence/day3-e2e.json), [day9-keeper.json](docs/evidence/day9-keeper.json)) |
| Rules on arrival | Off-chain code | Off-chain code | On-chain rules (split, multi-beneficiary, time lock, sweep) and a spending policy |

**Reconciliation error rates:** we found no public source that measures memo-related reconciliation errors, so we don't quote a
rate. The table shows what each design does with a mis-tagged payment instead. At scale the reserve gap is simple arithmetic from the
docs: 1,000 USDC-receiving customers on their own accounts lock 1,000 × 1.5 = 1,500 XLM in reserves; on memos or Doorbell, none.

1. **Contractor payroll platform.** Clients pay each contractor's `W…` address. A rule moves 20% into the contractor's tax-savings
   sub-account, and a spending policy caps withdrawals. With memos, every client has to type the right memo and the split runs
   off-chain; with an account per contractor, each one locks 1.5 XLM to hold USDC.
2. **Freelancer or invoicing studio.** One sub-account per client or project. A multi-beneficiary rule pays each collaborator their share
   as the payment lands, and a time lock holds a deposit until the delivery date. A payment to an unknown or closed id lands in the
   house account for review instead of disappearing into the pool.
3. **Remittance app.** Each recipient gets a `W…` address. A sweep rule moves anything over a threshold to the operator's treasury, and
   the recipient withdraws within a per-transaction cap. Limit: classic wallets can't pay a `W…` address (a protocol rule), so senders
   use the app, `/pay`, the CLI, or an atomic `deposit` call.

## Protocol 30, concretely
| Feature | Where it's used | Proof on testnet |
|---|---|---|
| **W-addresses** (CAP-84 muxed contract addresses, SEP-23 encoding) | Every sub-account's deposit address is `W(vault, sub_id)`. `vault.deposit(from, token, to: MuxedAddress, amount)` and `withdraw(…, to: MuxedAddress, …)` take W/M addresses ([`contracts/vault/src/lib.rs`](contracts/vault/src/lib.rs)). The keeper decodes the SAC `transfer` event's `to_muxed_id` ([`packages/sdk/src/vault.ts`](packages/sdk/src/vault.ts)). | Pay to W, then keeper credit [`044d9c9f…`](https://stellar.expert/explorer/testnet/tx/044d9c9f4d6ee304242cb25e65f1fbe87a7f71191c135ab2b806783827ae60e6) → [`deae8537…`](https://stellar.expert/explorer/testnet/tx/deae853750b839637b3112dd2ec17a92c112ba1d89b1b0b12c31f63a72150b5b); atomic deposit [`7b8aaca6…`](https://stellar.expert/explorer/testnet/tx/7b8aaca627088b37d325db7913ac8f8102579af74cc8b75a092c94fef5d2a014) |
| **ML-DSA-65 verify host function** (CAP-87, FIPS 204) | The guardian's recovery signer: `env.crypto().ml_dsa_65_verify(&key, &msg, &sig, &ctx)` inside `__check_auth`, with a 1,952-byte public key, a 3,309-byte signature and the context `doorbell-guardian:v1` ([`contracts/guardian/src/lib.rs`](contracts/guardian/src/lib.rs)). Signing happens in the browser or Node with `@noble/post-quantum`. | Valid signature [`6f9d63aa…`](https://stellar.expert/explorer/testnet/tx/6f9d63aad5235ce4981f15398caff4e7686c120dfb17b2b08de7bf5bc79d91ad); forged signature **fails on-chain** [`35a3f87b…`](https://stellar.expert/explorer/testnet/tx/35a3f87be2616124fb66a6e4c0f8c94da41abd7398d2a552e6f9bb50b1325c42) |
| Delegated auth (Protocol 27, CAP-71) | The guardian's primary signer is a delegated G-account (exactly one delegate, which must equal the stored primary). | Primary call [`d7b4d79a…`](https://stellar.expert/explorer/testnet/tx/d7b4d79ad0b84819a8a3a16cc3279f139fd5c8a0c5d0ec87623c4ed0b273b04d); impostor delegate fails [`f9427004…`](https://stellar.expert/explorer/testnet/tx/f94270043f1405eb3a859cdf0b6b288e98b78928d1996c65bbece32317965178) |

## Architecture
```mermaid
flowchart LR
  S["Sender: wallet via /pay, CLI, or a contract"] -- "SAC transfer(from, W…, amount)" --> SAC["SAC token<br/>XLM / Circle USDC"]
  S -- "deposit(from, token, W…, amount)<br/>rules run in the sender's tx" --> V
  SAC -- "transfer event<br/>{amount, to_muxed_id}" --> K["Keeper (stateless)<br/>apps/keeper"]
  K -- "credit(batch)<br/>cursor + solvency checked" --> V["doorbell-vault<br/>sub-accounts, rules, policies,<br/>quarantine, claims"]
  V -- "payouts (try_transfer)<br/>failures become claims" --> P["Beneficiaries / other subs / sweep targets"]
  G["doorbell-guardian (admin)<br/>CAP-71 primary +<br/>ML-DSA-65 recovery + delay"] -- "admin auth" --> V
  D["Dashboard + /pay<br/>apps/web (no backend)"] -- "views + getEvents" --> V
  D -- "signs as owner / primary / ML-DSA seed" --> G
```

Design decisions: [ADR 0001 DeFindex cut](docs/adr/0001-cut-defindex-adapter.md) ·
[0002 W-addresses + keeper credit](docs/adr/0002-w-addresses-and-keeper-credit.md) ·
[0003 ML-DSA recovery with delay](docs/adr/0003-guardian-ml-dsa-recovery.md) ·
[0004 batch sizing and halving](docs/adr/0004-keeper-batch-sizing.md) ·
[0005 tighten-alone policy](docs/adr/0005-policy-tighten-alone.md).

## Live on testnet
The current app deployment ([deployment.json](docs/evidence/deployment.json)) from `npm run setup` (wasm hashes match [`artifacts/SHA256SUMS`](artifacts/SHA256SUMS); setup checks them before uploading):

| What | Contract | Notes |
|---|---|---|
| Vault | [`CDXMY65HXYOQSQQYRQ7LK4C2IZTTBITKF4NKOWFS6ZUUT6IFRZ67REJV`](https://stellar.expert/explorer/testnet/contract/CDXMY65HXYOQSQQYRQ7LK4C2IZTTBITKF4NKOWFS6ZUUT6IFRZ67REJV) | wasm `e6b8829a…800b83c6`, deploy [`6b50f38d…`](https://stellar.expert/explorer/testnet/tx/6b50f38d1d4a710919ad0f3127a71c96d140f148e61a03f6d1b6b43ae2ca2fb9) (ledger 6250073) |
| Guardian (vault admin) | [`CDDTKBFF7BUWZ7UEL6FZTJBRMPJKT7AQXYFYDV72NBSQ3JVOKTLXYGCN`](https://stellar.expert/explorer/testnet/contract/CDDTKBFF7BUWZ7UEL6FZTJBRMPJKT7AQXYFYDV72NBSQ3JVOKTLXYGCN) | wasm `467739e5…fa9de275`, deploy [`98adcbbc…`](https://stellar.expert/explorer/testnet/tx/98adcbbca61706e3b8a41cfd80916058e3a8a5022d52ace058b94051ff380ec7) |
| XLM SAC (allow-listed) | [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) | native |
| Circle USDC SAC (allow-listed) | [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA) | testnet USDC |

Sub-account 4 ("Soak shop": 20% to savings, 5% beneficiary, 30% locked for a day, sweep over 300 XLM) took the 36-minute soak.
Its deposit address is `WDXMY65HXYOQSQQYRQ7LK4C2IZTTBITKF4NKOWFS6ZUUT6IFRZ67QAAAAAAAAAAAASVP6`.

**Hosted dashboard:** [https://xclusivkhodes.github.io/doorbell/](https://xclusivkhodes.github.io/doorbell/) (GitHub Pages, built by [`pages.yml`](.github/workflows/pages.yml) from `main`). On the Connect page,
**Just looking? Explore the live vault** makes a Friendbot-funded throwaway testnet key in your browser and opens the vault above
(you can read everything; changes need its guardian). **Organisations → Open the live vault** does the same once connected. [Pay this live address](https://xclusivkhodes.github.io/doorbell/pay/WDXMY65HXYOQSQQYRQ7LK4C2IZTTBITKF4NKOWFS6ZUUT6IFRZ67QAAAAAAAAAAAASVP6) with a throwaway testnet key
created on the page (Friendbot-funded); `/pay` deep links work through the SPA fallback.

**Hosted keeper:** [`keeper.yml`](.github/workflows/keeper.yml) runs one stateless pass every 5 minutes with a dedicated testnet keeper key
(repo secret `DOORBELL_KEEPER_SECRET`, added with `npm run ops:ci-keeper`, never committed), and the TTL upkeep every 6 hours and on manual
runs. Run [`49380179073`](https://github.com/Xclusivkhodes/doorbell/actions/runs/49380179073) credited a real CLI payment
([`cd40dbb3…`](https://stellar.expert/explorer/testnet/tx/cd40dbb33fab775659799b71d085d45df16ed7fdb5ad8deaf5a2aec41379b569) →
[`d7d891ba…`](https://stellar.expert/explorer/testnet/tx/d7d891ba07ee14dc88c6e3c8bc305c8f57d4d5268248916ea4af6fb9a164ad43)); run
[`49380480237`](https://github.com/Xclusivkhodes/doorbell/actions/runs/49380480237) did the TTL upkeep. **GitHub can delay or skip
scheduled runs under load**, so credits on plain transfers may take longer than 5 minutes. When you need a credit now, use **Run workflow** on
[the keeper workflow](https://github.com/Xclusivkhodes/doorbell/actions/workflows/keeper.yml) or run `npm run keeper -- --once` locally. Funds are safe while no keeper runs. Atomic `deposit` (the default on `/pay`) needs no keeper.

## Verify in 5 minutes (judge path)
**No install (1 min):** open any link above or in [the evidence table](#evidence). Each one is a real testnet transaction, including the ones
that are *supposed* to fail on-chain.

**Run it yourself (about 4 minutes, Node ≥ 22.12, no Rust needed):**
```bash
git clone https://github.com/Xclusivkhodes/doorbell.git && cd doorbell
npm ci                 # ~10 s
npm run setup          # ~35 s: Friendbot-funds throwaway keys in .doorbell/, deploys YOUR guardian + vault from artifacts/, allow-lists XLM + USDC
npm run gates          # ~40 s: G1 delegated primary + impostor rejected, G2 ML-DSA-65 valid + forged signature on-chain, platform check
npm run e2e            # ~95 s: fresh vault; pay a W-address, keeper credits it, 25% split lands; atomic deposit; unknown id -> house;
                       #        dust skipped; replayed event, over-credit and non-keeper credit all rejected on-chain; books balance
npm run web            # dashboard on http://127.0.0.1:5173 (Vite uses the next free port if 5173 is taken)
```
Every command prints stellar.expert links for the transactions it sent. Gates, e2e and ops scripts also record each run: a new timestamped file in `docs/evidence/runs/` plus a line in
`docs/evidence/runs/index.json` (never overwritten), and the latest result per key in `docs/evidence/dayN-*.json`, so
`git diff` shows your own tx hashes next to the earlier ones.

**In the dashboard:** **Connect** → paste the `primary` secret from `.doorbell/keys.json` (it controls your guardian, so you act as admin), or
create a throwaway key (view and pay only) → **Orgs** → **Open** → paste `vault.contractId` from `.doorbell/deployment.json`. Then:
open a sub-account, set rules (the live preview matches the contract exactly), open its **/pay** link and pay it from a throwaway key, and run
`npm run keeper` in another terminal to watch the rules fire. Or **Create** a fresh org from the browser (it generates and asks you to back up an ML-DSA seed).

**CLI** (uses a Friendbot-funded throwaway key saved in `.doorbell/`, or `DOORBELL_PAYER_SECRET`):
```bash
npm run doorbell -- pay WDXMY65HXYOQSQQYRQ7LK4C2IZTTBITKF4NKOWFS6ZUUT6IFRZ67QAAAAAAAAAAAASVP6 3            # plain SAC transfer to a W-address (add --atomic for deposit, --asset USDC|C…)
npm run doorbell -- verify <tx-hash>      # decodes the payment or credit events; for a keeper-credited payment, finds the credit tx and shows the split
```

Optional, more live checks: `npm run e2e:1` (4 subs, XLM + DEX-bought USDC, withdraw and policy, claims), `npm run e2e:quarantine` (clawback drill),
`npm run gate:g3` (credit() budget). Full test suite: `npm test` (needs Rust 1.91.1 from `rust-toolchain.toml`).

## What works
- **Vault** (`contracts/vault`): pooled sub-accounts, each with a W deposit address and up to 8 rules (split to a sub-account or address,
  multi-beneficiary split, time lock, sweep over a threshold). Money comes in two ways: the keeper `credit(batch)` for plain SAC transfers
  (strictly increasing event cursor, per-token solvency check, dust floor, unknown ids to a house account), or an atomic `deposit`.
  Failed payouts become claims. Money out: the owner's `withdraw` (free balance only, never locked tranches) within a per-sub `SpendPolicy`,
  which the owner can tighten alone but can't loosen without the admin. The admin can't withdraw a sub's money; it can only take slack.
- **Hardening:** payments that can't be credited (a SAC clawback, a token taken off the allow-list, a host trap) are **quarantined** on-chain
  instead of stalling the queue, and the admin can release or drop them. Permissionless `extend_ttl` on both contracts.
- **Guardian** (`contracts/guardian`): CAP-71 delegated primary; ML-DSA-65 recovery that only works after a delay, which only the primary can cancel.
- **Keeper** (`npm run keeper`): stateless (restarts from the on-chain cursor), safe to run twice. Batches of up to 10, halved when a batch hits the per-tx event limit. Runs TTL upkeep every 6 h.
- **Dashboard + /pay** (`npm run web`, [docs/dashboard.md](docs/dashboard.md)): create or open an org, sub-accounts with W-addresses and QR codes,
  a rules editor whose preview matches the contract (golden vectors), spending policy, ML-DSA recovery, keeper health, and quarantined payments. No backend.
- **SDK** (`@doorbell/sdk`): W-address utils, guardian auth builders, event decoders (tested on events captured from real txs), rule preview, keeper engine.

## Evidence
| Claim | Proof | Write-up |
|---|---|---|
| Keeper credits a plain W payment; rules run | [`044d9c9f…`](https://stellar.expert/explorer/testnet/tx/044d9c9f4d6ee304242cb25e65f1fbe87a7f71191c135ab2b806783827ae60e6) → [`deae8537…`](https://stellar.expert/explorer/testnet/tx/deae853750b839637b3112dd2ec17a92c112ba1d89b1b0b12c31f63a72150b5b) | [day3-e2e.json](docs/evidence/day3-e2e.json) |
| Two keepers race; the loser fails on-chain (Replay) | [`5ead8d5c…`](https://stellar.expert/explorer/testnet/tx/5ead8d5ce81beed772ad2c8fa9478fc49854f7ebf75ccd7144e4f7cf151fd6ac) / [`ca0594cc…`](https://stellar.expert/explorer/testnet/tx/ca0594cc79970f568c65ed9c65ef63dca7173f26d737a83a39bfbd15c99b5ab8) | [day4-day5](docs/gates/day4-day5.md) |
| Policy: over the per-tx cap fails; owner tightens alone; loosening alone fails | [`443570c0…`](https://stellar.expert/explorer/testnet/tx/443570c01b5b16ca431f965e500b322e57ae918df7d50113f3a5e107ae1e6b06) · [`6db326a0…`](https://stellar.expert/explorer/testnet/tx/6db326a0772253dbc5a6156fccc24b24fe9352f2ba1932023cb67b7797d69896) · [`e3001676…`](https://stellar.expert/explorer/testnet/tx/e3001676a6d82a899d03791e8930663a9c1fe0b3f174fc6d9431f16441950aa8) | [day4-day5](docs/gates/day4-day5.md) |
| USDC beneficiary without a trustline gets a claim and later claims it | [`d52a801b…`](https://stellar.expert/explorer/testnet/tx/d52a801bc24f79637567310e9feeb8b2f405f487a775723b0155aaa0b2847903) | [day4-day5](docs/gates/day4-day5.md) |
| ML-DSA-65 recovery: valid, forged fails, primary cancels | [`6f9d63aa…`](https://stellar.expert/explorer/testnet/tx/6f9d63aad5235ce4981f15398caff4e7686c120dfb17b2b08de7bf5bc79d91ad) · [`35a3f87b…`](https://stellar.expert/explorer/testnet/tx/35a3f87be2616124fb66a6e4c0f8c94da41abd7398d2a552e6f9bb50b1325c42) · [`671efd60…`](https://stellar.expert/explorer/testnet/tx/671efd60bd19985b4727df05c3957a85a98b521eaf3d435bbb7b8e8569e8d16e) | [day1-gates.json](docs/evidence/day1-gates.json), [day4-day5](docs/gates/day4-day5.md) |
| Clawed-back payment quarantined, the rest credited, admin release solvency-checked | [`1e6204ef…`](https://stellar.expert/explorer/testnet/tx/1e6204efb8872f7b03cde03592e346c50f1df21461da4ebd0fd612cb4c4a9956) · [`db782eb4…`](https://stellar.expert/explorer/testnet/tx/db782eb400a42dc054c96195f95d84f180e527d68521f92660244f4ff9c2173b) · [`8991b0ca…`](https://stellar.expert/explorer/testnet/tx/8991b0ca4338407d2f6cb742e2d60f697d2a5206871fc910fed56a2d9b154373) | [day9-day10](docs/gates/day9-day10.md) |
| Hosted keeper (GitHub Actions) credits a real CLI payment; split balanced | [`cd40dbb3…`](https://stellar.expert/explorer/testnet/tx/cd40dbb33fab775659799b71d085d45df16ed7fdb5ad8deaf5a2aec41379b569) → [`d7d891ba…`](https://stellar.expert/explorer/testnet/tx/d7d891ba07ee14dc88c6e3c8bc305c8f57d4d5268248916ea4af6fb9a164ad43) | [day12-hosted.json](docs/evidence/day12-hosted.json) |
| Hosted `/pay` page pays the live vault atomically | [`fb7c3f2b…`](https://stellar.expert/explorer/testnet/tx/fb7c3f2b92ff664773252fec0de50ffa42735c30e6dc39b3072c82a50bfe8ad6) | [day12-hosted.json](docs/evidence/day12-hosted.json) |
| 36-min soak: 72 real payments, 71 as expected, p50 5 s, a mid-run restart | [day9-keeper.json](docs/evidence/day9-keeper.json) (`soak`) | [day9-day10](docs/gates/day9-day10.md) |
| Per-tx budget: 4 rules, 10 deposits = 15.95 M instr, 11,760 B events; max payouts fit 4 per tx | [`36195e00…`](https://stellar.expert/explorer/testnet/tx/36195e008e0e896ed0d38d33bd259b92833a03094cec17f50d8ad717175c512f) · [`655860bf…`](https://stellar.expert/explorer/testnet/tx/655860bf1990c75538858e74136b89390369653d7886635aa13a9429fce51fcd) | [day9-g3.json](docs/evidence/day9-g3.json) |
| Keeper adapts to the event limit (10 → 5 → 3) | [`7724e37d…`](https://stellar.expert/explorer/testnet/tx/7724e37d4bc144ad715cd8ae6464add68179a50c6980d76bc957975210c59467) · [`a0de13af…`](https://stellar.expert/explorer/testnet/tx/a0de13afce308d3a0056c51b5786f31402ae8ac6e32c8040eeef9b4308acda0f) | [ADR 0004](docs/adr/0004-keeper-batch-sizing.md) |

All gate write-ups: [day 1](docs/gates/day1.md) · [days 2–3](docs/gates/day2-day3.md) · [days 4–5](docs/gates/day4-day5.md) · [days 9–10](docs/gates/day9-day10.md) · [day 11 judge dry run](docs/gates/day11-judge-dry-run.md) · [day 12 hosted + dry run](docs/gates/day12-hosted-dry-run.md).
Raw JSON: [`docs/evidence/`](docs/evidence/).

## Code quality
- **Tests:** 41 vault tests and 19 guardian tests (Rust, including proptests for conservation: `to_subs + paid_out + claims + locked + kept = amount`),
  and 89 TypeScript tests (SDK, keeper engine, event decoders on captured testnet events, CLI explain/parse helpers, dashboard validation, evidence history).
- **Golden vectors:** the contract's own rule engine and validator produce `contracts/vault/golden/*.json`. The SDK preview and the dashboard's checks replay them, and CI fails if they drift.
- **CI** (`.github/workflows/ci.yml`): fmt, clippy `-D warnings`, cargo tests, strict `tsc`, TS tests, golden drift check.
- Checked maths with `overflow-checks = true`; every outbound token call is isolated. Security self-review: [docs/security.md](docs/security.md).

## Limits and accepted risks
- **Testnet only, unaudited.** Keys in `.doorbell/` are throwaway testnet keys (gitignored).
- **Classic wallets can't pay a W-address** (a protocol rule: W works only as a contract-call argument). Use `/pay`, the CLI or a contract.
- **Keeper liveness:** rules on plain transfers run only while some keeper runs. The hosted keeper is a GitHub cron, which GitHub can delay or skip. Funds are safe meanwhile. The keeper is trusted to attribute clawbacks and can quarantine, but it can't move money.
- **Clawback after credit:** if an issuer claws back a payment that was already credited, the vault is short for that token (negative slack, shown on the dashboard), and the fix is an admin top-up. This happened once in the soak and is still visible on the setup vault (80 DBS, a throwaway test asset).
- **Only the guardian's authorization is post-quantum;** transaction sources are Ed25519.
- An issuer `mint` straight to a W-address emits `mint`, not `transfer`. The keeper ignores it, and it stays as slack.
- **DeFindex yield was cut** ([ADR 0001](docs/adr/0001-cut-defindex-adapter.md)). Savings use a sub-account with a strict policy.
- Full list: [docs/security.md](docs/security.md#accepted-risks).

## Stack
Protocol 30 · soroban-sdk `=30.0.0` · Rust 1.91.1 · Stellar CLI 30.0.1 · `@stellar/stellar-sdk` 17.4.0 · `@noble/post-quantum` 0.8.0 · React 19 + Vite 8 · Stellar Wallets Kit 2.8.0 · Node ≥ 22.12

UI design (tokens, fonts, brand and mockups) comes from the project's design teammate. `apps/web` uses the tokens and component CSS as plain CSS. The fonts are SIL OFL (Familjen Grotesk, Instrument Sans, IBM Plex Mono).

For contributors and coding agents: [AGENTS.md](AGENTS.md).

## License
MIT
