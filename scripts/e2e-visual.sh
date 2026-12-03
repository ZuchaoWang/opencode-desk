#!/usr/bin/env bash
# Build the app, start two mock OpenCode servers and the real backend on a
# throwaway home tree, capture the canonical screenshots on both viewports into
# test-output/e2e-visual/, and stop everything on exit.
#
# Environment the capture receives:
#   BASE_URL        the backend URL (serves the frontend build)
#   E2E_MOCK_URLS   JSON array of the two mock OpenCode URLs, in user order
#   E2E_WORK_DIR    the throwaway directory (logs, temp homes)
#   OUT_DIR         where the screenshots and manifest.json go
set -euo pipefail
cd "$(dirname "$0")/.."

bash scripts/build.sh >/dev/null

WORK="$(mktemp -d /tmp/opencode-desk-e2e.XXXXXX)"
OUT="$PWD/test-output/e2e-visual"
# Every variable cleanup reads starts initialized, so an exit before the
# capture starts (a mock or the backend that never came up) still reaches
# every kill and the rm below.
MOCK_PIDS=()
BACKEND_PID=""
CAPTURE_PID=""
cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP
  local pids=("${MOCK_PIDS[@]:-}")
  [ -n "$BACKEND_PID" ] && pids+=("$BACKEND_PID")
  [ -n "$CAPTURE_PID" ] && pids+=("$CAPTURE_PID")
  for pid in "${pids[@]}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  done
  # The capture has its own process group (setsid): take down any child
  # processes (browser, tsx loader) with it.
  [ -n "$CAPTURE_PID" ] && kill -TERM -- -"$CAPTURE_PID" 2>/dev/null || true
  local deadline=$(( $(date +%s) + 5 )) alive pid
  while [ "$(date +%s)" -lt "$deadline" ]; do
    alive=0
    for pid in "${pids[@]}"; do
      kill -0 "$pid" 2>/dev/null && alive=1
    done
    [ "$alive" = 0 ] && break
    sleep 0.2
  done
  for pid in "${pids[@]}"; do
    kill -9 "$pid" 2>/dev/null || true
  done
  [ -n "$CAPTURE_PID" ] && kill -9 -- -"$CAPTURE_PID" 2>/dev/null || true
  wait 2>/dev/null || true
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT INT TERM HUP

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
start_mock() { # start_mock <name> <password>; the URL lands in the log file
  local log="$WORK/mock-$1.log" pw="$2"
  DESK_MOCK_PASSWORD="$pw" node backend/dist/mock/standalone.js > "$log" 2> "$WORK/mock-$1.err" &
  MOCK_PIDS+=("$!")
  local deadline=$(( $(date +%s) + 20 ))
  until grep -q '"url"' "$log" 2>/dev/null; do
    [ "$(date +%s)" -lt "$deadline" ] || { echo "mock $1 did not start" >&2; cat "$WORK/mock-$1.err" >&2; return 1; }
    sleep 0.2
  done
}
mock_url() { # mock_url <name> → the URL the mock printed at startup
  sed -n 's/.*"url":"\([^"]*\)".*/\1/p' "$WORK/mock-$1.log" | head -1
}

# The same two-user layout the textual suite uses, so the canonical dataset is
# identical between both runs. start_mock stays out of command substitutions
# so the pids land in this shell's MOCK_PIDS.
mkdir -p "$WORK/home/user-01/workspace/default" "$WORK/home/user-02/workspace/default"
start_mock 1 e2e-mock-pw-1
MOCK_1="$(mock_url 1)"
start_mock 2 e2e-mock-pw-2
MOCK_2="$(mock_url 2)"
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

# Same pattern as e2e.sh: the capture in the background so an interrupt
# reaches the traps, and the capture's status becomes the script's status.
# It gets its own session (setsid) and runs through node directly — npm's
# exec wrapper does not forward signals and can hold handles after the
# capture has finished, which would hang the wait below and leave the stack
# running.
BASE_URL="http://127.0.0.1:$PORT" E2E_MOCK_URLS="[\"$MOCK_1\",\"$MOCK_2\"]" E2E_WORK_DIR="$WORK" \
  OUT_DIR="$OUT" setsid node node_modules/tsx/dist/cli.mjs frontend/tests/e2e-visual/capture.ts > "$WORK/capture.log" 2>&1 &
CAPTURE_PID=$!
CAPTURE_STATUS=""
deadline=$(( $(date +%s) + 900 ))
while :; do
  if ! kill -0 "$CAPTURE_PID" 2>/dev/null; then
    CAPTURE_STATUS=0
    wait "$CAPTURE_PID" 2>/dev/null || CAPTURE_STATUS=$?
    break
  fi
  if grep -q "^captured [0-9]* screenshots" "$WORK/capture.log" 2>/dev/null; then
    # The capture is done; if the process still lingers holding handles,
    # take the group down and treat the capture as successful.
    sleep 3
    if kill -0 "$CAPTURE_PID" 2>/dev/null; then
      kill -TERM -- -"$CAPTURE_PID" 2>/dev/null || true
      sleep 2
      kill -9 -- -"$CAPTURE_PID" 2>/dev/null || true
    fi
    wait "$CAPTURE_PID" 2>/dev/null || true
    CAPTURE_STATUS=0
    break
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    kill -9 -- -"$CAPTURE_PID" 2>/dev/null || true
    wait "$CAPTURE_PID" 2>/dev/null || true
    CAPTURE_STATUS=1
    break
  fi
  sleep 0.5
done
tail -20 "$WORK/capture.log"
exit "$CAPTURE_STATUS"
