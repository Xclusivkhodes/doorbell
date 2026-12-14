# Days 2–3: vault core, G3 credit budget, keeper/atomic paths (Mon Dec 14, 2026)

> **Note (D11 judge dry run; history fixed on day 12):** before day 12, `npm run e2e` rewrote `docs/evidence/day3-e2e.json` on every run; since day 12 each run also gets its own timestamped file under [`runs/`](../evidence/runs/index.json). The vault-e2e tx links on this page are from the original day-3 run and are still real testnet transactions on stellar.expert. The JSON holds the latest re-run (vault `CDCXCZYE…53JB`). The G3 table here matches `day2-g3.json`.

Raw evidence (every tx hash, resources, fees): [`docs/evidence/day2-g3.json`](../evidence/day2-g3.json),
[`docs/evidence/day3-e2e.json`](../evidence/day3-e2e.json). Re-run with `npm run gate:g3` and `npm run e2e`
(each run deploys its own fresh vault on testnet, so the app's vault stays empty).

## G3: keeper `credit()` budget
Setup: a fresh vault ([`CAYN4MDW…Q5II`](https://stellar.expert/explorer/testnet/contract/CAYN4MDWT76U7RSW5XIZ5L7E5XJA7SEB5CALTOMQBXCVQSJBB7E5Q5II), deploy [`eb83ba1c…`](https://stellar.expert/explorer/testnet/tx/eb83ba1c6c2e30a798db4b83bfa7963f2776136ae3aa6d4ffc5ee608ee95d95e)), admin = guardian.
Sub-account 2 has **4 rules**: 20% split to a savings sub, beneficiaries (10% + 5% to two G accounts), a 30% time lock (30 days), and a sweep over 5 XLM to a cold G account.
Every deposit is 25 XLM, so the sweep fires on every deposit. That makes it the worst case: 3 external SAC transfers and 1 internal move per deposit.
Each deposit is a real plain SAC `transfer` to `WAYN4MDW…LYVM`. The keeper then reads the events with `getEvents` and submits one `credit` batch.

| N | credit tx | CPU instr | footprint ro/rw | read / write bytes | events (bytes) | fee charged (stroops) |
|---|---|---|---|---|---|---|
| 1 | [`9b15c6e1…`](https://stellar.expert/explorer/testnet/tx/9b15c6e1cc698e44a8a91f5a211e84246f4a31fcb68e05bb399d089c25b43f76) | 2,502,475 | 3 / 8 | 432 / 1,772 | 5 (1,176) | 794,057 * |
| 5 | [`6065f98f…`](https://stellar.expert/explorer/testnet/tx/6065f98f012aaca69d725d876f616b9321dd010c6963e110643d932537454d1c) | 8,345,559 | 3 / 8 | 432 / 1,772 | 25 (5,880) | 37,108 |
| 10 | [`7616eefd…`](https://stellar.expert/explorer/testnet/tx/7616eefd877856dd451e53c058b80ea99627d01f3459305966ee287ce5871564) | 15,522,197 | 3 / 8 | 432 / 1,772 | 50 (11,760) | 57,279 |
| 13 (probe) | [`bf15f46f…`](https://stellar.expert/explorer/testnet/tx/bf15f46f2a09e3c256fa3ad3ac9f5207c2b90f0e0c7196107e2b7c0ae9f0bc68) | 19,725,506 | 3 / 8 | 432 / 1,772 | 65 (15,288) | 842,465 * |
| 14 (probe) | [`06da08f3…`](https://stellar.expert/explorer/testnet/tx/06da08f3b306404657f8a9d60014e5d92f1360396c619a8683b57c113d5c0a62) | 21,262,608 | 3 / 8 | — | **FAILED** `ResourceLimitExceeded` | 33,199 |

\* The first credit into a fresh vault pays rent to create its persistent entries (balances, liabilities). Later credits only update them.

Live network limits, read from the testnet config entries: `txMaxInstructions` 400,000,000 · `txMaxContractEventsSizeBytes` **16,384** · `txMaxDiskReadEntries` 200 · `txMaxWriteLedgerEntries` 200 · `txMaxWriteBytes` 132,096 · `txMemoryLimit` 41,943,040.

**Findings**
- **The binding limit is contract-event bytes, not CPU.** At N=10 the batch uses only 3.9% of the instruction limit.
- The first build emitted one event per rule leg, which came to 2,020 B per deposit. N=10 failed on-chain with `ResourceLimitExceeded` ([`0e7b8b39…`](https://stellar.expert/explorer/testnet/tx/0e7b8b39fcedc64a64b3173e9a1245244b3eb94df7834f67575020f7c2b4e659)). Simulation did not catch this.
- I redesigned the events to one compact `credited` summary per deposit, plus a `moved` event only for internal moves. SAC `transfer` events already record external payouts. That brought it down to **1,176 B per deposit**: 3 × 188 B of SAC events plus ~612 B of our own events.
- So the worst case fits ⌊16,384 / 1,176⌋ = 13 deposits per batch. The probe confirmed this exactly: 13 passes (15,288 B) and 14 fails on-chain.
- **Decision:** the keeper batch size is **10**, which leaves 28% headroom in the worst case. The contract hard cap is 32, for event-light batches.
- The new `MAX_ROUTES = 16` validation (payout and move legs per deposit) guarantees a single deposit always fits in one tx. Without it, 8 beneficiary rules × 8 shares could make a deposit impossible to credit.
- CPU is about 1.4 M instructions per deposit on top of a ~1.1 M base.

## D3 live e2e (`npm run e2e`): **PASS**
Vault [`CCCSAMVO…IFJK`](https://stellar.expert/explorer/testnet/contract/CCCSAMVOXPC4WXU6TJS6NDRUJUSTBYFDEKWVIXNADHCQO4H4Z5YYIFJK). Sub "ama" has a 25% split to "ama-savings".

| Check | Evidence |
|---|---|
| Keeper path: 10 XLM paid to W, the keeper credits it, and 7.5 / 2.5 XLM land as expected | pay [`f53e3781…`](https://stellar.expert/explorer/testnet/tx/f53e3781e68abb8a6d08e6c6735751c4935548d6768d696e5e53f9b6686062a9) → credit [`9be8c2a9…`](https://stellar.expert/explorer/testnet/tx/9be8c2a9ad54e727311bd62277f7da7a5a18a4a5e56fe0753c8b2defee41d37d) |
| Atomic `deposit(from, XLM, W…, 4 XLM)`: rules run in the sender's tx and the cursor is untouched | [`dc3578bc…`](https://stellar.expert/explorer/testnet/tx/dc3578bc443f8690e693f9c472114749ff3fc422b3f28935743ab9d8556c64cf) |
| Unknown sub id 999 goes to the house account (id 0) | pay [`193df2c0…`](https://stellar.expert/explorer/testnet/tx/193df2c09340a5e16bfd739679ab2694b40a99123eba4851e7d3aade112221f5) → credit [`f603b735…`](https://stellar.expert/explorer/testnet/tx/f603b735d7ea30dc6ca720ebd5812c822b2e9d0eb9357c7d64bf592c683244f7) |
| Dust (0.05 XLM < 0.1 floor) is skipped, the cursor still advances, and the dust stays as slack | pay [`e9401e02…`](https://stellar.expert/explorer/testnet/tx/e9401e02a18e1de2b365838fd255e152ed5a5812f037e97f0d3052c213089b8e), same credit |
| A replayed event id is **rejected on-chain** | [`1ed57d07…`](https://stellar.expert/explorer/testnet/tx/1ed57d078212c0d270e84950abd1b25925b0b59b30b21eeb585c66083b7a26db) |
| The keeper claims 1,000 XLM for a real 1 XLM payment: **rejected on-chain** (solvency). The honest credit then succeeds | pay [`5c4cbae7…`](https://stellar.expert/explorer/testnet/tx/5c4cbae74d252f4ef4d292c22f260034fc1043fcd0e503a6212ac28f110365d0), over [`8834c1ee…`](https://stellar.expert/explorer/testnet/tx/8834c1eed19c7b49ca06be58285ec1f14767428ca04042933fc239bbcc1edab1), honest [`b08720d9…`](https://stellar.expert/explorer/testnet/tx/b08720d98ffd75dbbdf586611a0ec44b79b01ae96ef77a46a03432f50b2440e3) |
| A non-keeper calling `credit` is **rejected on-chain**. The real keeper then credits the payment | pay [`8957dff0…`](https://stellar.expert/explorer/testnet/tx/8957dff06c65cd39083fa1447166e2f436c9d614a04e9ddbafd33588fb790ba1), stranger [`653ccc96…`](https://stellar.expert/explorer/testnet/tx/653ccc96a64c4b4a1625a8ebad3c2e60d6205aba6bf59eefbba59c2b432171ad), keeper [`28b5c69d…`](https://stellar.expert/explorer/testnet/tx/28b5c69d0e5f0d817afb6da9d71be15c3e8ec70a3052a5ef8b4c1711ad3a5660) |
| Liabilities equal the sum of internal balances, and the slack is exactly the skipped dust | views after the run |

The rejected calls reuse the resources of an honest simulation, so they are applied and fail on the ledger rather than only in simulation.

## Setup / redeploy idempotency
- `npm run setup` now also deploys the vault (admin = guardian, keeper = keeper key, deterministic salt) and allow-lists XLM (0.1 XLM dust floor) and Circle USDC (0.01 USDC) through the guardian's delegated primary.
- A second run is a no-op ("already deployed / already allow-listed").
- `npm run redeploy` moved to generation 2: guardian [`CA4IGNFI…C5ZC`](https://stellar.expert/explorer/testnet/contract/CA4IGNFIW7PEMUFBTWUBGQGLGGX4B42HZFQAUHDDVBW2LS4CVX6IC5ZC) and vault [`CCINDNSX…GMXH`](https://stellar.expert/explorer/testnet/contract/CCINDNSX5VFW7SCWT544ILX4JYDTR66DC6RW7QD6MRXTQNO4C6HHGMXH). The `setup` that followed changed nothing.
- That vault is empty: no sub-accounts and no deposits.
