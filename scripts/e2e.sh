#!/usr/bin/env bash
# Build the app, start two mock OpenCode servers and the real backend on a
# throwaway home tree, run the Playwright suite against them, and stop
# everything on exit. Extra arguments pass to Playwright.
#
# Environment the suite receives:
#   BASE_URL        the backend URL (serves the frontend build)
#   E2E_MOCK_URLS   JSON array of the two mock OpenCode URLs, in user order
#   E2E_WORK_DIR    the throwaway directory (logs, temp homes)
set -euo pipefail
cd "$(dirname "$0")/.."

bash scripts/build.sh >/dev/null

WORK="$(mktemp -d /tmp/opencode-desk-e2e.XXXXXX)"
MOCK_PIDS=()
BACKEND_PID=""
cleanup() {
  for pid in "${MOCK_PIDS[@]:-}" "${BACKEND_PID:-}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

free_port() {
  node -e 'const s = require("node:net").createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });'
}
wait_for() { # wait_for <url> <seconds>
  local deadline=$(( $(date +%s) + $2 ))
  until curl -fsS "$1" >/dev/null 2>&1; do
    [ "$(date +%s)" -lt "$deadline" ] || { echo "timed out waiting for $1" >&2; return 1; }
    sleep 0.5
  done
}
start_mock() { # start_mock <password> → prints the mock URL
  local log="$WORK/mock-$1.log" pw="$2"
  DESK_MOCK_PASSWORD="$pw" node backend/dist/mock/standalone.js > "$log" 2>"$WORK/mock-$1.err" &
  MOCK_PIDS+=("$!")
  local deadline=$(( $(date +%s) + 20 ))
  until grep -q '"url"' "$log" 2>/dev/null; do
    [ "$(date +%s)" -lt "$deadline" ] || { echo "mock $1 did not start" >&2; cat "$WORK/mock-$1.err" >&2; return 1; }
    sleep 0.2
  done
  sed -n 's/.*"url":"\([^"]*\)".*/\1/p' "$log"
}

# Two users with separate workspaces and separate OpenCode servers, so the
# suite can check that one user never sees another's data.
mkdir -p "$WORK/home/user-01/workspace/default" "$WORK/home/user-02/workspace/default"
MOCK_1="$(start_mock 1 e2e-mock-pw-1)"
MOCK_2="$(start_mock 2 e2e-mock-pw-2)"
wait_for "$MOCK_1/api/info" 10 || true
PORT="$(free_port)"
cat > "$WORK/config.json" <<EOF
{
  "port": $PORT,
  "homeRoot": "$WORK/home",
  "previewRoot": "$WORK/previews",
  "users": [
    { "username": "demo", "id": "01", "passwordHash": "$(node backend/dist/cli/hash-password.js demo-pass)", "uid": 1001, "gid": 2001, "opencodeUrl": "$MOCK_1" },
    { "username": "other", "id": "02", "passwordHash": "$(node backend/dist/cli/hash-password.js other-pass)", "uid": 1002, "gid": 2002, "opencodeUrl": "$MOCK_2" }
  ]
}
EOF
DESK_CONFIG="$WORK/config.json" \
DESK_OPENCODE_PASSWORDS="{\"01\":\"e2e-mock-pw-1\",\"02\":\"e2e-mock-pw-2\"}" \
DESK_STATIC_DIR="$PWD/frontend/dist" \
DESK_HOST=127.0.0.1 \
DESK_LOG_LEVEL=warn \
  node backend/dist/main.js > "$WORK/backend.log" 2>&1 &
BACKEND_PID=$!
wait_for "http://127.0.0.1:$PORT/api/health" 30 || { tail -50 "$WORK/backend.log" >&2; exit 1; }

BASE_URL="http://127.0.0.1:$PORT" E2E_MOCK_URLS="[\"$MOCK_1\",\"$MOCK_2\"]" E2E_WORK_DIR="$WORK" \
  npx playwright test --config frontend/playwright.config.ts "$@"
