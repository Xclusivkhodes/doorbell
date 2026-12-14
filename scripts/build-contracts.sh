#!/usr/bin/env bash
# Builds the contracts with the pinned toolchain (rust-toolchain.toml) and
# Stellar CLI 30.0.1, then refreshes artifacts/ + SHA256SUMS so judges can
# deploy without installing Rust.
set -euo pipefail
cd "$(dirname "$0")/.."
want="30.0.1"
have="$(stellar --version | head -n1 | awk '{print $2}')"
if [ "$have" != "$want" ]; then
  echo "warning: Stellar CLI $want expected, found $have" >&2
fi
stellar contract build
mkdir -p artifacts
for c in doorbell_guardian doorbell_vault; do
  cp "target/wasm32v1-none/release/$c.wasm" "artifacts/$c.wasm"
done
(cd artifacts && sha256sum *.wasm > SHA256SUMS)
cat artifacts/SHA256SUMS
