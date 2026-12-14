# ADR 0003: Guardian admin with a CAP-71 delegated primary and ML-DSA-65 recovery behind a delay

- Status: accepted
- Date: Mon Dec 14, 2026 (D1, hardened D5)

## Context
The vault's admin can freeze sub-accounts, reassign house funds, release quarantined payments and loosen policies. Losing that key, or one day
having it broken, must be recoverable without a trusted third party. Protocol 30 adds an ML-DSA-65 (FIPS 204, post-quantum) signature check
as a host function: `env.crypto().ml_dsa_65_verify(pk, msg, sig, ctx)` (CAP-87). Protocol 27 adds delegated auth (CAP-71). OpenZeppelin smart
accounts are on soroban-sdk 28 and cap signer key data at 256 B, while an ML-DSA-65 public key is 1,952 B.

## Decision
A small custom account contract, `contracts/guardian`, is the vault's `admin`:
- **Primary signer:** a G-account delegated through CAP-71 (`get_delegated_signers` + `delegate_auth`), exactly one delegate, and it must equal the
  stored primary. It authorizes all normal admin work.
- **Recovery signer:** an ML-DSA-65 public key stored on-chain. Each signature is checked on-chain by the Protocol 30 host function over the
  32-byte auth payload, with the FIPS 204 context `doorbell-guardian:v1`. It may authorize **only** `start_recovery` and `finish_recovery` on the guardian itself.
- **Delay:** `finish_recovery` works only after `recovery_delay` (ledger time). During the delay **only the primary** can cancel. A primary-authorized `set_primary` or
  `set_recovery_key` also cancels any pending recovery.
- The seed is generated in the browser (or by `npm run setup`), and the user must download a backup before the guardian is deployed.

## Consequences
- `+` A lost primary is recoverable with the offline seed. A stolen seed can't act silently: the live primary sees the pending recovery and cancels it.
- `+` A post-quantum key controls recovery, verified on-chain. This uses Protocol 30 directly, not as an off-chain check.
- `−` Only the guardian's **authorization** is post-quantum. The fee-paying transaction source is still Ed25519.
- `−` A compromised primary can cancel recoveries and rotate keys. That's by design (the primary proves it's alive), and the delay length is a tradeoff.
- `−` A 3,309-byte signature makes recovery transactions large. That's fine for a rare operation.

Evidence: valid ML-DSA signature [`6f9d63aa…`](https://stellar.expert/explorer/testnet/tx/6f9d63aad5235ce4981f15398caff4e7686c120dfb17b2b08de7bf5bc79d91ad), forged signature fails on-chain
[`35a3f87b…`](https://stellar.expert/explorer/testnet/tx/35a3f87be2616124fb66a6e4c0f8c94da41abd7398d2a552e6f9bb50b1325c42) and the primary cancels [`671efd60…`](https://stellar.expert/explorer/testnet/tx/671efd60bd19985b4727df05c3957a85a98b521eaf3d435bbb7b8e8569e8d16e) ([day1-gates.json](../evidence/day1-gates.json), G2 re-run on guardian `CABUJIZR…LWYD`). The wrong context, non-whitelisted functions,
finishing early and the old primary after recovery all fail on-chain, and the new primary administers the vault ([day4-day5](../gates/day4-day5.md)).
