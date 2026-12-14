# Day 11: docs and judge dry run

## Setup-vault cleanup
- Quarantined payments: the first drill left two entries on DBQ `CACZZVPU…F24E`: P2 50 DBQ and P3 30 DBQ, both reason #6. The vault holds 20 DBQ more than it owes.
  - **P3 dropped** (`npm run ops:quarantine -- drop …`): [`be11e776…`](https://stellar.expert/explorer/testnet/tx/be11e77651ecefadd00721035962ca5bda1377776b67fbc7d0dfb9a14db7a05a) ([day11-cleanup.json](../evidence/day11-cleanup.json)).
  - **P2 kept for the demo.** Release of up to 20 DBQ succeeds; anything more is refused with #6 Insolvent.
- **80 DBS shortfall: not cleared.** The soak's DBS issuer and holder were in-memory throwaway keys, so no DBS exists anywhere the admin can reach, and
  liabilities can only go down when the money is paid out. It stays as a visible example of the "clawback after credit" accepted risk (slack −80 DBS on the
  dashboard). Fix for the future: the soak and drill scripts now keep their throwaway issuer keys in `.doorbell/throwaway-keys.json` (gitignored), so a later top-up is possible.

## Dry run: a judge with only the README
Fresh `git clone` of this branch on the box (Node 24, npm 11), following the "Verify in 5 minutes" path exactly:

| Step | Result | Time |
|---|---|---|
| `npm ci` | OK (npm 11 install-scripts warning, harmless, as the README says) | 9 s |
| `npm run setup` | new guardian + vault, XLM + USDC allow-listed | 37 s |
| `npm run gates` | G1, G2 (ML-DSA valid + forged on-chain), platform: PASS | 40 s |
| `npm run e2e` | PASS | 96 s |
| `npm run web` | `/` and `/pay/W…` 200; the dashboard's `readOrg` reads the judge's new vault (admin = guardian, 2 tokens) | — |

Every tx hash linked from the README and the ADRs (27) was checked against Horizon testnet. All exist, and the ones claimed to fail on-chain
(forged ML-DSA, impostor delegate, keeper race loser, over-cap withdraw, loosen alone, oversized batches) are failed transactions. All relative links resolve.

Findings, all fixed in this PR:
1. `npm run gates` and `npm run e2e` rewrite `day1-gates.json` / `day3-e2e.json`, so the day-1 and day-3 pages linked txs that were no longer in the JSON.
   Both pages now say so, and the README and ADRs cite only hashes that are in the evidence JSON.
2. The app deployment's deploy txs weren't in any evidence file. Added [deployment.json](../evidence/deployment.json) (public ids only).
3. The README didn't say where Protocol 30 is used. It now has a table with code pointers and proof txs.
4. A merged log line in the keeper (batch halving) printed a literal placeholder instead of the batch sizes. Fixed.
