#!/usr/bin/env bash
# Run the unit and integration tests (Vitest). Extra arguments pass through,
# for example: scripts/test.sh backend/tests/auth
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/build-contract.sh
bash scripts/build-native.sh
exec npx vitest run "$@"
