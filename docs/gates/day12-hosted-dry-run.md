# Day 12: hosted dashboard, hosted keeper, CLI, and a judge dry run against the live site

Evidence: [day12-hosted.json](../evidence/day12-hosted.json) (first file in the new [run history](../evidence/runs/index.json)).
All times UTC. Every hash below is a real testnet transaction.

## Hosted dashboard (GitHub Pages)
- Live: https://xclusivkhodes.github.io/doorbell/ (built by [`pages.yml`](../../.github/workflows/pages.yml), base `/doorbell/`,
  `404.html` = `index.html` so deep links such as `/pay/W…` render). Pages run
  [49378630910](https://github.com/Xclusivkhodes/doorbell/actions/runs/49378630910); the dry-run fix below was deployed by run
  [49381982624](https://github.com/Xclusivkhodes/doorbell/actions/runs/49381982624). Both ran from this branch through a temporary push trigger
  and a temporary `github-pages` branch policy, both removed before the PR; after merge it deploys from `main` only.
- The hosted `/pay` page paid sub-account 4 of the live vault 2 XLM with a throwaway key made in the browser (atomic `deposit`):
  [`fb7c3f2b…`](https://stellar.expert/explorer/testnet/tx/fb7c3f2b92ff664773252fec0de50ffa42735c30e6dc39b3072c82a50bfe8ad6).

## Hosted keeper (GitHub Actions)
- Dedicated keeper `GABTSZXD…P45EH` added with `npm run ops:ci-keeper`
  ([`set_keepers` 99a0c0af…](https://stellar.expert/explorer/testnet/tx/99a0c0af7d319ff679e4bf152952eca0180f5a68452914b9739dd2c5c9684f52));
  its secret is only the repo secret `DOORBELL_KEEPER_SECRET` (set with `gh secret set` from a pipe, never printed or committed).
- `npm run doorbell -- pay <W of sub 4> 3` sent a plain SAC transfer
  [`cd40dbb3…`](https://stellar.expert/explorer/testnet/tx/cd40dbb33fab775659799b71d085d45df16ed7fdb5ad8deaf5a2aec41379b569).
  Workflow run [49380179073](https://github.com/Xclusivkhodes/doorbell/actions/runs/49380179073) credited it:
  [`d7d891ba…`](https://stellar.expert/explorer/testnet/tx/d7d891ba07ee14dc88c6e3c8bc305c8f57d4d5268248916ea4af6fb9a164ad43),
  cursor `0026846204184801280-0` → `0026847836272443392-0` (1/1 credited).
- Run [49380480237](https://github.com/Xclusivkhodes/doorbell/actions/runs/49380480237) did the TTL upkeep:
  [`a6b64883…`](https://stellar.expert/explorer/testnet/tx/a6b648833397f85e06455ba6bdfb35295a906f4fe330729ad2d61edc0f08ae93),
  [`15dec9cb…`](https://stellar.expert/explorer/testnet/tx/15dec9cb2158a6c9a3842781bb2daf8a097ac202848115c2ba76d68779cecbba).
- Branch runs used a temporary push trigger (removed). The `*/5` schedule and **Run workflow** only work once the workflow is on `main`.

## CLI
```
$ npm run doorbell -- verify cd40dbb33fab775659799b71d085d45df16ed7fdb5ad8deaf5a2aec41379b569
payment  3 XLM from GDSPQQQK…NKLP to WDXMY65H…SVP6
         = sub-account 4 of vault CDXMY65H…REJV, event 0026847836272443392-0000000000
keeper   credited in https://stellar.expert/explorer/testnet/tx/d7d891ba…
credited 3 XLM to sub-account 4 (keeper credit of event 0026847836272443392-0000000000)
         to other sub-accounts               0.6 XLM   20.00%
         paid out                          1.725 XLM   57.50%
         to claims                             0 XLM    0.00%
         locked                            0.675 XLM   22.50%
         kept (free)                           0 XLM    0.00%
         balanced: the parts add up to the deposit
```
(Addresses and the tx link shortened here. Sub-account 4: 20% to savings, 5% beneficiary, 30% of the rest locked, sweep over 300 XLM, so the free remainder is paid out.)
Before the keeper run, `verify` printed `pending  not credited yet (vault cursor …); a keeper will pick it up`.

## Judge dry run against the hosted site (README only, cold browser)
| Step | Result |
|---|---|
| README → dashboard link | 200, lands on Connect |
| "Open the live vault" without a key | **Finding:** it sent a cold browser back to Connect. **Fixed:** Connect now has **Just looking? Explore the live vault** (Friendbot-funded throwaway key, opens the vault). Re-run on the live site: overview of `CDXMY65H…REJV`, 4 sub-accounts, liabilities read live, keeper-cron note shown, no page errors |
| README → "pay this live address" | Renders the pay page for sub-account 4. HTTP status is 404 (GitHub Pages SPA fallback); browsers show the page normally |
| README links | 8 non-explorer links checked (all 200 except the `/pay` deep link above); all 26 tx hashes exist on Horizon; the 6 that failed are the ones the README says fail on-chain |
| README → CLI `verify` | Works on the hosted `/pay` tx and on the keeper-credited CLI payment |

## Evidence history
Gates, e2e and ops runs now each write `docs/evidence/runs/<file>.<key>.<UTC timestamp>.json` (opened with `wx`, never overwritten,
a `-2` suffix on a same-millisecond clash) and append to `runs/index.json`; `dayN-*.json` stays as the latest-per-key view.

## Still weak
- The setup vault still carries the 80 DBS shortfall from the soak clawback (the throwaway issuer key was lost; see day 11).
- GitHub cron can be delayed or skipped; the keeper workflow's schedule starts only after merge to `main`.
- Deep links return HTTP 404 with the right page (a Pages limitation of the SPA fallback).
- The market-fit table uses Stellar docs numbers and our own testnet fees; we found no public data on memo reconciliation error rates.
