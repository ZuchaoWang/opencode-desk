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
RUNNER_PID=""
RUN_STATUS=""
cleanup() { # cleanup [exit-code]; the signal traps pass 130 (INT), 143 (TERM), 129 (HUP)
  # On the EXIT trap $? is the script's own exit status; after a signal the
  # caller names the code, so the exit status never depends on what command
  # the signal happened to interrupt.
  local status="${1:-$?}"
  set +e
  trap - EXIT INT TERM HUP
  local pids=("${MOCK_PIDS[@]:-}")
  [ -n "$BACKEND_PID" ] && pids+=("$BACKEND_PID")
  [ -n "$RUNNER_PID" ] && pids+=("$RUNNER_PID")
  for pid in "${pids[@]}"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null
  done
  # The runner has its own process group (setsid): take down playwright's
  # worker and browser children with it.
  [ -n "$RUNNER_PID" ] && kill -TERM -- -"$RUNNER_PID" 2>/dev/null
  # Escalate for anything still alive after a few seconds.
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
    kill -9 "$pid" 2>/dev/null
  done
  [ -n "$RUNNER_PID" ] && kill -9 -- -"$RUNNER_PID" 2>/dev/null
  wait 2>/dev/null
  # A failed run keeps its evidence: the full runner log, printed before the
  # work directory is removed. The deadline path sets RUN_STATUS=1 too.
  if [ "${RUN_STATUS:-}" = 1 ] && [ -f "$WORK/playwright.log" ]; then
    cat "$WORK/playwright.log" >&2
  fi
  rm -rf "$WORK"
  exit "$status"
}
trap 'cleanup 130' INT
trap 'cleanup 143' TERM
trap 'cleanup 129' HUP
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
start_mock() { # start_mock <name> <password>; the URL lands in the log file
  local log="$WORK/mock-$1.log" pw="$2"
  DESK_MOCK_PASSWORD="$pw" node backend/dist/mock/standalone.js > "$log" 2>"$WORK/mock-$1.err" &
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

# Two users with separate workspaces and separate OpenCode servers, so the
# suite can check that one user never sees another's data. start_mock runs in
# this shell (not a command substitution) so its pid lands in MOCK_PIDS here.
# The per-file upload limit is small so the atomicity spec trips it with
# kilobytes instead of the 100 MiB default.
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
  "maxUploadBytes": 16384,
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

# The runner in the background so an interrupt (SIGTERM, timeout) reaches this
# script's traps, which then tear the stack down. It gets its own session
# (setsid) so the teardown can take the whole group down, and it is started
# with node directly: through npm exec the wrapper process can hold the
# pipeline open after the tests have finished, which would hang the wait
# below forever and leave the whole stack running.
BASE_URL="http://127.0.0.1:$PORT" E2E_MOCK_URLS="[\"$MOCK_1\",\"$MOCK_2\"]" E2E_WORK_DIR="$WORK" \
  setsid node node_modules/@playwright/test/cli.js test --config frontend/playwright.config.ts "$@" > "$WORK/playwright.log" 2>&1 &
RUNNER_PID=$!
deadline=$(( $(date +%s) + 1800 ))
while [ -z "$RUN_STATUS" ]; do
  if ! kill -0 "$RUNNER_PID" 2>/dev/null; then
    RUN_STATUS=0
    wait "$RUNNER_PID" 2>/dev/null || RUN_STATUS=$?
  elif grep -Eq '^[[:space:]]*[0-9]+ (passed|failed|skipped|did not run)|^Interrupted' "$WORK/playwright.log" 2>/dev/null; then
    # The summary is written, so the tests are done. Give the process a
    # moment to exit on its own, then take the group down and read the
    # result from the summary instead of a killed process.
    sleep 3
    if kill -0 "$RUNNER_PID" 2>/dev/null; then
      kill -TERM -- -"$RUNNER_PID" 2>/dev/null || true
      sleep 1
      kill -9 -- -"$RUNNER_PID" 2>/dev/null || true
    fi
    wait "$RUNNER_PID" 2>/dev/null || true
    if grep -Eq '[0-9]+ (failed|interrupted|did not run)|^Interrupted' "$WORK/playwright.log"; then
      RUN_STATUS=1
    else
      RUN_STATUS=0
    fi
  elif [ "$(date +%s)" -ge "$deadline" ]; then
    kill -9 -- -"$RUNNER_PID" 2>/dev/null || true
    wait "$RUNNER_PID" 2>/dev/null || true
    RUN_STATUS=1
  fi
  [ -n "$RUN_STATUS" ] || sleep 0.5
done
# On success the last 40 lines are the summary. On a failure cleanup prints
# the full runner log before it removes the work directory, so the evidence
# of every failed spec survives.
if [ "$RUN_STATUS" = 0 ]; then tail -40 "$WORK/playwright.log"; fi
exit "$RUN_STATUS"
