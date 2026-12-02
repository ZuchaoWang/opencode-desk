#!/usr/bin/env bash
# Lint, type-check, and test: the check to run before every commit.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/lint.sh
bash scripts/typecheck.sh
bash scripts/test.sh
