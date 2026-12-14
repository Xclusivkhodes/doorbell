# Security pass (day 9)

Scope: `contracts/vault` and `contracts/guardian` at the wasm in `artifacts/SHA256SUMS`
(vault `e6b8829a6b30…800b83c6`, guardian `467739e5be18…3fa9de275`), plus the keeper engine that drives `credit()`.
Checked: auth on every entrypoint, overflow, rounding dust, reentrancy through token callbacks, storage TTL, and
liveness of the keeper queue. **Testnet only, unaudited.** This is a self-review, not an audit.

## Findings and fixes
| # | Severity | Finding | Fix | Tests |
|---|---|---|---|---|
| F1 | High (liveness) | One uncreditable payment stalled the queue for good. `credit()` is all-or-nothing and the cursor only moves forward, so a batch that fails for a payment-specific reason (a SAC clawback that leaves the vault short and fails with #6 Insolvent, a token removed from the allow-list, a host trap) was retried forever, and every payment behind it waited. | New `quarantine(keeper, deposit, reason)`: a keeper records the payment on-chain and moves the cursor past it. The admin can `release_quarantined` (solvency-checked, the rules run like a late deposit) or `drop_quarantined`. The keeper splits a rejected batch, retries one payment at a time, confirms a lone failure after a short wait, and quarantines it only if the same error repeats. Paused, NotKeeper, Replay and BadBatch never quarantine. The keeper also reads SAC `clawback` events and attributes them to the uncredited payments that came before them, newest first, so the clawed-back payment is the one quarantined (reason 100), not an innocent one behind it. The dashboard shows quarantined payments with Release and Drop buttons. | `test_hardening.rs` (clawback quarantine + release, guards, admin-only release/drop, unknown sub → house); `packages/sdk/test/keeper.test.ts` (isolation, host trap, paused/RPC never quarantine, replay, transient failure, clawback attribution); live drill `npm run e2e:quarantine` |
| F1b | High (liveness) | Simulation does not enforce the per-transaction **event-size** limit. A batch of 10 deposits into a sub-account with the maximum payouts (16 SAC transfers each) passes simulation and then fails on-chain with `ResourceLimitExceeded`. The keeper read every on-chain failure as a race and retried the same batch forever. | The keeper halves the batch on an on-chain resource-limit failure and keeps the smaller size for the rest of the run. | `keeper.test.ts` (event-limit halving); live G3 keeper run (10 max-payout deposits: 2 failed txs, then 4 successful batches, all 10 credited) |
| F2 | Medium | No TTL upkeep. Instance, `Bal`, `Spent` and the guardian instance were bumped only on writes. A quiet vault or guardian could be archived. Under P23+ archived persistent entries are auto-restored, but at a cost on the next call, and an archived instance makes every call fail until it is restored. | Permissionless `extend_ttl(sub_ids ≤ 32)` on the vault (instance, per-token liabilities and house balance, and each sub's record, balances and spend windows; missing keys are skipped) and `extend_ttl()` on the guardian. The keeper daemon runs both every 6 h (`DOORBELL_TTL_INTERVAL_MS`, `--ttl` for one pass). | `extend_ttl_keeps_idle_entries_alive`, `anyone_can_extend_the_guardian_ttl`; live upkeep txs in [day9-day10](gates/day9-day10.md) |
| F3 | Low | A rule could name the vault itself as an external destination (split, beneficiary share or sweep). The vault "pays" itself, the sub's balance drops while the vault's token balance does not, and the money turns into admin-claimable slack. | `validate` rejects it with #25 BadDest. The dashboard checks the same thing before signing. | `external_destination_cannot_be_the_vault_itself`; golden validation vectors |
| W1 | Medium (UI) | The dashboard's rule and policy checks had drifted from the contract: it accepted 0% splits, time locks past the 10-year cap, tokens that are not allow-listed, the vault as a destination, and over-100% totals summed per token. It got 81 of the 400 golden verdicts wrong, so users would only see the error after signing. | `apps/web/src/lib/validate.ts` mirrors `rules::validate` and `policy_tightens` check for check, in the same order. CI replays 400 rule and 300 policy vectors that the real contract code produces. | `apps/web/test/validate.test.ts`; CI job `golden` |

## Checked, no change needed
- **Auth on every entrypoint.** Vault: admin and keeper fixed by the constructor; admin (guardian) for `allow_token`, `set_keepers`, `pause`, `register_sub`, `freeze_sub`, `assign_house`, `claim_slack`,
  `release_quarantined`, `drop_quarantined`, and loosening a policy; keeper auth plus keeper-list membership for `credit` and `quarantine`;
  owner auth for `withdraw`, rules and tightening; sender auth for `deposit`; the claimant's auth for `claim`; views and `extend_ttl` are open on purpose.
  Guardian (self-auth through its own `__check_auth`): the delegated primary for `set_primary`, `set_recovery_key`, `set_recovery_delay` and every vault admin call, ML-DSA-65 recovery only for `start_recovery`/`finish_recovery`, `cancel_recovery` primary only,
  `extend_ttl` open. `quarantine` additionally needs `event_id > cursor` and an unpaused vault, so a keeper cannot quarantine anything already credited.
- **Overflow.** `overflow-checks = true` in the release profile and checked i128 maths on every sum. Huge amounts return an error instead of wrapping (`huge_amounts_error_instead_of_wrapping`).
- **Rounding dust.** Every percentage is floor division; the remainder stays in the sub-account, so a deposit is always fully accounted for
  (`to_subs + paid_out + to_claims + locked + kept = amount`). The existing proptests check this conservation, and the events test checks it on captured testnet events.
- **Reentrancy through token callbacks.** The Soroban host forbids re-entering a contract that is already on the call stack. A malicious token that calls back
  into the vault from `transfer` fails. On the payout path, `try_transfer` catches it and the payout becomes a claim, and a withdraw with it aborts as a whole. State is
  written before outbound calls. Test: `token_callbacks_cannot_reenter_the_vault`.
- **Frozen or revoked trustlines.** A payout to a frozen trustline becomes a claim (`frozen_payout_trustline_becomes_a_claim_not_a_stall`, and live in the drill).
  If the vault's own balance is frozen, every payout becomes a claim (`frozen_vault_balance_turns_payouts_into_claims`) and nothing is lost.

## Accepted risks
- **The keeper is trusted for attribution.** It decides which payment a clawback took and can quarantine any uncredited payment. It cannot move money:
  release is admin-only and solvency-checked. Run more than one keeper and watch the quarantine list on the dashboard.
- **A clawback after a payment was credited** leaves the vault short for that token (liabilities above balance; `slack` negative). The contract cannot undo
  rules that already ran. The dashboard shows a shortfall warning, and the fix is an admin top-up. The soak hit exactly this race (see [day9-day10](gates/day9-day10.md)).
- **Dust spam** costs the keeper fees (dust is skipped, never credited). The 0.1-unit floor makes it pointless for the sender, but not free for the keeper.
- **Guardian:** a compromised primary can cancel recoveries and rotate keys. That is the design (the primary proves liveness); the recovery key is the backstop.
- **Issuer `mint` straight to a W-address** emits `mint`, not `transfer`, so the keeper ignores it. The money sits in the vault as slack until the admin assigns it.
- **Only the guardian's authorization is post-quantum.** Transaction sources and keepers are Ed25519.
