# AGENTS.md — working on Doorbell

Guidance for humans and coding agents. Keep it current.

## Layout
```
contracts/guardian   Rust, soroban-sdk =30.0.0 — admin smart account (CAP-71 primary + CAP-87 ML-DSA recovery)
contracts/vault      (D2) pooled sub-accounts, rule engine, credit cursor, solvency
packages/sdk         @doorbell/sdk (TypeScript, @stellar/stellar-sdk 17.4.0)
scripts/             setup/redeploy, gates, testnet platform check (run with tsx)
artifacts/           prebuilt wasm + SHA256SUMS (setup verifies the hash before uploading)
docs/gates, docs/evidence   gate write-ups + raw JSON with real tx hashes
```

## How to run
```bash
# toolchain
node --version            # >= 22.12
rustup toolchain install  # installs the pinned 1.91.1 + wasm32v1-none from rust-toolchain.toml
stellar --version         # 30.0.1 (only needed to rebuild contracts)

npm ci
npm run build:contracts   # stellar contract build -> artifacts/*.wasm + SHA256SUMS
npm run setup             # idempotent: Friendbot-funds keys in .doorbell/, uploads wasm, deploys guardian once
npm run redeploy          # new contract addresses (after a testnet reset or to start clean)
npm run gates             # setup + G1 + G2 + check:testnet; appends results to docs/evidence/day1-gates.json
npm run check:testnet     # Friendbot, Circle USDC + trustline, RPC getEvents, queryEvents absence
npm test                  # cargo test + tsc --strict + node:test unit tests
npm run lint:contracts    # cargo fmt --check + clippy -D warnings
```
Environment overrides: `DOORBELL_RPC_URL`, `DOORBELL_STATE_DIR` (default `.doorbell/`), `DOORBELL_RECOVERY_DELAY_SECS` (default 120).

## Rules
- **No demo, seed or mock data.** Chain data in tests is either live testnet (e2e) or captured from real
  transactions (fixtures named with the tx hash). Unit-test stand-ins (e.g. an approve-all account contract) are
  allowed only inside `#[cfg(test)]`.
- **No secrets in git.** `.doorbell/` holds throwaway testnet keys and is gitignored.
- Setup and redeploy must stay **idempotent** (deterministic salts, check-before-deploy).
- Pins: `soroban-sdk =30.0.0`, `@stellar/stellar-sdk 17.4.0`, Stellar CLI 30.0.1, Rust 1.91.1. Don't bump without a reason in the PR.
- After changing a contract: `npm run build:contracts` and commit the new `artifacts/`.
- Contracts: `cargo fmt`, `clippy -D warnings`, checked math, every outbound call isolated.
- TypeScript: `strict`, no `any` in public APIs. The SDK uses the v17 XDR API (`.type` discriminants, properties).

## Guardian auth cheat-sheet
- Primary: auth entry = `ADDRESS_WITH_DELEGATES`, top-level signature `GuardianSig::Primary` (`["Primary"]`),
  exactly one delegate = the stored primary, which signs the shared address-bound payload
  (`primaryAuthorizer` in `packages/sdk/src/guardian.ts`).
- Recovery: `ADDRESS_V2` entry, signature `["Recovery", bytes(3309)]`, ML-DSA-65 over the 32-byte payload with
  FIPS 204 context `doorbell-guardian:v1`. Only `start_recovery` / `finish_recovery` on the guardian itself.
- For negative tests, compute resources from the honest simulation and swap the auth afterwards
  (`Chain.prepare(op, authorize, tamper)`), so the failure happens on-chain.
