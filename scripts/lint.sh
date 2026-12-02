#!/usr/bin/env bash
# Lint with Biome. Pass file paths to lint only those; no arguments lints the repo.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$#" -gt 0 ]; then
  exec npx biome check "$@"
fi
exec npx biome check .
