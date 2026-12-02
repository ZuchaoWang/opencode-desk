#!/usr/bin/env bash
# Fix formatting and safe lint findings with Biome. No arguments formats the repo.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "$#" -gt 0 ]; then
  exec npx biome check --write "$@"
fi
exec npx biome check --write .
