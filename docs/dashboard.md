# Dashboard (plan D6–D8): `apps/web`

A Vite + React app in the monorepo that drives the deployed contracts from the browser. It has no backend and no seed data.
Every number on screen comes from a contract view (`config`, `sub`, `balance`, `liabilities`, `slack`, `spent`,
`min_credit`, guardian `primary` / `recovery_key` / `recovery_delay` / `pending_recovery`, SAC `balance`) or from
`getEvents` (vault, guardian and SAC `transfer` events), and each event links to Stellar Expert (testnet).

```bash
npm ci
npm run web            # http://127.0.0.1:5173 (Vite dev server)
npm run build -w @doorbell/web   # static build in apps/web/dist
```

## Screens
| Route | What it does |
|---|---|
| `/connect` | Stellar Wallets Kit (Freighter, xBull, Albedo, LOBSTR), a new throwaway testnet key (Friendbot-funded, kept in localStorage), or a pasted testnet secret. |
| `/orgs` | **Create**: generate an ML-DSA-65 recovery seed in the browser, require a backup download, then deploy a guardian (primary = you) and a vault (admin = guardian) from the release wasm hashes, and allow-list XLM and USDC through the guardian. **Open**: any existing vault by id. |
| `/overview` | What the vault owes its sub-accounts (`liabilities`), split into available, time-locked, and claims plus house, per token. Also: what the vault holds, slack, keeper health, smart-account and guardian state, and recent activity. Shows a clear empty state for a fresh organisation. |
| `/subs` | Every sub-account (ids `1..next_sub_id-1`) with its W-address, balances, rule chips, controller, status and last activity, plus the form to open a new one. |
| `/subs/:id` | W-address (grouped, copyable), a QR of the **/pay link**, free / locked / total balances with each tranche's unlock time, rules, owner withdraw, and a timeline of that sub-account's events. |
| `/subs/:id/rules` | Rules editor with a **live preview** (below). Saving calls `set_rules`, signed by the owner or the guardian depending on the controller. |
| `/subs/:id/policy` | `set_policy` form. It shows whether the change tightens or loosens the policy, and therefore who must sign: the owner alone, or the owner plus the guardian. It also shows `spent()` for the current window. |
| `/recovery` | Load the seed backup (checked against the on-chain key's sha256), start a recovery (ML-DSA-65 signature), show the countdown to `ready_at` from ledger time, finish (with the seed, or the primary), cancel (primary only), set the delay, rotate the seed, and list guardian events. |
| `/activity` | Every vault, guardian and W-transfer event in the RPC retention window, newest first. |
| `/pay/:W` | Public payment page (desktop and mobile). It reads the payee's label and `min_credit` from chain, then makes one `vault.deposit` call from a wallet or a throwaway key. It also gives the contract-call command for paying from code. |

## Copy rules applied
- W-addresses **cannot** receive classic wallet payments. The UI never says "any Stellar wallet can pay this address".
  It points people to the /pay link or to a contract call (`vault.deposit`, or a token `transfer` to the W-address that the keeper credits).
  The QR codes encode the /pay URL, not the bare W-address.
- There are no "Sample data" badges: the class was removed from the copied design CSS and no component renders one.

## Live preview = contract math
`@doorbell/sdk` `previewDeposit(rules, token, amount, balance, now)` is a line-by-line mirror of `rules.rs` `apply_deposit`:
1. Splits and beneficiaries: each takes `bps` of the **full** amount.
2. Matured tranches are released.
3. Time locks: each takes `bps` of what is **still unallocated**, in rule order (locks compound). A lock is skipped if it has already matured or all 16 tranches are used. A lock with the same `release_at` as an existing tranche joins it.
4. The rest goes to free balance.
5. Sweeps: free balance above the threshold leaves, which can include older free balance.

All of it uses floor division. Where the mockup described a different order, the contract's order wins.
The design mockup applied locks to the gross amount; the contract takes them from what is left after splits.

**Golden vectors.** `cargo test -p doorbell-vault golden_preview_vectors` runs 48 deterministic scenarios (189 deposits:
random splits, beneficiaries, 0–2 time locks, sweeps, two tokens, token-filtered rules, maturing tranches) through the
real engine. It writes `contracts/vault/golden/preview-vectors.json`, and the Rust test fails if the engine's output changes.
`packages/sdk/test/preview.test.ts` replays the same scenarios through `previewDeposit` and must match exactly: free balance,
every tranche, each beneficiary's and sweep's payout, splits to the other sub-account, and conservation.
(The first draft of the preview took locks from the post-split amount instead of compounding them, and these vectors caught it.)

Live cross-check: the 08 screenshot previews 12.5 XLM against the post-withdrawal balance. The next real payment (18 XLM,
tx `fb65721a…`) emitted `moved 3.6 · paidOut 0.9 · locked 4.05 · kept 9.45`, which is exactly what the preview gives for 18.

## Signing
- `src/lib/tx.ts` simulates, authorizes, re-simulates in enforcing mode, assembles, has the signer sign, then submits and polls.
- Guardian (admin) entries use CAP-71 delegated auth: `buildWithDelegatesEntry` + `authorizeEntry`, where the connected key signs as the primary. A wallet signs through `signAuthEntry`.
- Recovery calls replace that with an ML-DSA-65 signature from the loaded seed, using the context `doorbell-guardian:v1`.
- The owner's own entries are source-account auth, so a transaction signature is enough.
- Reads simulate from a random unfunded source, so viewing never needs a key.

## Keeper health
The keeper's state is all on-chain. A W-address transfer whose event id is above `config().cursor` is **waiting**.
The UI shows the number waiting, how far behind the keeper is, the cursor's ledger, the last keeper credit with its tx, and each keeper's XLM fee reserve.
If the connected key is a local key in the keeper list, "Run the keeper once from this tab" runs the SDK's `Keeper.tick()`.
/pay deposits are credited atomically and never wait for the keeper.

## Live run on testnet (2026-12-14, 18:15–18:32 UTC)
Raw events, read back from testnet: [docs/evidence/day6-dashboard.json](evidence/day6-dashboard.json).
This ran against the setup deployment: vault `CBI5TTUH…A4KU`, guardian `CABUJIZR…LWYD`. All of the following was done through the UI in headless Chrome:
- Opened 2 sub-accounts, "Ama's design studio" and "Tax reserve".
- Saved 4 rules on sub-account 1: 20% split to Tax reserve, 5% to a beneficiary, 30% time lock, and a sweep above 100 XLM.
- Made 7 /pay deposits from 5 fresh throwaway payers: 120, 75.5, 60, 33, 12.5 and 18 XLM to sub-account 1, and 40 XLM to sub-account 2. Each emitted `credited` plus `moved`, and the sweeps fired once free balance passed 100.
- Withdrew 10 XLM as the owner.
- Tightened the policy (per tx 50, per period 150 every 24 h). The owner signed alone, and the event shows `tightened: true`.
- Tried a 60 XLM withdrawal, which was refused with contract error #27.
- Started a recovery with the ML-DSA seed, waited out the 120 s delay, and finished it with the seed. Then started another and cancelled it with the primary.

Two steps were outside the UI:
- A plain SAC `transfer` of 25 XLM to Tax reserve's W-address, sent by a script, as any contract-aware sender would.
- `npm run keeper -- --once`, which credited that transfer (tx `44c2ddcb…`).

The UI showed the transfer as "1 waiting" before the keeper ran, and "Up to date" after.

A separate organisation was created end to end from `/orgs` with a fresh key: guardian deploy, vault deploy, and 2× `allow_token`. Its overview shows the empty state.

The screenshots (`/workspace/doorbell-screens/`, outside the repo) are captures of these runs.

## Not verified here
- **Real wallet extensions** (Freighter, xBull, LOBSTR) and Albedo's popup. The box has no browser extensions, so every live run used the local-key signer. The Wallets Kit path calls `signTransaction` and `signAuthEntry`; guardian admin calls rely on the wallet supporting `signAuthEntry`.
- USDC payments through /pay: the throwaway payers hold no USDC. USDC is listed, and the vault's USDC path was proven in E2E #1.
- Activity only goes back as far as RPC retention (about 7 days on testnet); older history is on Stellar Expert.
