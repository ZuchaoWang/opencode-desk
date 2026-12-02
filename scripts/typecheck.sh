#!/usr/bin/env bash
# Type-check every workspace without emitting. Usage: scripts/typecheck.sh
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/build-contract.sh
npm run typecheck --workspaces --if-present
