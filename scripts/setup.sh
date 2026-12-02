#!/usr/bin/env bash
# Install dependencies from the lockfile. Usage: scripts/setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
npm ci
