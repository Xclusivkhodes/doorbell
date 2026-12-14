# Days 4–5: withdrawals, spend policy, house reassignment, keeper daemon, guardian hardening

Every result below is a real Stellar testnet transaction. Raw JSON: [day4-e2e1.json](../evidence/day4-e2e1.json),
[day5-guardian.json](../evidence/day5-guardian.json), [day1-gates.json](../evidence/day1-gates.json) (G1/G2 re-run against
the current guardian). Explorer: `https://stellar.expert/explorer/testnet/tx/<hash>`.

Wasm (see `artifacts/SHA256SUMS`): guardian `1e3c702869bd…3f7f10`, vault `d83a9b5b080f…275d3941`. All live runs below used exactly these artifacts (an earlier pass ran on a vault build from before the zero-amount fix; it was redeployed and every live check re-run).
App deployment (`npm run setup`): guardian `CABUJIZRS3FCCKX77WQEAMQJG44U573CZNOCN6BJ5GDVBI5EVHTQLWYD`,
vault `CBI5TTUHKRCNXA2H5FLK4H7OTTQYLLN7WSBE5452I7XWTTHMZYXLA4KU` (empty). A second `npm run setup` was a no-op.

## What was added
**Vault**
- `withdraw(sub_id, token, to: MuxedAddress, amount)`: owner auth; free (unlocked) balance only; blocked while the sub is
  frozen; allowed while the vault is paused (pause stops money *in*, it never traps users' money). `to` may be a G/C or a
  muxed M/W address (exchange deposits). Withdrawing to the vault itself is refused.
- `SpendPolicy` enforcement: `per_tx_max`, `period_max` per `period_secs` window (the window starts at the first
  withdrawal after the last one expired; failed attempts don't count), `allowed_dests` (matched on the base address, so a
  muxed address of an allowed destination is allowed). View: `spent(sub, token)`.
- `set_policy` on an owner-controlled sub: the owner alone may only **tighten** (every cap equal or lower, window equal or
  longer, destinations a subset). Loosening needs the owner **and** the admin, so a stolen owner key cannot lift its own
  limits. Admin-controlled subs: admin only. `policy_set{tightened}` event.
- `assign_house(token, to_sub, amount)`: admin moves unattributed funds from the house account to a sub-account; the
  sub's rules run like a late deposit (`credited` with `event_id = 0`, then `house_assigned`).
- Hardening: a zero-amount transfer to a W address (anyone can send one) is now **skipped** like dust instead of failing the
  whole batch, so spam can't stall the keeper queue.

**Guardian**
- A primary-authorized `set_primary` or `set_recovery_key` now **cancels a pending recovery**: the primary has proven it's
  alive, and rotating a possibly-compromised recovery key must also kill whatever that key started.

**SDK + keeper**
- `@doorbell/sdk` `events.ts`: decoders for every vault and guardian event, typed `credited`/`withdrawn`, `vaultEvents()`,
  and a JSON fixture format. `packages/sdk/test/fixtures/testnet-events.json` was captured from the live E2E #1 run (vault
  events, the W-address SAC transfers, guardian events), and `test/events.test.ts` checks the decoders against it,
  including that every keeper `credited` matches its SAC transfer one to one, and that each deposit is fully accounted
  for (`to_subs + paid_out + to_claims + locked + kept = amount`).
- `Keeper` engine (`packages/sdk/src/keeper.ts`) and the daemon `apps/keeper/main.ts` (`npm run keeper`, `--once`):
  batch 10, **stateless** (each tick reads the on-chain `cursor()` and scans from the cursor's ledger, never before the
  vault's deploy ledger or the RPC's oldest ledger), reads allow-listed tokens from `config()`, treats a Replay
  (simulation or on-chain) as "another keeper got there first" and re-reads the cursor.

## Live E2E #1 (`npm run e2e:1`): PASS — 2026-12-14 17:53 UTC
Vault `CCUA3F6LTJT7KEKRVCER3QHDWFZL5FSKKFOQZRGJAJ3R55H4EM7UZSJI` (deploy `0e35dc0a…`), 4 sub-accounts:
`save` (1), `ama` (2, **owner-controlled**, 20% → save + 10% → family G, policy 50 XLM/tx, 80 XLM/hour, 2 allowed
destinations), `kofi` (3, XLM-only rules: 25% time lock + sweep over 30 XLM to a cold G), `remit` (4, USDC-only rules:
50% → save + 10% → family). **Real Circle testnet USDC** was bought on the testnet DEX with a path payment
(`3caf8670…`), no faucet form needed.

Every balance is compared with an independent TypeScript model of the rule math after each step (5 subs × 2 tokens,
external payouts and claims).

| Check | Result | Tx |
|---|---|---|
| 14 real payments (12 XLM to subs 1–3 + unknown id 999, 2 USDC) credited by the keeper engine in batches of 10 | 2 credit txs | `2525dd1d6fdac3be1d040e3abff74d0b3f1e5c59f5b36727faf4c8d625dcf7dd` (10 deposits, 10.55 M instr, 7,248 B events), `2e463b4327dad55c0b89ff0e6dd1e3723bc73da69dd765aec765a4d51a920c6f` |
| Balances match the model | ✅ | |
| Restarted keeper (new instance, no local state) | finds 0, sends nothing | |
| Two keepers race on 3 new payments | one credits, the other **fails on-chain (Replay)**; credited once | win `5ead8d5ce81beed772ad2c8fa9478fc49854f7ebf75ccd7144e4f7cf151fd6ac`, lose `ca0594cc79970f568c65ed9c65ef63dca7173f26d737a83a39bfbd15c99b5ab8`, set_keepers `183ce121…` |
| Keeper daemon CLI as a separate process, after a **zero-amount** W transfer (`1ad729dc0bdf7f459005767e8e24bb42ad228b35763eb5702287956c95d5a70f`) and a 2 XLM payment; second run | 0-amount skipped (`dust_skipped`), 2 XLM credited in the same batch; second run credits 0 | `be0b5cafa3ea3f749e938216af3c2faf784a1a99f3466b78017e2534e003d168` |
| Owner withdraws 10 XLM within policy | ✅ | `097efe2feffc21be9b4388e630f6fe1450e4ef2c234671c6f99311a5c1c1ce8b` |
| 51 XLM > per_tx_max 50 | FAILED on-chain | `443570c01b5b16ca431f965e500b322e57ae918df7d50113f3a5e107ae1e6b06` |
| Destination not on allowed_dests | FAILED on-chain | `28349996cb2095b6f37a4f991e41f5a5c7a3adbad6cee628741747f2cec8e092` |
| 40 XLM ok, then 31 XLM (50 + 31 > 80/hour; 45.9 XLM free) | FAILED on-chain | ok `9ff9e9de…`, rejected `08f273bb9bb16e8689dcb010d423cfd4f8a0236dd459b924bc363153aa9c2726` |
| Owner tightens alone (hand-built owner-only tx, the positive control for the forced-failure path) | ✅ | `6db326a0772253dbc5a6156fccc24b24fe9352f2ba1932023cb67b7797d69896` |
| Owner loosens alone | FAILED on-chain | `e3001676a6d82a899d03791e8930663a9c1fe0b3f174fc6d9431f16441950aa8` |
| Owner + guardian (admin) loosen together | ✅ | `4e16ed9581e2d8afb91011eedaeaa21cb7f1695e0516d06a79867b78840e1147` |
| Admin reassigns the unknown-id payment (4 XLM) from house to kofi; kofi's lock + sweep run | ✅ | `03adfb8d274f8d8fb99a33bb57970e4a183ef92b097f15beb7e4f629cd926955` |
| USDC beneficiary without a trustline → claim (3.3 USDC); after changeTrust it claims exactly that | ✅ | changeTrust `9fb588a0…`, claim `d52a801bc24f79637567310e9feeb8b2f405f487a775723b0155aaa0b2847903` |
| Withdraw more than free while a tranche is locked | FAILED on-chain | `cdbca28dc0345d6f0d983611115db199947b5dc8a4402318da7a161f9c841809` |
| After `release_at`, withdraw free + matured tranche | ✅ | `0131422ba5fa7a698fa1999687828f984194181656c56149f4ed2f5989aa14f1` |
| Books, XLM and USDC: liabilities = internal + claims = tokens held | ✅ | |

All 14 payment hashes, register txs and per-step books are in the JSON.

## D5 guardian live checks (`npx tsx scripts/gates/d5-guardian-live.ts`): PASS
A fresh throwaway guardian (random primary and ML-DSA key, memory only; delay 30 s):
`CBYTWT6BA7GKYVNEDC6W77CQH5LUVBIVEZ2MHEBMYDAJXLN4KYF2I4AY`.

| Check | Result |
|---|---|
| ML-DSA signature with the wrong FIPS 204 context | FAILED on-chain |
| Valid ML-DSA signature on `set_primary` (not whitelisted) | FAILED on-chain |
| Valid ML-DSA `start_recovery` | SUCCESS, pending with `ready_at` |
| Valid ML-DSA signature on `cancel_recovery` (primary-only) | FAILED on-chain |
| `finish_recovery` before the delay | FAILED on-chain |
| `finish_recovery` after the delay (same hand-built tx path = positive control) | SUCCESS, primary rotated |
| Old primary after recovery | FAILED on-chain |
| New primary administers a vault whose admin is this guardian (`allow_token`) | SUCCESS |

Calls the recovery key may not make are refused by simulation, so they were built by hand: a recovery-signed auth entry
plus the footprint of an honest recovery call with the entry's nonce swapped in. The same path succeeding for an allowed
call shows the failures are the contract's decisions. Hashes are in day5-guardian.json.

## G1 / G2 re-run against the current guardian `CABUJIZR…LWYD`
- G1 PASS: delegated primary `d7b4d79ad0b84819a8a3a16cc3279f139fd5c8a0c5d0ec87623c4ed0b273b04d`; impostor delegate FAILED on-chain `f94270043f1405eb3a859cdf0b6b288e98b78928d1996c65bbece32317965178`.
- G2 PASS: forged ML-DSA FAILED on-chain `35a3f87be2616124fb66a6e4c0f8c94da41abd7398d2a552e6f9bb50b1325c42`; genuine
  `start_recovery` `6f9d63aad5235ce4981f15398caff4e7686c120dfb17b2b08de7bf5bc79d91ad`; primary cancel `671efd60bd19985b4727df05c3957a85a98b521eaf3d435bbb7b8e8569e8d16e`.

## Unit tests
- Vault 29 (withdraw/auth/muxed/locked/frozen/pause, per-tx/period/dests, tighten-alone vs loosen-needs-admin,
  house assign + auth, zero-amount skip; proptests: conservation, bps bounds, **tighten is a preorder and never admits a
  withdrawal the old policy refused**, **withdraw/house conservation**).
- Guardian 18, including **real ML-DSA-65 vectors** (`contracts/guardian/src/vectors`, generated by
  `scripts/gen-guardian-vectors.ts` from a discarded random seed): valid, forged (bit flip, other payload, other key),
  wrong context and no context, valid signature on every non-whitelisted fn / other contracts / empty / mixed contexts,
  cancel needs the guardian's own auth, a pending recovery keeps its delay, key changes cancel a pending recovery.
- TS 16 (incl. 7 against the captured testnet fixtures).

## Known limits / not verified
- A USDC issuer **clawback** that pushed the vault below its liabilities would make `credit` for that token fail
  (Insolvent) and, since the cursor is global, stall the keeper queue until topped up. Not handled yet.
- `G3` was not re-measured: the credit path changed only by skipping zero amounts. E2E #1 saw 10 deposits in
  10.55 M instructions and 7,248 B of events (lighter rules than G3's worst case).
- The race check produced a real on-chain Replay failure this run; the "Replay in simulation" branch is covered by code, not by evidence.
- The polling daemon (`npm run keeper`, 4 s interval) ran for 70 s against the E2E #1 vault: a new 3 XLM payment
  (`10b618e7504aabd0671017ef13688400a1a418fbd55b07cf6d63e621b3e1db62`) was credited by the loop
  (`7aa1e7027e3ef36817416a0295efeb4d4092fc31465bf50bcf5bf36aa559d26a`) and SIGINT stopped it cleanly. It has not run for hours.
- The day-3 live e2e (`npm run e2e`) was re-run on the final vault wasm: PASS.
