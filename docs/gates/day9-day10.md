# Days 9–10: hardening — quarantine, keeper soak, G3 re-measure, security pass

Every result below is a real Stellar testnet transaction. Raw JSON: [day9-keeper.json](../evidence/day9-keeper.json)
(`quarantine`, `soak`, `soakClawbackRace`), [day9-g3.json](../evidence/day9-g3.json), [day9-g4-defindex.json](../evidence/day9-g4-defindex.json).
Explorer: `https://stellar.expert/explorer/testnet/tx/<hash>`. Times are UTC.

Wasm (`artifacts/SHA256SUMS`): guardian `467739e5be18…3fa9de275`, vault `e6b8829a6b30…800b83c6`.
App deployment (`npm run setup`): guardian `CDDTKBFF7BUWZ7UEL6FZTJBRMPJKT7AQXYFYDV72NBSQ3JVOKTLXYGCN`,
vault `CDXMY65HXYOQSQQYRQ7LK4C2IZTTBITKF4NKOWFS6ZUUT6IFRZ67REJV` (deploy ledger 6250073), XLM + USDC allow-listed.

## G4: DeFindex adapter — cut
See [ADR 0001](../adr/0001-cut-defindex-adapter.md). The testnet XLM vault works (deposit `e00cffb5…`, withdraw `dfdb5738…`),
but it reported 0 invested (no yield), a 10 XLM round trip lost 1,357 stroops, shares break the vault's token-unit solvency
invariant, and the testnet USDC vault uses Blend USDC rather than Circle USDC. It could not be done solidly in ~1 day.
Savings go to a strict-policy savings sub-account instead.

## Quarantine drill (`npm run e2e:quarantine`)
Clawback-enabled asset DBQ (fresh issuer, AUTH_REVOCABLE | AUTH_CLAWBACK_ENABLED), keeper stopped while: P1 100 → issuer claws back 60 → P2 50 → P3 30.
All checks passed:
- P1 quarantined with reason 100 (attributed from the SAC `clawback` event): `1e6204ef…`; P2 and P3 credited in the same pass: `db782eb4…`; cursor past all three.
- Frozen beneficiary trustline → its 25% became a claim (20 DBQ), not a stall.
- Admin release of 41 refused on-chain with #6 Insolvent; release of 40 succeeded (`8991b0ca…`); afterwards liabilities 120 = vault balance (slack 0).

The first drill run (before clawback attribution) found the real bug: with aggregate solvency, the *innocent* later payments failed with #6
and were quarantined (`039cec39…`, `eea84355…`) while the clawed-back one was credited. Those two entries are still open on-chain
on the setup vault (DBQ `CACZZVPU…F24E`) and can be released/dropped from the dashboard.

## Keeper soak (`npm run soak -- --minutes 36`, daemon `npm run keeper`)
18:57:29 → 19:34:55 UTC on the setup vault. 72 real payments: 44 single XLM payments at random 15–60 s gaps, 2 bursts of 12 parallel
payments, 2 dust payments (0.05 XLM, below the 0.1 floor), 1 to an unknown sub id (9999 → house), 1 clawback-enabled payment
that the issuer clawed back ~5 s later. The keeper was killed and restarted mid-run (19:17:08 → 19:17:28) to check stateless restart.

| Metric | Result |
|---|---|
| Payments with the expected outcome | **71 / 72** (credited / dust_skipped / unattributed) |
| Keeper credit txs | 52, all SUCCESS, total fee 0.2876 XLM |
| Latency (payment ledger → credit ledger) | min 5 s, p50 5 s, p90 5 s, max 25 s |
| Bursts | 12 payments → one batch of 10 + one of 2 (`8df43e68…`, `aaec8f5b…`) |
| Restart | no payment missed or double-credited; TTL upkeep ran on start (`cd179d70…`, `6174ab55…`) |
| Final XLM | liabilities 1,357.3444642 XLM, slack 0.1 XLM (dust) |

**The one miss:** the clawback payment (`7e382a21…`) was credited by the keeper (`387a3275…`) in the same ~5 s window as the
issuer's clawback (`ca386212…`), so the keeper won the race and nothing could be quarantined. Result: the vault is short 80 DBS
(liabilities 80, slack −80), which the dashboard shows as a shortfall. This is the documented accepted risk (a clawback after
credit cannot be undone; the remedy is an admin top-up). The soak script now accepts either outcome and reports which one happened.

## G3 re-measure on the current build (`npm run gate:g3`)
Network: `txMaxContractEventsSizeBytes` 16,384, `txMaxInstructions` 400,000,000.

| Scenario | N | CPU instructions | Events (bytes) | Result | Fee (stroops) |
|---|---|---|---|---|---|
| 4 rules | 1 | 2,572,029 | 5 (1,176) | SUCCESS | 823,385* |
| 4 rules | 5 | 8,576,658 | 25 (5,880) | SUCCESS | 37,177 |
| 4 rules | **10** | 15,954,849 | 50 (11,760) | SUCCESS | 57,409 |
| max payouts (16 SAC transfers) | 1 | 5,214,503 | 17 (3,408) | SUCCESS | 495,026* |
| max payouts | 3 | 12,794,628 | 51 (10,224) | SUCCESS | 74,693 |
| max payouts | **4** | 16,560,737 | 68 (13,632) | SUCCESS | 84,876 |
| max payouts | 5 | 20,326,844 | 85 expected (≈17,040 > 16,384) | **FAILED** ResourceLimitExceeded | 53,437 |

\* first call includes the rent for new entries.

CPU stays far below the limit (16.6 M of 400 M); the event budget binds. 4 rules: 1,176 B per deposit, unchanged, so 13 per tx still fit (day-2 probe). Max payouts: **4** per tx.
Simulation passes for N = 5 but the tx fails on-chain, so the old keeper would have retried the same batch forever.
**Fix:** the keeper halves the batch on an on-chain `ResourceLimitExceeded` and keeps the smaller size. Live check
(`G3_KEEPER_N=10`, 10 max-payout deposits handed to the real Keeper at batch 10): 10 → FAILED (`7724e37d…`), 5 → FAILED (`b24cb211…`),
then 3 / 2 / 3 / 2 all SUCCESS (`a0de13af…`, `3ab68a4b…`, `9e7844c7…`, `19a11411…`); 10/10 credited, 0 quarantined.

## Security pass
See [security.md](../security.md): F1 queue stall (quarantine), F1b event-limit stall (batch halving), F2 no TTL upkeep (`extend_ttl`),
F3 the vault as its own external destination, W1 dashboard validation drift (golden vectors in CI).

## Fresh clone
`git clone` → `npm ci` → `npm run setup` (new guardian `CARXBUQ5…I6TD`, vault `CBLXTYQV…W34G`, 36 s) → `npm run web` (200 on every
module) → the dashboard's `readOrg` read the new vault from testnet → `npm run keeper -- --once` → typecheck + 81 TS tests pass.
Doc gaps fixed in the README: setup also deploys the vault, how to open it in the dashboard, Vite's port fallback, the npm 11
install-scripts warning, and a dead `fixtures:capture` script was removed.
