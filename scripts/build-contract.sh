#!/usr/bin/env bash
# Compile the shared contract when its build output is missing or older
# than the source. The backend and frontend import @desk/contract through
# shared/dist, so a fresh checkout needs this before typecheck or test.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -f shared/dist/index.js ] || [ shared/src/contract.ts -nt shared/dist/index.js ]; then
  npm run build --workspace @desk/contract
fi
