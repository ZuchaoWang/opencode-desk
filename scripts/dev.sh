#!/usr/bin/env bash
# Development stack: the mock OpenCode server, the Desk backend with a
# generated configuration, and Vite with its /api proxy. Ctrl-C stops all
# three. Everything local lives under test-output/dev/ (git-ignored).
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
DEV_DIR="$ROOT/test-output/dev"

bash scripts/build-native.sh

# --- build what the dev servers run ----------------------------------------
if [ ! -f backend/dist/main.js ] ||
  [ -n "$(find backend/src shared/src -newer backend/dist/main.js -print -quit 2>/dev/null)" ]; then
  bash scripts/build-contract.sh
  npm run build --workspace @desk/backend >/dev/null
fi

mkdir -p "$DEV_DIR/home" "$DEV_DIR/previews"
rm -f "$DEV_DIR/mock.json" "$DEV_DIR/backend.log" "$DEV_DIR/vite.log"

PIDS=()
cleanup() {
  # The EXIT trap also runs after `exit 1`; keep the script's status so a
  # failing start does not look like success to `bash scripts/dev.sh && …`.
  local status=$?
  trap - INT TERM EXIT
  local pid
  for pid in "${PIDS[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${PIDS[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
  exit "$status"
}
trap cleanup INT TERM EXIT

# --- mock OpenCode ----------------------------------------------------------
DESK_MOCK_PASSWORD="mock" node backend/dist/mock/standalone.js >"$DEV_DIR/mock.json" 2>"$DEV_DIR/mock.log" &
MOCK_PID=$!
PIDS+=("$MOCK_PID")

for _ in $(seq 1 100); do
  [ -s "$DEV_DIR/mock.json" ] && break
  if ! kill -0 "$MOCK_PID" 2>/dev/null; then
    echo "the mock OpenCode server exited while starting:" >&2
    tail -n 20 "$DEV_DIR/mock.log" >&2
    exit 1
  fi
  sleep 0.1
done
MOCK_URL="$(node -e 'const fs=require("node:fs");const line=fs.readFileSync(process.argv[1],"utf8").trim().split("\n")[0];process.stdout.write(JSON.parse(line).url)' "$DEV_DIR/mock.json")"
if [ -z "$MOCK_URL" ]; then
  echo "the mock OpenCode server did not report a URL" >&2
  exit 1
fi

# --- backend configuration --------------------------------------------------
DEMO_HASH="$(node backend/dist/cli/hash-password.js demo-pass)"
# The mock above was started with DESK_MOCK_PASSWORD="mock": the backend must
# present that same control password, or every call to the mock answers 401.
CONTROL_PASSWORD="mock"
DESK_OPENCODE_PASSWORDS="$(node -e 'process.stdout.write(JSON.stringify({[process.argv[1]]:process.argv[2]}))' "01" "$CONTROL_PASSWORD")"
node - "$DEV_DIR/config.json" "$DEMO_HASH" "$DEV_DIR/home" "$DEV_DIR/previews" "$MOCK_URL" <<'NODE'
const fs = require("node:fs");
const [path, passwordHash, homeRoot, previewRoot, opencodeUrl] = process.argv.slice(2);
const config = {
  port: 8080,
  homeRoot,
  previewRoot,
  users: [{ username: "demo", id: "01", passwordHash, uid: 1001, gid: 1001, opencodeUrl }],
};
fs.writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
NODE

# --- backend ----------------------------------------------------------------
unset DESK_STATIC_DIR
DESK_CONFIG="$DEV_DIR/config.json" \
  DESK_OPENCODE_PASSWORDS="$DESK_OPENCODE_PASSWORDS" \
  DESK_HOST=127.0.0.1 \
  node backend/dist/main.js >"$DEV_DIR/backend.log" 2>&1 &
BACKEND_PID=$!
PIDS+=("$BACKEND_PID")

backend_up=0
for _ in $(seq 1 100); do
  if curl -fsS "http://127.0.0.1:8080/api/health" >/dev/null 2>&1; then
    backend_up=1
    break
  fi
  if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
    echo "the backend exited while starting:" >&2
    tail -n 20 "$DEV_DIR/backend.log" >&2
    exit 1
  fi
  sleep 0.1
done
if [ "$backend_up" -ne 1 ]; then
  echo "the backend did not answer on http://127.0.0.1:8080/api/health" >&2
  tail -n 20 "$DEV_DIR/backend.log" >&2
  exit 1
fi

# --- Vite -------------------------------------------------------------------
node "$ROOT/node_modules/vite/bin/vite.js" "$ROOT/frontend" \
  --config "$ROOT/frontend/vite.config.ts" \
  --port 5173 --strictPort >"$DEV_DIR/vite.log" 2>&1 &
VITE_PID=$!
PIDS+=("$VITE_PID")

vite_up=0
for _ in $(seq 1 100); do
  if curl -fsS "http://127.0.0.1:5173/api/health" >/dev/null 2>&1; then
    vite_up=1
    break
  fi
  if ! kill -0 "$VITE_PID" 2>/dev/null; then
    echo "Vite exited while starting:" >&2
    tail -n 20 "$DEV_DIR/vite.log" >&2
    exit 1
  fi
  sleep 0.1
done
if [ "$vite_up" -ne 1 ]; then
  echo "Vite did not answer on http://127.0.0.1:5173/api/health" >&2
  tail -n 20 "$DEV_DIR/vite.log" >&2
  exit 1
fi

echo "OpenCode Desk development stack"
echo "  app:   http://127.0.0.1:5173/"
echo "  api:   http://127.0.0.1:8080/api/health (proxied at /api)"
echo "  login: demo / demo-pass"
echo "  logs:  $DEV_DIR/{mock,backend,vite}.log"
echo "Press Ctrl-C to stop."

wait "$VITE_PID"
