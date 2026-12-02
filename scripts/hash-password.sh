#!/usr/bin/env bash
# Print a password hash for config/config.json.
# Usage: scripts/hash-password.sh [password]
# Without an argument the password is read from the terminal without echo.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -f backend/dist/cli/hash-password.js ] || [ ! -f shared/dist/index.js ]; then
  npm run build --workspace @desk/contract >/dev/null
  npm run build --workspace @desk/backend >/dev/null
fi
if [ "$#" -gt 0 ]; then
  exec node backend/dist/cli/hash-password.js "$1"
fi
read -rs -p "Password: " password >/dev/tty
echo >/dev/tty
printf '%s\n' "$password" | node backend/dist/cli/hash-password.js
