# ADR 0001: Cut the DeFindex adapter (gate G4)

- Status: accepted
- Date: Mon Dec 14, 2026 (D9 hardening pass)
- Gate: G4, "DeFindex testnet vault still alive and accepts deposits via contract call"

## What we checked on testnet

DeFindex publishes its testnet deployment in
[`paltalabs/defindex/public/testnet.contracts.json`](https://github.com/paltalabs/defindex/blob/main/public/testnet.contracts.json).

| Vault | Asset | `fetch_total_managed_funds` (read on Dec 14) |
|---|---|---|
| `xlm_paltalabs_vault` [`CCLV4H7W…GSF6`](https://stellar.expert/explorer/testnet/contract/CCLV4H7WTLJQ7ATLHBBQV2WW3OINF3FOY5XZ7VPHZO7NH3D2ZS4GFSF6) | native XLM SAC (the same one Doorbell uses) | idle 62,659.18 XLM, **invested 0** |
| `usdc_paltalabs_vault` [`CBMVK2JK…DWHN`](https://stellar.expert/explorer/testnet/contract/CBMVK2JK6NTOT2O4HNQAIQFJY232BHKGLIMXDVQVHIIZKDACXDFZDWHN) | Blend testnet USDC `CAQCFVLO…RCJU` (**not** the Circle USDC Doorbell allow-lists) | idle 4,644.90, **invested 0** |

A throwaway testnet account made a real round trip on the XLM vault:

- `deposit([10 XLM], [0], from, invest=true)` succeeded and minted 59,963 dfTokens:
  [`e00cffb5…`](https://stellar.expert/explorer/testnet/tx/e00cffb5250e8e2a7e429630ab63e54454cf34bed0d67a855c13f8424ae9fc76)
- `withdraw(59,963 shares)` succeeded and returned **9.9998643 XLM** (1,357 stroops less than deposited):
  [`dfdb5738…`](https://stellar.expert/explorer/testnet/tx/dfdb57385123fcbdd0b89726b49657f95d99dd040d10423527c6430802d05f8f)

So G4's literal condition passes: the vault is alive and takes deposits by contract call.

## Why we cut it anyway

1. **No yield to show.** Both vaults report `invested_amount = 0`. With `invest=true` a deposit stays idle until
   the vault manager runs a rebalance, which we don't control. A "save to DeFindex" demo would show a round trip
   that earns nothing on testnet.
2. **It breaks the solvency invariant.** Doorbell's core guarantee is `token balance ≥ liabilities`, tracked in token
   units. A DeFindex position is held in shares whose redemption value moves (and already rounds down: 1,357 stroops
   lost on a 10 XLM round trip). Supporting it means a second liability type (shares per sub-account), a
   share-to-token valuation in every solvency check, and a defined owner of rounding losses. Getting that solid,
   with tests, is more than a day.
3. **Auth and budget work.** The vault would have to pre-authorize the nested SAC transfer DeFindex makes from it
   (`authorize_as_current_contract`), and every deposit with a DeFindex leg adds a cross-contract call plus DeFindex's
   own events. Our binding limit is already contract-event bytes (16,384 B per tx, see G3), so batch 10 would have to
   be re-proven.
4. **USDC mismatch.** The only USDC DeFindex vault uses Blend's testnet USDC, which is not the Circle USDC we support.
5. **Plan.** DeFindex is item 1 on the cut list. The never-cut items (plain payment → keeper → rules, solvency and
   cursor, guardian recovery, one-command setup, README, tests) gain more from a day of hardening.

## What replaces it

"Auto-save" stays a `Dest::Sub` split into a savings sub-account with a strict `SpendPolicy` (per-tx and per-period
limits, optional freeze). That path is already live and covered by the rule-engine golden vectors.

## Revisit when

A DeFindex testnet vault reports `invested_amount > 0` for a Doorbell-supported asset and there's time to add
share-denominated liabilities with their own solvency tests.
