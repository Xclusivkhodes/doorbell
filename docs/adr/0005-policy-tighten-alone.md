# ADR 0005: An owner may tighten a spending policy alone; loosening needs the admin too

- Status: accepted
- Date: Mon Dec 14, 2026 (D4)

## Context
Each sub-account has a `SpendPolicy` for `withdraw`: `per_tx_max`, `period_max` per `period_secs` window, and `allowed_dests`. The point of a
policy is to limit the damage a **stolen owner key** can do. If the owner could change it alone, a thief would just lift the limits first.
But requiring the admin for *every* change makes safety changes slow.

## Decision
`set_policy` on an owner-controlled sub-account:
- **Tightening** (`policy_tightens(old, new)`): every cap equal or lower, window equal or longer, destinations a subset. The **owner alone** can do it.
- **Anything else** needs the **owner and the admin** (guardian) in the same transaction.
- Admin-controlled sub-accounts: admin only.
- `withdraw` checks the policy before the balance. Windows start at the first withdrawal after the previous window expired, and failed attempts don't count.
- The dashboard runs the same `policy_tightens` check before signing and shows who must sign. Golden vectors keep the web check identical to the
  contract (300 policy pairs, checked in CI).

## Consequences
- `+` A stolen owner key can only make things stricter. A user can lock down their own account at once, without waiting for the business.
- `−` Raising a limit always involves the business's admin. That's intended for custodial use, but it's a support step.
- `−` The policy guards `withdraw` only. The sub's rules (set by the controller) still move money as configured.

Evidence ([day4-day5](../gates/day4-day5.md)): owner tightens alone SUCCESS [`6db326a0…`](https://stellar.expert/explorer/testnet/tx/6db326a0772253dbc5a6156fccc24b24fe9352f2ba1932023cb67b7797d69896),
owner loosens alone FAILED on-chain [`e3001676…`](https://stellar.expert/explorer/testnet/tx/e3001676a6d82a899d03791e8930663a9c1fe0b3f174fc6d9431f16441950aa8), owner + guardian loosen SUCCESS
[`4e16ed95…`](https://stellar.expert/explorer/testnet/tx/4e16ed9581e2d8afb91011eedaeaa21cb7f1695e0516d06a79867b78840e1147); over per-tx max FAILED [`443570c0…`](https://stellar.expert/explorer/testnet/tx/443570c01b5b16ca431f965e500b322e57ae918df7d50113f3a5e107ae1e6b06).
