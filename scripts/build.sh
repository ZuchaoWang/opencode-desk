#!/usr/bin/env bash
# Compile the shared contract and the backend, then build the frontend.
# Output: shared/dist, backend/dist, frontend/dist.
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build --workspace @desk/contract
npm run build --workspace @desk/backend
bash scripts/build-native.sh
npm run build --workspace @desk/frontend
