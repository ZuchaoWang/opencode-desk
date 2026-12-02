#!/usr/bin/env bash
# Build the image and run the packaged-deployment checks from
# docs/implementation/architecture.md §7.2 on this host. Requires Docker and
# sudo for it. Usage: scripts/test-deploy.sh [--no-build]
#
# Sets up a throwaway config/ and data/ tree, starts the container the way
# compose.yaml does, and checks account provisioning, permissions, control
# passwords, the backend API, persistence across a recreate, and the uid
# conflict guard. Stops at the first failure and prints what passed.
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE="${DESK_IMAGE:-opencode-desk:test}"
NAME="opencode-desk-deploy-test"
WORK="$(mktemp -d /tmp/opencode-desk-deploy.XXXXXX)"
PASSED=0
CONTAINER_STARTED=0

log() { printf '%s\n' "$*"; }
pass() { PASSED=$((PASSED + 1)); log "ok   - $*"; }
fail() { log "FAIL - $*" >&2; exit 1; }
check() { # check <description> <command...>
  local desc="$1"; shift
  if "$@" >/dev/null 2>&1; then pass "$desc"; else fail "$desc"; fi
}
check_fails() { # the command is expected to fail
  local desc="$1"; shift
  if "$@" >/dev/null 2>&1; then fail "$desc (command unexpectedly succeeded)"; else pass "$desc"; fi
}
cleanup() {
  if [ "$CONTAINER_STARTED" = 1 ]; then sudo -n docker logs "$NAME" > "$WORK/container.log" 2>&1 || true; fi
  sudo -n docker rm -f "$NAME" >/dev/null 2>&1 || true
  sudo -n rm -rf "$WORK"
}
trap cleanup EXIT

if [ "${1:-}" != "--no-build" ]; then
  log "building the application"
  bash scripts/build.sh >/dev/null
  log "building $IMAGE (set BASE_IMAGE to use a registry mirror)"
  build_args=()
  if [ -n "${BASE_IMAGE:-}" ]; then build_args=(--build-arg "BASE_IMAGE=$BASE_IMAGE"); fi
  sudo -n docker build "${build_args[@]}" -f docker/Dockerfile -t "$IMAGE" . >/dev/null
fi

# --- a deployment tree: config.json with two users, homes owned by their uids ---
mkdir -p "$WORK/config" "$WORK/data/user-01" "$WORK/data/user-02"
HASH_01="$(node backend/dist/cli/hash-password.js 'test-pass-01')"
HASH_02="$(node backend/dist/cli/hash-password.js 'test-pass-02')"
cat > "$WORK/config/config.json" <<EOF
{
  "port": 8080,
  "users": [
    { "username": "alice", "id": "01", "passwordHash": "$HASH_01", "uid": 1001, "gid": 2001, "opencodeUrl": "http://127.0.0.1:4096" },
    { "username": "bob", "id": "02", "passwordHash": "$HASH_02", "uid": 1002, "gid": 2002, "opencodeUrl": "http://127.0.0.1:4097" }
  ]
}
EOF
# The host side of the deployment contract: root:1000 for the config, the
# account's uid for each home. The container entrypoint applies modes and ACLs.
sudo -n chown root:1000 "$WORK/config" "$WORK/config/config.json"
sudo -n chmod 0750 "$WORK/config"; sudo -n chmod 0640 "$WORK/config/config.json"
sudo -n chown 1001:1001 "$WORK/data/user-01"
sudo -n chown 1002:1002 "$WORK/data/user-02"

run_container() { # $1 = extra env assignments (may be empty)
  sudo -n docker run -d --name "$NAME" \
    -p 127.0.0.1::8080 \
    -v "$WORK/config:/etc/opencode-desk:ro" \
    -v "$WORK/data/user-01:/home/user-01" \
    -v "$WORK/data/user-02:/home/user-02" \
    "$IMAGE" >/dev/null
  CONTAINER_STARTED=1
}
exec_as() { # exec_as <user> <shell command>
  sudo -n docker exec "$NAME" runuser -u "$1" -- sh -c "$2" 2>/dev/null
}
api() { # api <method> <path> [curl args...]
  local method="$1" path="$2"; shift 2
  curl -s -X "$method" "http://127.0.0.1:$PORT$path" "$@"
}

# --- 1. first start ---------------------------------------------------------------
log "starting the container"
run_container
PORT="$(sudo -n docker port "$NAME" 8080/tcp | head -1 | sed 's/.*://')"
for _ in $(seq 1 60); do
  if api GET /api/health | grep -q '"ok"'; then break; fi
  if [ "$(sudo -n docker inspect -f '{{.State.Running}}' "$NAME")" != true ]; then
    sudo -n docker logs "$NAME" 2>&1 | tail -20
    fail "container exited during startup"
  fi
  sleep 1
done
api GET /api/health | grep -q '"ok"' || fail "backend did not answer /api/health"

# --- 2. accounts, groups, and permissions -----------------------------------------
check "desk is uid 1000 gid 1000" sudo -n docker exec "$NAME" sh -c 'test "$(id -u desk)" = 1000 && test "$(id -g desk)" = 1000'
check "user-01 has uid 1001" sudo -n docker exec "$NAME" sh -c 'test "$(id -u user-01)" = 1001'
check "user-02 has uid 1002" sudo -n docker exec "$NAME" sh -c 'test "$(id -u user-02)" = 1002'
check "workspace-01 has gid 2001" sudo -n docker exec "$NAME" sh -c 'test "$(getent group workspace-01 | cut -d: -f3)" = 2001'
check "user-01 and desk are in workspace-01" sudo -n docker exec "$NAME" sh -c 'id -nG user-01 | grep -qw workspace-01 && id -nG desk | grep -qw workspace-01'
check "user-02 and desk are in workspace-02" sudo -n docker exec "$NAME" sh -c 'id -nG user-02 | grep -qw workspace-02 && id -nG desk | grep -qw workspace-02'
check "accounts have no login shell" sudo -n docker exec "$NAME" sh -c 'test "$(getent passwd user-01 | cut -d: -f7)" = /usr/sbin/nologin'
check "home is 0711" sudo -n docker exec "$NAME" sh -c 'test "$(stat -c %a /home/user-01)" = 711'
check "private dirs are 0700 and owned by the user" sudo -n docker exec "$NAME" sh -c 'for d in .config .local .cache .local/share .local/state; do test "$(stat -c %a /home/user-01/$d)" = 700 || exit 1; test "$(stat -c %u /home/user-01/$d)" = 1001 || exit 1; done'
check "workspace is 2770 user-01:workspace-01" sudo -n docker exec "$NAME" sh -c 'test "$(stat -c %a:%U:%G /home/user-01/workspace)" = 2770:user-01:workspace-01'
check "workspace has default ACLs for desk and the group" sudo -n docker exec "$NAME" sh -c 'getfacl -p /home/user-01/workspace | grep -q "^default:user:desk:rwx" && getfacl -p /home/user-01/workspace | grep -q "^default:group:workspace-01:rwx"'
check "default project exists and is a Git repository" sudo -n docker exec "$NAME" sh -c 'test -d /home/user-01/workspace/default/.git'
check_fails "desk cannot list the private config dir" exec_as desk 'ls /home/user-01/.config'
check_fails "desk cannot read a private home file" exec_as desk 'cat /home/user-01/.local/state/x 2>/dev/null; test -r /home/user-01/.local'
check "desk can write in the workspace" exec_as desk 'echo x > /home/user-01/workspace/default/.desk-probe && rm /home/user-01/workspace/default/.desk-probe'
check "the user can modify a file desk created" exec_as desk 'echo x > /home/user-01/workspace/default/probe.txt' && \
  check "user-01 can delete desk's file" exec_as user-01 'rm /home/user-01/workspace/default/probe.txt'
check "the user can write and desk can then replace it" exec_as user-01 'echo a > /home/user-01/workspace/default/u.txt' && \
  check "desk can overwrite a user-created file" exec_as desk 'echo b > /home/user-01/workspace/default/u.txt && rm /home/user-01/workspace/default/u.txt'
check_fails "user-02 cannot list user-01's workspace" exec_as user-02 'ls /home/user-01/workspace'
check_fails "user-01 cannot list user-02's workspace" exec_as user-01 'ls /home/user-02/workspace'
check_fails "desk cannot enter user-02's private dirs" exec_as desk 'ls /home/user-02/.config'

# --- 3. OpenCode servers: ports and control passwords -----------------------------------
# The control passwords live only in the supervisor's memory and each server's
# environment; these checks read them as root inside the container and never
# print them.
server_pw() { # server_pw <port> → prints the password of the server on that port (inside the container only)
  sudo -n docker exec "$NAME" sh -c '
    for p in /proc/[0-9]*; do
      if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "opencode serve.*--port '"$1"'"; then
        tr "\0" "\n" < "$p/environ" | grep -m1 "^OPENCODE_PASSWORD=" | cut -d= -f2-
        exit 0
      fi
    done; exit 1'
}
check "user-01's server answers its own port with its password" sudo -n docker exec "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "opencode serve.*--port 4096"; then
      PW="$(tr "\0" "\n" < "$p/environ" | grep -m1 "^OPENCODE_PASSWORD=" | cut -d= -f2-)"
      curl -fsS -u "opencode:$PW" http://127.0.0.1:4096/api/info >/dev/null && exit 0
    fi
  done; exit 1'
check_fails "user-01's server rejects a wrong password" sudo -n docker exec "$NAME" sh -c '! curl -fsS -u opencode:wrong http://127.0.0.1:4096/api/info'
check_fails "user-01's server is not reachable with user-02's password" sudo -n docker exec "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "opencode serve.*--port 4097"; then
      PW="$(tr "\0" "\n" < "$p/environ" | grep -m1 "^OPENCODE_PASSWORD=" | cut -d= -f2-)"
      curl -fsS -u "opencode:$PW" http://127.0.0.1:4096/api/info >/dev/null && exit 1 || exit 0
    fi
  done; exit 1'
check "servers run under their own accounts" sudo -n docker exec "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "opencode serve.*--port 4096"; then test "$(stat -c %u "$p")" = 1001 || exit 1; fi
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "opencode serve.*--port 4097"; then test "$(stat -c %u "$p")" = 1002 || exit 1; fi
  done; exit 0'
check "the backend runs as desk" sudo -n docker exec "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "backend/dist/main.js"; then test "$(stat -c %u "$p")" = 1000 || exit 1; exit 0; fi
  done; exit 1'
LEAK=0
while IFS= read -r PW; do
  [ -n "$PW" ] || continue
  if sudo -n docker logs "$NAME" 2>&1 | grep -qF -- "$PW"; then LEAK=1; fi
done < <(server_pw 4096; server_pw 4097)
[ "$LEAK" = 0 ] && pass "no control password appears in the container log" || fail "a control password appears in the container log"

# --- 4. the backend API end to end ---------------------------------------------------------
log "waiting for OpenCode to load its model catalog"
TOKEN_01="$(api POST /api/auth/login -H 'content-type: application/json' -d '{"username":"alice","password":"test-pass-01"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[ -n "$TOKEN_01" ] || fail "alice could not sign in"
pass "alice signs in"
check_fails "a wrong password is refused" sh -c 'curl -fsS -X POST http://127.0.0.1:$PORT/api/auth/login -H "content-type: application/json" -d "{\"username\":\"alice\",\"password\":\"nope\"}"'
STATE=""
for _ in $(seq 1 90); do
  STATE="$(api GET /api/me -H "authorization: Bearer $TOKEN_01" | sed -n 's/.*"state":"\([a-z]*\)".*/\1/p')"
  [ "$STATE" = ready ] && break
  sleep 2
done
[ "$STATE" = ready ] || fail "OpenCode server never became ready (last state: ${STATE:-none})"
pass "user-01's OpenCode server becomes ready"
check "default project is listed first" sh -c "api GET /api/projects -H 'authorization: Bearer $TOKEN_01' | grep -q '\"name\":\"default\",\"permanent\":true'"
api POST /api/projects -H "authorization: Bearer $TOKEN_01" -H 'content-type: application/json' -d '{"name":"Deploy test"}' | grep -q '"name":"Deploy test"' || fail "project creation failed"
pass "alice creates a project"
printf 'hello\n' > "$WORK/upload.txt"
api POST "/api/projects/Deploy%20test/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$WORK/upload.txt | grep -q '"name":"upload.txt"' || fail "upload failed"
pass "alice uploads a file"
sleep 2
check "the upload was committed to the project's Git history" sudo -n docker exec "$NAME" sh -c 'git -C "/home/user-01/workspace/Deploy test" log --oneline | grep -q upload.txt || git -C "/home/user-01/workspace/Deploy test" show --stat HEAD | grep -q upload.txt'
TOKEN_02="$(api POST /api/auth/login -H 'content-type: application/json' -d '{"username":"bob","password":"test-pass-02"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
check_fails "bob cannot see alice's project" sh -c "! api GET /api/projects -H 'authorization: Bearer $TOKEN_02' | grep -q 'Deploy test'"
check_fails "bob cannot read alice's file with his own token" sh -c "! curl -fsS 'http://127.0.0.1:$PORT/api/projects/Deploy%20test/files/raw?path=upload.txt' -H 'authorization: Bearer $TOKEN_02'"

# --- 5. recreate with the same homes ---------------------------------------------------------
log "recreating the container with the same homes"
sudo -n docker rm -f "$NAME" >/dev/null
CONTAINER_STARTED=0
run_container
PORT="$(sudo -n docker port "$NAME" 8080/tcp | head -1 | sed 's/.*://')"
for _ in $(seq 1 60); do api GET /api/health | grep -q '"ok"' && break; sleep 1; done
check "the backend starts again on the existing homes" sh -c "api GET /api/health | grep -q '\"ok\"'"
check "ownership is preserved after the recreate" sudo -n docker exec "$NAME" sh -c 'test "$(stat -c %u:%g /home/user-01/workspace)" = 1001:2001 && test "$(stat -c %a /home/user-01)" = 711'
check "the Git history survived" sudo -n docker exec "$NAME" sh -c 'test -d "/home/user-01/workspace/Deploy test/.git" && git -C "/home/user-01/workspace/Deploy test" rev-parse HEAD >/dev/null 2>&1'
TOKEN_01="$(api POST /api/auth/login -H 'content-type: application/json' -d '{"username":"alice","password":"test-pass-01"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
check "alice's project is still there" sh -c "api GET /api/projects -H 'authorization: Bearer $TOKEN_01' | grep -q 'Deploy test'"
sudo -n docker rm -f "$NAME" >/dev/null
CONTAINER_STARTED=0

# --- 6. a conflicting uid stops startup -------------------------------------------------------
log "checking the uid conflict guard"
sudo -n sed -i 's/"uid": 1001/"uid": 1003/' "$WORK/config/config.json"
run_container
for _ in $(seq 1 30); do
  [ "$(sudo -n docker inspect -f '{{.State.Running}}' "$NAME")" = true ] || break
  sleep 1
done
check "the container exits on a uid conflict" sh -c '[ "$(sudo -n docker inspect -f "{{.State.Running}}" "$NAME")" = false ]'
check "the conflict is explained in the log" sh -c 'sudo -n docker logs "$NAME" 2>&1 | grep -q "exists with uid 1001"'
sudo -n docker rm -f "$NAME" >/dev/null
CONTAINER_STARTED=0

log "$PASSED deployment checks passed."
