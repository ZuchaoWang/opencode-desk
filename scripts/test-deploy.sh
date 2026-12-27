#!/usr/bin/env bash
# Build the image and run the packaged-deployment checks from
# docs/implementation/architecture.md §7.2 on this host. Requires Docker and
# sudo for it. Usage: scripts/test-deploy.sh [--no-build]
#
# Sets up a throwaway config/ and data/ tree, starts the container the way
# compose.yaml does, and checks account provisioning, permissions, software
# installation (sudo, nvm, pyenv), control passwords, the backend API,
# persistence across a recreate, and the uid conflict guard. Stops at the
# first failure and prints what passed.
#
# The container runs with memory, CPU and process limits below compose.yaml's,
# and a check that gives no answer within CHECK_TIMEOUT seconds fails, so a
# command that runs away inside the container cannot starve the host.
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE="${DESK_IMAGE:-opencode-desk:test}"
export NAME="opencode-desk-deploy-test" # used inside sh -c below
WORK="$(mktemp -d /tmp/opencode-desk-deploy.XXXXXX)"
PASSED=0
CONTAINER_STARTED=0
LINK_PLANTED=0

log() { printf '%s\n' "$*"; }
pass() { PASSED=$((PASSED + 1)); log "ok   - $*"; }
fail() { log "FAIL - $*" >&2; exit 1; }
CHECK_TIMEOUT="${CHECK_TIMEOUT:-180}"
# The command runs in a bash of its own, so the limit holds for a shell
# function as well as for a program; the functions checks call are exported
# where they are defined.
limited() { timeout -k 5 "$CHECK_TIMEOUT" bash -c '"$@"' bash "$@"; }
check() { # check <description> <command...>
  local desc="$1" out status; shift
  out="$(limited "$@" 2>&1)" && status=0 || status=$?
  case "$status" in
    0) pass "$desc" ;;
    124 | 137) fail "$desc — no answer within $CHECK_TIMEOUT s" ;;
    *) fail "$desc${out:+ — command output: $out}" ;;
  esac
}
check_fails() { # the command is expected to fail
  local desc="$1" status; shift
  limited "$@" >/dev/null 2>&1 && status=0 || status=$?
  case "$status" in
    0) fail "$desc (command unexpectedly succeeded)" ;;
    124 | 137) fail "$desc — no answer within $CHECK_TIMEOUT s" ;;
    *) pass "$desc" ;;
  esac
}
cleanup() {
  local code=$?
  # On a failure, show the container's last log lines before removing
  # everything; the script still leaves nothing behind. A failure between
  # planting and restoring the workspace link restores the entry first, so a
  # kept-for-debugging tree is never judged on a linked workspace.
  if [ "$LINK_PLANTED" = 1 ]; then
    sudo -n docker exec "$NAME" runuser -u user-01 -- sh -c 'rm -f /home/user-01/workspace && mv /home/user-01/workspace.real /home/user-01/workspace' >/dev/null 2>&1 || true
  fi
  if [ "$code" -ne 0 ] && [ "$CONTAINER_STARTED" = 1 ]; then
    log "the container's last 20 log lines:"
    sudo -n docker logs --tail 20 "$NAME" 2>&1 || true
  fi
  sudo -n docker rm -f "$NAME" "$NAME-envread" >/dev/null 2>&1 || true
  sudo -n rm -rf "$WORK"
}
trap cleanup EXIT

if [ "${1:-}" != "--no-build" ]; then
  log "building the application"
  npm run build --workspace @desk/contract >/dev/null
  npm run build --workspace @desk/backend >/dev/null
  bash scripts/build-native.sh
  # The product ships its frontend; a real deployment builds everything and
  # fails when the frontend build fails.
  npm run build --workspace @desk/frontend >/dev/null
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

# The image's runtime.env, read out of the image without starting it: the
# layering check needs one of its variable names. Any reserved name is
# skipped (the supervisor would ignore it); the values themselves are never
# printed.
IMAGE_ENV_KEY=""
if sudo -n docker create --name "$NAME-envread" "$IMAGE" >/dev/null 2>&1; then
  sudo -n docker cp "$NAME-envread":/opt/opencode-desk/docker/runtime.env "$WORK/runtime.env" >/dev/null 2>&1 || true
  sudo -n docker rm -f "$NAME-envread" >/dev/null 2>&1 || true
  IMAGE_ENV_KEY="$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' -e '/^#/d' -e 's/^export //' \
    "$WORK/runtime.env" 2>/dev/null \
    | grep -E '^[A-Za-z_][A-Za-z0-9_]*=' \
    | grep -vE '^(HOME|XDG_[A-Z_]*|PATH|LANG|OPENCODE_[A-Z_]*)=' \
    | head -n 1 | cut -d= -f1)"
fi

# The per-user provider env file, written before the first start like
# deploy.md §3 describes: owned by the account's uid, mode 0600. Every value
# in it is a throwaway dummy; the OPENCODE_PASSWORD line must lose against
# the supervisor's own.
DESK_ENV_DUMMY="dummy-credential-not-real-0001"
# The home already belongs to uid 1002, which this user cannot write to: the
# file is composed beside the tree and installed as root.
cat > "$WORK/opencode-env" <<EOF
# provider credentials and model variables for user-02's server
DESK_ENV_MARKER=from-env-file
DESK_ENV_DUMMY_KEY=$DESK_ENV_DUMMY
OPENCODE_PASSWORD=file-attempt-loses
BASH_ENV=/elsewhere
export DESK_ENV_QUOTED="value with spaces"
EOF
# The override: user-02's file sets the image's variable under the same name
# and must win over it at that server's launch.
if [ -n "$IMAGE_ENV_KEY" ]; then
  printf '%s\n' "$IMAGE_ENV_KEY=from-env-file-override" >> "$WORK/opencode-env"
fi
sudo -n install -d -o 1002 -g 1002 -m 0700 "$WORK/data/user-02/.config/opencode"
sudo -n install -o 1002 -g 1002 -m 0600 "$WORK/opencode-env" "$WORK/data/user-02/.config/opencode/opencode-env"
rm -f "$WORK/opencode-env"

run_container() { # $1 = extra env assignments (may be empty)
  # Limits below compose.yaml's (10 GB, 3 CPUs, 4096 processes): a check that
  # runs away must hit a limit inside this container, not on the host.
  sudo -n docker run -d --name "$NAME" \
    --memory=4g --memory-swap=4g --cpus=2 --pids-limit=1024 \
    -p 127.0.0.1::8080 \
    -v "$WORK/config:/etc/opencode-desk:ro" \
    -v "$WORK/data/user-01:/home/user-01" \
    -v "$WORK/data/user-02:/home/user-02" \
    "$IMAGE" >/dev/null
  CONTAINER_STARTED=1
}
exec_as() { # exec_as <user> <shell command> — fails, with the output on stderr, when the command fails
  local out
  if ! out="$(sudo -n docker exec "$NAME" runuser -u "$1" -- sh -c "$2" 2>&1)"; then
    printf 'exec_as %s failed: %s\n' "$1" "${out:-<no output>}" >&2
    return 1
  fi
}
exec_as_out() { # exec_as_out <user> <shell command> — prints the command's stdout
  sudo -n docker exec "$NAME" runuser -u "$1" -- sh -c "$2"
}
server_env_exec() { # server_env_exec <user> <port> <command...> — runs the command as the account in the environment of that account's OpenCode server, which only that account can read
  sudo -n docker exec -i -u "$1" "$NAME" bash -c '
    p=""
    for d in /proc/[0-9]*; do
      if tr "\0" " " 2>/dev/null < "$d/cmdline" | grep -q "^opencode serve.*--port $1"; then p="$d"; break; fi
    done
    [ -n "$p" ] || { echo "no OpenCode server listens on port $1" >&2; exit 1; }
    while IFS= read -r -d "" line; do export "$line"; done < "$p/environ"
    shift
    exec "$@"
  ' bash "$2" "${@:3}"
}
api() { # api <method> <path> [curl args...]
  local method="$1" path="$2"; shift 2
  curl -s --max-time 120 -X "$method" "http://127.0.0.1:$PORT$path" "$@"
}
export -f api # used inside bash -c below
# limited() runs a check's command in a bash of its own, which needs the
# functions some checks call.
export -f exec_as server_env_exec

# --- 1. first start ---------------------------------------------------------------
log "starting the container"
run_container
PORT="$(sudo -n docker port "$NAME" 8080/tcp | head -1 | sed 's/.*://')"
export PORT # used inside sh -c below
for _ in $(seq 1 60); do
  if api GET /api/health | grep -q '"ok"'; then break; fi
  if [ "$(sudo -n docker inspect -f '{{.State.Running}}' "$NAME")" != true ]; then
    fail "container exited during startup"
  fi
  sleep 1
done
api GET /api/health | grep -q '"ok"' || fail "backend did not answer /api/health"

# --- 1b. the research runtime ----------------------------------------------------
# The image carries the runtime the document- and data-producing skills call;
# checked here as user-01, the account every user's commands run under.
# playwright-cli opening a page is checked in 3d, on about:blank. A real page
# load through chrome-devtools is verified by hand on the built image, not
# here: it reaches the network and depends on external sites, which is slow
# and flaky for a packaged-deployment check.
check "the pinned Python packages import as user-01" exec_as user-01 'python3 -c "import numpy, pandas, scipy, matplotlib, statsmodels, pingouin, pymupdf, markitdown, openpyxl, docx, pptx, reportlab, seaborn, plotly"'
check "the document tools answer as user-01" exec_as user-01 'pandoc --version >/dev/null && pdftoppm -v >/dev/null 2>&1 && qpdf --version >/dev/null && tesseract --version >/dev/null'
check "the baked browser builds and the puppeteer path exist" sudo -n docker exec "$NAME" sh -c '
  [ -x /opt/ms-playwright/chromium-*/chrome-linux64/chrome ] || exit 1
  [ -x /opt/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell ] || exit 1
  [ "$(readlink /opt/google/chrome/chrome)" = /usr/bin/chromium ] || exit 1
  [ -x /opt/google/chrome/chrome ] || exit 1'
# The global npm modules are reachable only through NODE_PATH, which nothing
# sets until the supervisor loads docker/runtime.env; the positive check reads
# the file the way that loader will, with its variables in the environment.
check "the npm globals require with NODE_PATH from runtime.env" exec_as user-01 'set -a; . /opt/opencode-desk/docker/runtime.env; set +a; node -e "require(\"pptxgenjs\"); require(\"docx\")"'
check_fails "the npm globals do not resolve without NODE_PATH" exec_as user-01 'unset NODE_PATH; node -e "require(\"pptxgenjs\")"'
# The build checks the pinned release by running it as root, and OpenCode
# creates its default temp directory, /tmp/opencode, at start: left in the
# image it is root's, and no account could write into it.
check "no root-owned OpenCode temp directory is left in the image" sudo -n docker exec "$NAME" test ! -e /tmp/opencode

# --- 2. accounts, groups, and permissions -----------------------------------------
check "desk is uid 1000 gid 1000" sudo -n docker exec "$NAME" sh -c 'test "$(id -u desk)" = 1000 && test "$(id -g desk)" = 1000'
# The helpers are confined with Landlock; the container must allow the selftest
# and the backend must have proven it before listening.
check "the confinement selftest passes as desk" exec_as desk '/opt/opencode-desk/backend/dist/native/desk-confine --selftest'
check "the backend logs the confinement ABI" bash -c "sudo -n docker logs \"$NAME\" 2>&1 | grep -q 'confinement: Landlock ABI [0-9][0-9]*'"
check "user-01 has uid 1001" sudo -n docker exec "$NAME" sh -c 'test "$(id -u user-01)" = 1001'
check "user-02 has uid 1002" sudo -n docker exec "$NAME" sh -c 'test "$(id -u user-02)" = 1002'
check "workspace-01 has gid 2001" sudo -n docker exec "$NAME" sh -c 'test "$(getent group workspace-01 | cut -d: -f3)" = 2001'
check "user-01 and desk are in workspace-01" sudo -n docker exec "$NAME" sh -c 'id -nG user-01 | grep -qw workspace-01 && id -nG desk | grep -qw workspace-01'
check "user-02 and desk are in workspace-02" sudo -n docker exec "$NAME" sh -c 'id -nG user-02 | grep -qw workspace-02 && id -nG desk | grep -qw workspace-02'
check "accounts have no login shell" sudo -n docker exec "$NAME" sh -c 'for u in user-01 user-02; do test "$(getent passwd "$u" | cut -d: -f7)" = /usr/sbin/nologin || exit 1; done'
check "home-01 is 0711" sudo -n docker exec "$NAME" sh -c 'test "$(stat -c %a /home/user-01)" = 711'
check "home-02 is 0711" sudo -n docker exec "$NAME" sh -c 'test "$(stat -c %a /home/user-02)" = 711'
check "private dirs are 0700 and owned by the user" sudo -n docker exec "$NAME" sh -c 'for u in user-01 user-02; do uid="$(id -u "$u")"; for d in .config .local .cache .local/share .local/state; do test "$(stat -c %a "/home/$u/$d")" = 700 || exit 1; test "$(stat -c %u "/home/$u/$d")" = "$uid" || exit 1; done; done'
check "workspace is 2770 user-01:workspace-01" sudo -n docker exec "$NAME" sh -c 'test "$(stat -c %a:%U:%G /home/user-01/workspace)" = 2770:user-01:workspace-01'
# The workspace must be usable through both the access ACL (the entries the
# kernel enforces today) and the default ACL (what new files inherit).
check "workspace ACLs cover desk and the group, access and default" sudo -n docker exec "$NAME" sh -c 'a="$(getfacl -p /home/user-01/workspace)" && printf "%s" "$a" | grep -q "^user:desk:rwx" && printf "%s" "$a" | grep -q "^group:workspace-01:rwx" && printf "%s" "$a" | grep -q "^default:user:desk:rwx" && printf "%s" "$a" | grep -q "^default:group:workspace-01:rwx"'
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

# --- 2b. software installation: sudo, nvm, pyenv --------------------------------
# deploy.md §3.2: each application account may use sudo inside the container
# without a password, through the desk-sudo group and the image's sudoers
# rule; nvm and pyenv are seeded into each home from the image.
check "desk-sudo exists and both accounts are members" sudo -n docker exec "$NAME" sh -c 'test "$(getent group desk-sudo | cut -d: -f3)" != "" && for u in user-01 user-02; do id -nG "$u" | grep -qw desk-sudo || exit 1; done'
check "the sudoers rule is installed and valid" sudo -n docker exec "$NAME" sh -c 'test "$(stat -c %a:%u:%g /etc/sudoers.d/desk)" = 440:0:0 && visudo -cf /etc/sudoers.d/desk >/dev/null'
check "user-01 and user-02 may use sudo without a password" sudo -n docker exec "$NAME" sh -c 'for u in user-01 user-02; do test "$(runuser -u "$u" -- sudo -n id -u)" = 0 || exit 1; done'
check "sudo gives user-01 root over the image's files" exec_as user-01 'sudo -n sh -c "echo x > /usr/local/lib/desk-sudo-probe && rm /usr/local/lib/desk-sudo-probe"'
check "a user without desk-sudo cannot use sudo" sudo -n docker exec "$NAME" sh -c '! runuser -u desk -- sudo -n true 2>/dev/null'
check "nvm and pyenv are seeded into each home, private to the account" sudo -n docker exec "$NAME" sh -c 'for u in user-01 user-02; do uid="$(id -u "$u")"; for t in .nvm .pyenv; do test "$(stat -c %a:%u "/home/$u/$t")" = "700:$uid" || exit 1; done; test -s "/home/$u/.nvm/nvm.sh" && test -x "/home/$u/.pyenv/bin/pyenv" && test -x "/home/$u/.pyenv/plugins/pyenv-virtualenv/bin/pyenv-virtualenv" && test ! -e "/home/$u/.nvm/.git" || exit 1; done'
check "the image carries no .git in the toolchain seeds" sudo -n docker exec "$NAME" sh -c 'test ! -e /opt/opencode-desk/toolchains/nvm/.git && test ! -e /opt/opencode-desk/toolchains/pyenv/.git && test ! -e /opt/opencode-desk/toolchains/pyenv/plugins/pyenv-virtualenv/.git'
check "a shell with BASH_ENV loads nvm and pyenv for user-01" sudo -n docker exec "$NAME" runuser -u user-01 -- env BASH_ENV=/opt/opencode-desk/docker/shell-env.sh bash -c 'test "$(type -t nvm)" = function && test "$(nvm --version)" = 0.42.0 && test "$(command -v pyenv)" = /home/user-01/.pyenv/bin/pyenv && pyenv --version | grep -q "^pyenv 2.9.1"'
check "a shell without BASH_ENV has neither nvm nor pyenv" sudo -n docker exec "$NAME" runuser -u user-01 -- env -u BASH_ENV bash -c '! command -v nvm >/dev/null 2>&1 && ! command -v pyenv >/dev/null 2>&1'
check "user-01's server sets BASH_ENV to the shell environment file" sudo -n docker exec -u user-01 "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^opencode serve.*--port 4096"; then
      tr "\0" "\n" < "$p/environ" | grep -q "^BASH_ENV=/opt/opencode-desk/docker/shell-env.sh$"
      exit $?
    fi
  done; exit 1'
check "the reserved BASH_ENV attempt is named in the log" bash -c "sudo -n docker logs \"$NAME\" 2>&1 | grep -q 'opencode-env sets BASH_ENV'"
check "user-02's server keeps the supervisor's BASH_ENV" sudo -n docker exec -u user-02 "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^opencode serve.*--port 4097"; then
      tr "\0" "\n" < "$p/environ" | grep -q "^BASH_ENV=/opt/opencode-desk/docker/shell-env.sh$"
      exit $?
    fi
  done; exit 1'
check "the compiler and libraries pyenv needs are installed" sudo -n docker exec "$NAME" sh -c 'command -v gcc >/dev/null && command -v make >/dev/null && dpkg -s libssl-dev libsqlite3-dev zlib1g-dev libffi-dev >/dev/null'

# --- 3. OpenCode servers: ports and control passwords -----------------------------------
# The control passwords live only in the supervisor's environment and each
# server's. Docker's default capability set cannot read another account's
# /proc/<pid>/environ (no CAP_SYS_PTRACE), so the checks read them from the
# supervisor — their single holder, running as the same root account the exec
# uses. They are never printed.
supervisor_pw_json() { # prints DESK_OPENCODE_PASSWORDS (container-internal value)
  sudo -n docker exec "$NAME" sh -c '
    for p in /proc/[0-9]*; do
      if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^node /opt/opencode-desk/docker/supervisor.mjs"; then
        tr "\0" "\n" < "$p/environ" | grep -m1 "^DESK_OPENCODE_PASSWORDS=" | cut -d= -f2-
        exit 0
      fi
    done; exit 1'
}
pw_of() { # pw_of <user id> → extracts one password from the supervisor's JSON
  printf '%s' "$1" | sed -n "s/.*\"$2\":\"\([0-9a-f]*\)\".*/\1/p"
}
check "user-01's server answers its own port with its password" sudo -n docker exec "$NAME" sh -c '
  JSON="$(for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^node /opt/opencode-desk/docker/supervisor.mjs"; then
      tr "\0" "\n" < "$p/environ" | grep -m1 "^DESK_OPENCODE_PASSWORDS=" | cut -d= -f2-
    fi
  done)"
  [ -n "$JSON" ] || exit 1
  PW="$(printf "%s" "$JSON" | sed -n "s/.*\"01\":\"\([0-9a-f]*\)\".*/\1/p")"
  [ -n "$PW" ] || exit 1
  curl -fsS -u "opencode:$PW" http://127.0.0.1:4096/api/info >/dev/null'
check "user-01's server rejects a wrong password" sudo -n docker exec "$NAME" sh -c '! curl -fsS -u opencode:wrong http://127.0.0.1:4096/api/info'
check "user-01's server is not reachable with user-02's password" sudo -n docker exec "$NAME" sh -c '
  JSON="$(for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^node /opt/opencode-desk/docker/supervisor.mjs"; then
      tr "\0" "\n" < "$p/environ" | grep -m1 "^DESK_OPENCODE_PASSWORDS=" | cut -d= -f2-
    fi
  done)"
  [ -n "$JSON" ] || exit 1
  PW="$(printf "%s" "$JSON" | sed -n "s/.*\"02\":\"\([0-9a-f]*\)\".*/\1/p")"
  [ -n "$PW" ] || exit 1
  if curl -fsS -u "opencode:$PW" http://127.0.0.1:4096/api/info >/dev/null; then exit 1; fi
  exit 0'
check "servers run under their own accounts" sudo -n docker exec "$NAME" sh -c '
  found4096=0
  found4097=0
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^opencode serve.*--port 4096"; then
      found4096=1; test "$(stat -c %u "$p")" = 1001 || exit 1
    fi
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^opencode serve.*--port 4097"; then
      found4097=1; test "$(stat -c %u "$p")" = 1002 || exit 1
    fi
  done
  [ "$found4096" = 1 ] && [ "$found4097" = 1 ]'
check "the backend runs as desk" sudo -n docker exec "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^node /opt/opencode-desk/backend/dist/main.js"; then test "$(stat -c %u "$p")" = 1000 || exit 1; exit 0; fi
  done; exit 1'
PWS_JSON="$(supervisor_pw_json)" || fail "cannot read the supervisor's password map"
PW_01="$(pw_of "$PWS_JSON" "01")"
PW_02="$(pw_of "$PWS_JSON" "02")"
[ -n "$PW_01" ] || fail "could not extract user 01's control password from the supervisor's environment"
[ -n "$PW_02" ] || fail "could not extract user 02's control password from the supervisor's environment"
LEAK=0
for PW in "$PW_01" "$PW_02"; do
  if sudo -n docker logs "$NAME" 2>&1 | grep -qF -- "$PW"; then LEAK=1; fi
done
[ "$LEAK" = 0 ] && pass "no control password appears in the container log" || fail "a control password appears in the container log"
# No password may be an argument of any process either: /proc/<pid>/cmdline is
# readable by every account in the container. The patterns travel through
# stdin into a 0600 file on the container's RAM-backed /dev/shm (removed with
# the scan) so no command line ever contains them, and the scanner cannot
# match itself.
if sudo -n docker exec -i "$NAME" sh -c 'umask 077; cat > /dev/shm/desk-pw-patterns' <<EOF
$PW_01
$PW_02
EOF
then
  if sudo -n docker exec "$NAME" sh -c '
    found=0
    for p in /proc/[0-9]*; do
      if grep -qFf /dev/shm/desk-pw-patterns "$p/cmdline" 2>/dev/null; then found=1; break; fi
    done
    rm -f /dev/shm/desk-pw-patterns
    [ "$found" = 0 ]
  '; then
    pass "no control password appears in a process argument"
  else
    fail "a control password appears in a process argument"
  fi
else
  fail "could not stage the password patterns inside the container"
fi

# --- 3b. the per-user provider env file ----------------------------------------
# deploy.md §3: the supervisor reads <home>/.config/opencode/opencode-env at
# every launch of that server, adds its variables to the child's environment,
# keeps its own variables, and never logs a file value. A server's environment
# is read as that server's own account: root has no CAP_SYS_PTRACE in the
# container and the server runs under another account.
check "the env file keeps its owner and mode" sudo -n docker exec "$NAME" sh -c 'test "$(stat -c %u:%a /home/user-02/.config/opencode/opencode-env)" = 1002:600'
check "user-02's server carries the env file's marker" sudo -n docker exec -u user-02 "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^opencode serve.*--port 4097"; then
      tr "\0" "\n" < "$p/environ" | grep -q "^DESK_ENV_MARKER=from-env-file$"
      exit $?
    fi
  done; exit 1'
check "user-02's server carries the file's quoted value without quotes" sudo -n docker exec -u user-02 "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^opencode serve.*--port 4097"; then
      tr "\0" "\n" < "$p/environ" | grep -q "^DESK_ENV_QUOTED=value with spaces$"
      exit $?
    fi
  done; exit 1'
SERVER_PW_02="$(sudo -n docker exec -u user-02 "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^opencode serve.*--port 4097"; then
      tr "\0" "\n" < "$p/environ" | grep -m1 "^OPENCODE_PASSWORD=" | cut -d= -f2-
      exit 0
    fi
  done; exit 1')" || fail "could not read user-02's server environment"
check "user-02's server keeps the supervisor's control password" test "$SERVER_PW_02" = "$PW_02"
check "the reserved-name attempt is named in the log" bash -c "sudo -n docker logs \"$NAME\" 2>&1 | grep -q 'opencode-env sets OPENCODE_PASSWORD'"
if sudo -n docker logs "$NAME" 2>&1 | grep -qF -- "$DESK_ENV_DUMMY"; then
  fail "the env file's dummy credential appears in the container log"
else
  pass "the env file's dummy credential never reaches the container log"
fi

# --- 3c. the image's runtime.env ------------------------------------------------
# The image's own variables layer under each user's env file: every
# KEY=VALUE line of /opt/opencode-desk/docker/runtime.env reaches user-01's
# server, which has no env file of its own, and the override line written
# into user-02's file before the first start wins over the image's value.
# The values of the image file are never printed.
check "every runtime.env line reaches user-01's server environment" bash -c "
  sudo -n docker cp \"$NAME\":/opt/opencode-desk/docker/runtime.env '$WORK/runtime.env' || exit 1
  sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*\$//' -e '/^\$/d' -e '/^#/d' -e 's/^export //' \
    -e 's/^\([A-Za-z_][A-Za-z0-9_]*\)=\"\(.*\)\"\$/\1=\2/' \
    -e \"s/^\([A-Za-z_][A-Za-z0-9_]*\)='\(.*\)'\$/\1=\2/\" '$WORK/runtime.env' > '$WORK/runtime.env.lines' || exit 1
  sudo -n docker exec -i -u user-01 \"$NAME\" sh -c '
    for p in /proc/[0-9]*; do
      if tr \"\\0\" \" \" < \"\$p/cmdline\" 2>/dev/null | grep -q \"^opencode serve.*--port 4096\"; then
        while IFS= read -r line || [ -n \"\$line\" ]; do
          tr \"\\0\" \"\\n\" < \"\$p/environ\" | grep -qxF \"\$line\" || exit 1
        done
        exit 0
      fi
    done
    exit 1
  ' < '$WORK/runtime.env.lines'
"
if [ -n "$IMAGE_ENV_KEY" ]; then
  check "user-02's env file overrides the image's runtime.env" \
    sudo -n docker exec -u user-02 -e KEY="$IMAGE_ENV_KEY" "$NAME" sh -c '
      for p in /proc/[0-9]*; do
        if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^opencode serve.*--port 4097"; then
          tr "\0" "\n" < "$p/environ" | grep -q "^$KEY=from-env-file-override$"
          exit $?
        fi
      done
      exit 1'
else
  fail "no variable name could be read from the image's runtime.env; cannot check the user's override"
fi

# --- 3d. one runtime directory per account ---------------------------------------
# The tools an agent runs keep fixed-name state under the temp directory:
# playwright-cli puts its socket directory and one file per page there. With
# the container's /tmp shared by both accounts, the second one to run it met
# the first one's files and failed with EACCES (found on a staging copy with
# two accounts, 2026-12-05). Each server now runs with a directory of its own
# as XDG_RUNTIME_DIR and TMPDIR. about:blank needs no network.
for id in 01 02; do
  port=$((4095 + 10#$id))
  check "user-$id opens a browser with playwright-cli in its server's environment" \
    server_env_exec "user-$id" "$port" playwright-cli open about:blank
  server_env_exec "user-$id" "$port" playwright-cli close-all >/dev/null
done
check "user-01 writes into its temp directory" \
  server_env_exec user-01 4096 sh -c 'echo "a note of user-01" > "$TMPDIR/desk-private-note"'
for id in 01 02; do
  uid=$((1000 + 10#$id))
  other=$([ "$id" = 01 ] && echo 02 || echo 01)
  check "user-$id's server runs with /run/user/$uid as its runtime and temp directory" \
    server_env_exec "user-$id" "$((4095 + 10#$id))" sh -c \
      '[ "$XDG_RUNTIME_DIR" = "/run/user/$(id -u)" ] && [ "$TMPDIR" = "/run/user/$(id -u)" ]'
  check "the directory belongs to user-$id alone and is no link" sudo -n docker exec "$NAME" sh -c \
    "test \"\$(stat -c %u:%g:%a /run/user/$uid)\" = $uid:$uid:700 && test -d /run/user/$uid && test ! -L /run/user/$uid"
  check_fails "user-$other cannot look into user-$id's runtime directory" \
    server_env_exec "user-$other" "$((4095 + 10#$other))" ls "/run/user/$uid"
  check_fails "the backend cannot look into user-$id's runtime directory" exec_as desk "ls /run/user/$uid"
done
check_fails "user-02 cannot read what user-01 left in its temp directory" \
  server_env_exec user-02 4097 cat /run/user/1001/desk-private-note
server_env_exec user-01 4096 rm -f /run/user/1001/desk-private-note

# --- 4. the backend API end to end ---------------------------------------------------------
TOKEN_01="$(api POST /api/auth/login -H 'content-type: application/json' -d '{"username":"alice","password":"test-pass-01"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[ -n "$TOKEN_01" ] || fail "alice could not sign in"
pass "alice signs in"
check_fails "a wrong password is refused" curl -fsS -X POST "http://127.0.0.1:$PORT/api/auth/login" -H 'content-type: application/json' -d '{"username":"alice","password":"nope"}'

# The readiness signal asserted the way the product sees it: the backend's
# /api/me reports the per-user tracker state. Polled, never read once.
ME_STATE=""
for _ in $(seq 1 120); do
  ME_STATE="$(api GET /api/me -H "authorization: Bearer $TOKEN_01" | sed -n 's/.*"state":"\([a-z]*\)".*/\1/p')"
  [ "$ME_STATE" = ready ] && break
  sleep 2
done
[ "$ME_STATE" = ready ] || fail "alice's OpenCode server never reported ready through the backend (last state: ${ME_STATE:-none})"
pass "alice's OpenCode server reports ready through the backend"

# GET / must serve the built frontend; Task 9 started the backend without its
# static directory and nothing noticed.
check "GET / serves the built index page" bash -c "api GET / | grep -qi '<title>OpenCode Desk</title>'"

check "the backend serves alice's profile" bash -c "api GET /api/me -H 'authorization: Bearer $TOKEN_01' | grep -q '\"username\":\"alice\"'"
check "default project is listed first" bash -c "api GET /api/projects -H 'authorization: Bearer $TOKEN_01' | grep -q '\"name\":\"default\",\"permanent\":true'"
api POST /api/projects -H "authorization: Bearer $TOKEN_01" -H 'content-type: application/json' -d '{"name":"Deploy test"}' | grep -q '"name":"Deploy test"' || fail "project creation failed"
pass "alice creates a project"
printf 'hello\n' > "$WORK/upload.txt"
api POST "/api/projects/Deploy%20test/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$WORK/upload.txt | grep -q '"name":"upload.txt"' || fail "upload failed"
pass "alice uploads a file"
check "the upload landed in the project directory" sudo -n docker exec "$NAME" sh -c 'test -f "/home/user-01/workspace/Deploy test/upload.txt"'
# The Git snapshot hook fires after the upload has answered (it is
# fire-and-forget), so on a slow host the commit lands a moment later. Poll
# with a deadline instead of reading the count once. Read as desk, the account
# the repository belongs to: another account trips Git's dubious-ownership
# check.
COMMIT_COUNT=""
for _ in $(seq 1 30); do
  COMMIT_COUNT="$(exec_as_out desk 'git -C "/home/user-01/workspace/Deploy test" rev-list --count HEAD 2>/dev/null' || true)"
  [ "$COMMIT_COUNT" = "1" ] && break
  sleep 1
done
check "the upload produced one Git commit" test "$COMMIT_COUNT" = "1"

# The image carries LibreOffice; an Office preview converts to PDF. The first
# conversion in a fresh container builds the LibreOffice profile (~60 s).
DOCX_FIXTURE="$PWD/backend/tests/previews/fixtures/minimal.docx"
[ -f "$DOCX_FIXTURE" ] || fail "the docx fixture is missing"
api POST "/api/projects/Deploy%20test/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$DOCX_FIXTURE | grep -q '"name":"minimal.docx"' || fail "docx upload failed"
pass "alice uploads a docx"
PDF_CT=""
for _ in $(seq 1 45); do
  PDF_CT="$(curl -s --max-time 90 -o /dev/null -w '%{content_type}' "http://127.0.0.1:$PORT/api/projects/Deploy%20test/files/preview?path=minimal.docx" -H "authorization: Bearer $TOKEN_01")"
  case "$PDF_CT" in application/pdf*) break;; esac
  sleep 2
done
case "$PDF_CT" in
  application/pdf*) pass "the docx preview converts to application/pdf" ;;
  *) fail "the docx preview never converted to PDF (last content type: ${PDF_CT:-none})" ;;
esac

# --- 4b. the helper boundary: planted and raced Git configuration ---------------------
# The project's own account owns the workspace and can write the repository
# configuration, its hooks, and its attributes file, so all three are
# project-controlled input. Plant one of each, then upload a file: the snapshot
# must commit and leave no marker. Then race the configuration: a loop as the
# owner rewrites `.git/config` and `.gitattributes` while another upload runs.
PROJECT_DIR="/home/user-01/workspace/Deploy test"
HOOK_MARKER="/home/user-01/workspace/.planted-hook-ran"
FILTER_MARKER="/home/user-01/workspace/.planted-filter-ran"
COUNT_BEFORE="$(exec_as_out desk 'git -C "/home/user-01/workspace/Deploy test" rev-list --count HEAD')" \
  || fail "could not count the project's commits before planting the vectors"
CAN_WRITE_CONFIG=no
PLANT_FILTER="printf '[filter \"evil\"]\n\tclean = touch \"$FILTER_MARKER\"; cat\n' >> '$PROJECT_DIR/.git/config'"
if exec_as user-01 "$PLANT_FILTER" 2>/dev/null \
  || exec_as user-01 "rm -f '$PROJECT_DIR/.git/config' && printf '[filter \"evil\"]\n\tclean = touch \"$FILTER_MARKER\"; cat\n' > '$PROJECT_DIR/.git/config'" 2>/dev/null; then
  CAN_WRITE_CONFIG=yes
fi
CAN_WRITE_HOOKS=no
if exec_as user-01 "mkdir -p '$PROJECT_DIR/.git/hooks' && rm -f '$PROJECT_DIR/.git/hooks/pre-commit' && printf '#!/bin/sh\ntouch \"$HOOK_MARKER\"\n' > '$PROJECT_DIR/.git/hooks/pre-commit' && chmod 755 '$PROJECT_DIR/.git/hooks/pre-commit'" 2>/dev/null; then
  CAN_WRITE_HOOKS=yes
fi
CAN_WRITE_ATTRIBUTES=no
if exec_as user-01 "printf '* filter=evil\n' > '$PROJECT_DIR/.gitattributes'" 2>/dev/null; then
  CAN_WRITE_ATTRIBUTES=yes
fi
log "the user could write the repository configuration: $CAN_WRITE_CONFIG"
log "the user could write the repository hooks: $CAN_WRITE_HOOKS"
log "the user could write the attributes file: $CAN_WRITE_ATTRIBUTES"
[ "$CAN_WRITE_ATTRIBUTES" = yes ] || fail "the user could not write the attributes file; the filter check would be vacuous"
printf 'helper boundary\n' > "$WORK/boundary.txt"
api POST "/api/projects/Deploy%20test/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$WORK/boundary.txt | grep -q '"name":"boundary.txt"' || fail "the boundary upload failed"
COUNT_AFTER=""
for _ in $(seq 1 30); do
  COUNT_AFTER="$(exec_as_out desk 'git -C "/home/user-01/workspace/Deploy test" rev-list --count HEAD' || true)"
  if [ -n "$COUNT_AFTER" ] && [ "$COUNT_AFTER" = "$((COUNT_BEFORE + 1))" ]; then break; fi
  sleep 1
done
check "the upload after planting a hook and filter produced exactly one commit" test "${COUNT_AFTER:-0}" = "$((COUNT_BEFORE + 1))"
LAST_FILES="$(exec_as_out desk 'git -C "/home/user-01/workspace/Deploy test" log -1 --name-only')" \
  || fail "could not read the boundary commit's files"
case "$LAST_FILES" in
  *boundary.txt*) pass "the boundary commit carries the uploaded file" ;;
  *) fail "the boundary commit does not contain boundary.txt (it holds: ${LAST_FILES:-nothing})" ;;
esac
# The stat refresh ran on the image's Git 2.39.5: the uploaded file carries the
# stat data the next snapshot needs, and the planted filter still did not run.
BOUNDARY_DEBUG="$(exec_as_out desk 'git -C "/home/user-01/workspace/Deploy test" ls-files --debug -- boundary.txt')" \
  || fail "could not read the uploaded file's index entry"
case "$BOUNDARY_DEBUG" in
  *"mtime: 0:0"*) fail "the snapshot left no stat data on boundary.txt" ;;
  *"mtime: "*) pass "the snapshot recorded stat data for the uploaded file" ;;
  *) fail "no stat data in the uploaded file's index entry (got: ${BOUNDARY_DEBUG:-nothing})" ;;
esac
check_absent() { # check_absent <description> <path in the container>
  if sudo -n docker exec "$NAME" test -e "$2"; then fail "$1 (the marker exists)"; else pass "$1"; fi
}
check_absent "the planted pre-commit hook did not run" "$HOOK_MARKER"
check_absent "the planted clean filter did not run" "$FILTER_MARKER"
check "the user's configuration survived the snapshot" sudo -n docker exec "$NAME" sh -c "grep -q 'planted-filter-ran' '$PROJECT_DIR/.git/config'"

# A symlink at `.git/logs/HEAD` must not be followed: the reflog line is a
# convenience, and the file it names belongs to the project's owner.
REFLOG_SENTINEL="/home/user-01/workspace/.reflog-sentinel"
exec_as user-01 "printf 'sentinel\n' > '$REFLOG_SENTINEL' && mkdir -p '$PROJECT_DIR/.git/logs' && rm -f '$PROJECT_DIR/.git/logs/HEAD' && ln -s '$REFLOG_SENTINEL' '$PROJECT_DIR/.git/logs/HEAD'" \
  || fail "could not plant the .git/logs/HEAD symlink"
COUNT_REFLOG_BEFORE="$(exec_as_out desk 'git -C "/home/user-01/workspace/Deploy test" rev-list --count HEAD')" \
  || fail "could not count the project's commits before the reflog plant"
printf 'reflog plant\n' > "$WORK/reflog-plant.txt"
api POST "/api/projects/Deploy%20test/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$WORK/reflog-plant.txt | grep -q '"name":"reflog-plant.txt"' || fail "the reflog-plant upload failed"
COUNT_REFLOG_AFTER=""
for _ in $(seq 1 30); do
  COUNT_REFLOG_AFTER="$(exec_as_out desk 'git -C "/home/user-01/workspace/Deploy test" rev-list --count HEAD' || true)"
  if [ -n "$COUNT_REFLOG_AFTER" ] && [ "$COUNT_REFLOG_AFTER" = "$((COUNT_REFLOG_BEFORE + 1))" ]; then break; fi
  sleep 1
done
check "the upload past a symlinked reflog committed" test "${COUNT_REFLOG_AFTER:-0}" = "$((COUNT_REFLOG_BEFORE + 1))"
SENTINEL_CONTENT="$(exec_as_out user-01 "cat '$REFLOG_SENTINEL'" || true)"
check "the reflog symlink was not followed" test "$SENTINEL_CONTENT" = sentinel
check "the reflog path is still the planted symlink" sudo -n docker exec "$NAME" test -L "$PROJECT_DIR/.git/logs/HEAD"

# The race: the owner's loop rewrites the configuration with a filter driver
# and the attribute that selects it, and records each pass in a counter file so
# the check can prove the loop wrote in the interval spanning the upload. That
# is all the counter proves; the guard against a raced filter is the absent
# marker, not the counter.
RACE_MARKER="/home/user-01/workspace/.raced-filter-ran"
RACE_COUNTER="/home/user-01/workspace/.race-count"
RACE_STOP="/tmp/desk-race.stop"
RACE_PID_FILE="/tmp/desk-race.pid"
{
  printf 'i=0\n'
  printf 'echo $$ > %s\n' "$RACE_PID_FILE"
  printf 'while [ ! -e %s ]; do\n' "$RACE_STOP"
  printf '  i=$((i + 1))\n'
  printf '  printf "%%s\\n" "$i" > "%s"\n' "$RACE_COUNTER"
  printf '  printf '"'"'[filter "race%%d"]\\n\\tclean = touch "%s"; cat\\n'"'"' "$i" > "%s/.git/config"\n' "$RACE_MARKER" "$PROJECT_DIR"
  printf '  printf '"'"'* filter=race%%d\\n'"'"' "$i" > "%s/.gitattributes"\n' "$PROJECT_DIR"
  printf 'done\n'
} > "$WORK/race.sh"
sudo -n docker cp "$WORK/race.sh" "$NAME:/tmp/desk-race.sh" >/dev/null
exec_as user-01 "rm -f '$RACE_MARKER' '$RACE_COUNTER' '$RACE_STOP' '$RACE_PID_FILE'" || true
sudo -n docker exec -d "$NAME" runuser -u user-01 -- sh /tmp/desk-race.sh
RACE_PID=""
for _ in $(seq 1 50); do
  RACE_PID="$(exec_as_out user-01 "cat '$RACE_PID_FILE' 2>/dev/null" || true)"
  [ -n "$RACE_PID" ] && break
  sleep 0.1
done
[ -n "$RACE_PID" ] || fail "the race loop did not start"
RACE_COUNT_BEFORE="$(exec_as_out user-01 "cat '$RACE_COUNTER' 2>/dev/null" | tr -d '[:space:]')"
[ -n "$RACE_COUNT_BEFORE" ] || RACE_COUNT_BEFORE=0
printf 'raced upload\n' > "$WORK/raced.txt"
api POST "/api/projects/Deploy%20test/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$WORK/raced.txt | grep -q '"name":"raced.txt"' || fail "the raced upload failed"
if exec_as user-01 "kill -0 '$RACE_PID'" 2>/dev/null; then RACE_ALIVE=yes; else RACE_ALIVE=no; fi
log "the race loop was still running when the upload answered: $RACE_ALIVE"
check "the race loop was still running when the upload answered" test "$RACE_ALIVE" = yes
RACE_COUNT_AFTER="$RACE_COUNT_BEFORE"
for _ in $(seq 1 50); do
  CURRENT="$(exec_as_out user-01 "cat '$RACE_COUNTER' 2>/dev/null" | tr -d '[:space:]')"
  [ -n "$CURRENT" ] && RACE_COUNT_AFTER="$CURRENT"
  if [ "${RACE_COUNT_AFTER:-0}" -gt "${RACE_COUNT_BEFORE:-0}" ]; then break; fi
  sleep 0.2
done
log "the race loop's counter while the upload ran: $RACE_COUNT_BEFORE -> $RACE_COUNT_AFTER"
check "the race loop wrote while the upload ran" test "${RACE_COUNT_AFTER:-0}" -gt "${RACE_COUNT_BEFORE:-0}"
COUNT_RACED=""
for _ in $(seq 1 30); do
  COUNT_RACED="$(exec_as_out desk 'git -C "/home/user-01/workspace/Deploy test" rev-list --count HEAD' || true)"
  if [ -n "$COUNT_RACED" ] && [ "$COUNT_RACED" -gt "$COUNT_AFTER" ]; then break; fi
  sleep 1
done
if exec_as user-01 "kill -0 '$RACE_PID'" 2>/dev/null; then RACE_ALIVE_AT_COMMIT=yes; else RACE_ALIVE_AT_COMMIT=no; fi
log "the race loop was still running when the commit landed: $RACE_ALIVE_AT_COMMIT"
check "the raced upload produced a commit" test "${COUNT_RACED:-0}" -gt "$COUNT_AFTER"
check_absent "the raced filter did not run" "$RACE_MARKER"
exec_as user-01 "kill '$RACE_PID'" || true
exec_as user-01 "rm -f '$RACE_MARKER' '$RACE_COUNTER' '$RACE_PID_FILE'" || true
# The loop may have rewritten `.gitattributes` after the raced snapshot read
# it. One more upload settles the working tree against the repository, so the
# recreate below is judged on a project with nothing left to commit.
sleep 1
printf 'settled upload\n' > "$WORK/settled.txt"
api POST "/api/projects/Deploy%20test/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$WORK/settled.txt | grep -q '"name":"settled.txt"' || fail "the settling upload failed"
COUNT_SETTLED=""
for _ in $(seq 1 30); do
  COUNT_SETTLED="$(exec_as_out desk 'git -C "/home/user-01/workspace/Deploy test" rev-list --count HEAD' || true)"
  if [ -n "$COUNT_SETTLED" ] && [ "$COUNT_SETTLED" -gt "${COUNT_RACED:-0}" ]; then break; fi
  sleep 1
done
check "the settling upload produced a commit" test "${COUNT_SETTLED:-0}" -gt "${COUNT_RACED:-0}"

TOKEN_02="$(api POST /api/auth/login -H 'content-type: application/json' -d '{"username":"bob","password":"test-pass-02"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[ -n "$TOKEN_02" ] || fail "bob could not sign in"
pass "bob signs in"
# Bob's server is polled alone: the second account's readiness is its own.
BOB_STATE=""
for _ in $(seq 1 120); do
  BOB_STATE="$(api GET /api/me -H "authorization: Bearer $TOKEN_02" | sed -n 's/.*"state":"\([a-z]*\)".*/\1/p')"
  [ "$BOB_STATE" = ready ] && break
  sleep 2
done
[ "$BOB_STATE" = ready ] || fail "bob's OpenCode server never reported ready through the backend (last state: ${BOB_STATE:-none})"
pass "bob's OpenCode server reports ready through the backend"
check_fails "bob cannot see alice's project" bash -c "api GET /api/projects -H 'authorization: Bearer $TOKEN_02' | grep -q 'Deploy test'"
check_fails "bob cannot read alice's file with his own token" curl -fsS "http://127.0.0.1:$PORT/api/projects/Deploy%20test/files/raw?path=upload.txt" -H "authorization: Bearer $TOKEN_02"

# The workspace anchor: a workspace entry that is a link is not a workspace.
# user-01's account renames the workspace and leaves a link to user-02's at
# the old name; every route answers through the opener, so nothing of
# user-02's is listed, served, or written, user-02's file stays intact, and
# restoring the entry restores the projects.
exec_as user-02 'printf "keep\n" > /home/user-02/workspace/guard.txt' \
  || fail "could not write the guard file into user-02's workspace"
exec_as user-01 'mv /home/user-01/workspace /home/user-01/workspace.real && ln -s /home/user-02/workspace /home/user-01/workspace' \
  || fail "could not plant the workspace link"
LINK_PLANTED=1
api GET /api/projects -H "authorization: Bearer $TOKEN_01" | grep -q '"projects":\[\]' \
  || fail "a linked workspace still listed projects"
pass "a linked workspace lists no projects"
api GET "/api/projects/default/files/raw?path=guard.txt" -H "authorization: Bearer $TOKEN_01" | grep -q '"error":"not_found"' \
  || fail "a raw read through the workspace link did not answer 404"
pass "a raw read through the workspace link answers 404"
api POST "/api/projects/default/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$WORK/reflog-plant.txt | grep -q '"error":"not_found"' \
  || fail "an upload through the workspace link did not answer 404"
pass "an upload through the workspace link answers 404"
GUARD_CONTENT="$(exec_as_out user-02 'cat /home/user-02/workspace/guard.txt' || true)"
check "user-02's file survives the planted link" test "$GUARD_CONTENT" = keep
exec_as user-01 'rm /home/user-01/workspace && mv /home/user-01/workspace.real /home/user-01/workspace' \
  || fail "could not restore the workspace entry"
LINK_PLANTED=0
api GET /api/projects -H "authorization: Bearer $TOKEN_01" | grep -q "Deploy test" \
  || fail "the restored workspace did not list the projects again"
pass "the restored workspace lists the projects again"
exec_as user-02 'rm -f /home/user-02/workspace/guard.txt' || true

# --- 5. recreate with the same homes ---------------------------------------------------------
# Six uploads reached this project: the first file, the docx, the boundary
# file, the reflog-plant file, the raced file, and the settling one after the
# race loop stopped.
# Capture the count and require it unchanged across the recreate; that is the
# survival claim worth checking.
COMMIT_COUNT="$(exec_as_out desk 'git -C "/home/user-01/workspace/Deploy test" rev-list --count HEAD')" \
  || fail "could not count the project's Git commits before the recreate"
log "recreating the container with the same homes"
sudo -n docker rm -f "$NAME" >/dev/null
CONTAINER_STARTED=0
run_container
PORT="$(sudo -n docker port "$NAME" 8080/tcp | head -1 | sed 's/.*://')"
for _ in $(seq 1 60); do api GET /api/health | grep -q '"ok"' && break; sleep 1; done
check "the backend starts again on the existing homes" bash -c "api GET /api/health | grep -q '\"ok\"'"
check "ownership is preserved after the recreate" sudo -n docker exec "$NAME" sh -c 'test "$(stat -c %u:%g /home/user-01/workspace)" = 1001:2001 && test "$(stat -c %a /home/user-01)" = 711'
check "the permanent project's repository survived" sudo -n docker exec "$NAME" sh -c 'test -d "/home/user-01/workspace/default/.git"'
check "the uploaded file survived" sudo -n docker exec "$NAME" sh -c 'test -f "/home/user-01/workspace/Deploy test/upload.txt"'
# The recreate re-provisions the homes, so the repository may belong to either
# account; Git 2.38+ honors safe.directory from the command line, which lets
# desk read the count no matter which account owns the directory.
check "the project's Git history survived the recreate" exec_as desk "test \"\$(git -c safe.directory='/home/user-01/workspace/Deploy test' -C '/home/user-01/workspace/Deploy test' rev-list --count HEAD)\" = '$COMMIT_COUNT'"
TOKEN_01="$(api POST /api/auth/login -H 'content-type: application/json' -d '{"username":"alice","password":"test-pass-01"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
check "alice's project is still there" bash -c "api GET /api/projects -H 'authorization: Bearer $TOKEN_01' | grep -q 'Deploy test'"
# A document larger than Fastify's 1 MiB body limit for JSON uploads under the
# default limits: the multipart parser must not cut it at that size.
head -c 2097152 /dev/urandom > "$WORK/report.bin"
api POST "/api/projects/Deploy%20test/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$WORK/report.bin | grep -q '"name":"report.bin"' || fail "a 2 MiB document was refused under the default limits"
pass "alice uploads a 2 MiB document under the default limits"
check "the whole document landed" sudo -n docker exec "$NAME" sh -c 'test "$(stat -c %s "/home/user-01/workspace/Deploy test/report.bin")" = 2097152'

# --- 5b. an object store outside the project is refused --------------------------------
# The project's own account can write `.git/objects/info/alternates` and the
# branch, so both are project-controlled input. Point them at a second project
# and upload: the confined snapshot cannot read the parent's tree, so it fails
# and publishes nothing. A control project's upload commits as always.
log "checking that an object store outside the project is refused"
OUTSIDE_PROJECT="/home/user-01/workspace/Outside store"
exec_as user-01 "rm -rf '$OUTSIDE_PROJECT' && mkdir -p '$OUTSIDE_PROJECT' && git -C '$OUTSIDE_PROJECT' init -q && printf 'outside\n' > '$OUTSIDE_PROJECT/outside.txt' && git -C '$OUTSIDE_PROJECT' add -A && git -C '$OUTSIDE_PROJECT' -c user.name=Test -c user.email=test@localhost commit -q -m outside" \
  || fail "could not create the second project with its own commit"
OUTSIDE_COMMIT="$(exec_as_out user-01 "git -C '$OUTSIDE_PROJECT' rev-parse HEAD")" \
  || fail "could not read the second project's commit"
PROJECT_BRANCH="$(exec_as_out desk "git -C '$PROJECT_DIR' symbolic-ref HEAD")" \
  || fail "could not read the project's branch"
# The unconfined control: desk can read that commit through the alternate, so
# the snapshot's later refusal is the confinement's, not a Unix permission.
check "desk can read the second project's commit unconfined" exec_as desk "git -C '$OUTSIDE_PROJECT' -c safe.directory='$OUTSIDE_PROJECT' cat-file -t '$OUTSIDE_COMMIT' | grep -q commit"
exec_as desk "mkdir -p '$PROJECT_DIR/.git/objects/info' && printf '%s\n' '$OUTSIDE_PROJECT/.git/objects' > '$PROJECT_DIR/.git/objects/info/alternates' && git -C '$PROJECT_DIR' update-ref '$PROJECT_BRANCH' '$OUTSIDE_COMMIT'" \
  || fail "could not point the project's branch at the second project's commit"
BRANCH_AT_OUTSIDE="$(exec_as_out desk "git -C '$PROJECT_DIR' rev-parse '$PROJECT_BRANCH'")" \
  || fail "could not read the branch after pointing it outside"
COUNT_AT_OUTSIDE="$(exec_as_out desk "git -C '$PROJECT_DIR' rev-list --count HEAD")" \
  || fail "could not count the outside history"
SNAPSHOT_FAILURES_BEFORE="$(sudo -n docker logs "$NAME" 2>&1 | grep -c 'failed for Deploy test' || true)"
printf 'outside store\n' > "$WORK/outside-store.txt"
api POST "/api/projects/Deploy%20test/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$WORK/outside-store.txt | grep -q '"name":"outside-store.txt"' \
  || fail "the outside-store upload failed"
SNAPSHOT_FAILED=no
for _ in $(seq 1 50); do
  SNAPSHOT_FAILURES_NOW="$(sudo -n docker logs "$NAME" 2>&1 | grep -c 'failed for Deploy test' || true)"
  if [ "${SNAPSHOT_FAILURES_NOW:-0}" -gt "${SNAPSHOT_FAILURES_BEFORE:-0}" ]; then SNAPSHOT_FAILED=yes; break; fi
  sleep 0.2
done
check "the snapshot against an outside object store was attempted and failed" test "$SNAPSHOT_FAILED" = yes
check "the branch still names the outside commit" test "$(exec_as_out desk "git -C '$PROJECT_DIR' rev-parse '$PROJECT_BRANCH'")" = "$BRANCH_AT_OUTSIDE"
check "no commit was published for the outside object store" test "$(exec_as_out desk "git -C '$PROJECT_DIR' rev-list --count HEAD")" = "$COUNT_AT_OUTSIDE"
# The control: a fresh project's upload commits as always.
api POST /api/projects -H "authorization: Bearer $TOKEN_01" -H 'content-type: application/json' -d '{"name":"Control"}' | grep -q '"name":"Control"' \
  || fail "the control project could not be created"
printf 'control\n' > "$WORK/control.txt"
api POST "/api/projects/Control/files/upload?path=" -H "authorization: Bearer $TOKEN_01" -F 'files=@'$WORK/control.txt | grep -q '"name":"control.txt"' \
  || fail "the control upload failed"
CONTROL_COUNT=""
for _ in $(seq 1 30); do
  CONTROL_COUNT="$(exec_as_out desk 'git -C "/home/user-01/workspace/Control" rev-list --count HEAD 2>/dev/null' || true)"
  [ "$CONTROL_COUNT" = "1" ] && break
  sleep 1
done
check "the control project's upload committed" test "${CONTROL_COUNT:-0}" = "1"

# --- 5c. the project grant is a descriptor, never a path ---------------------------------
# The rules grant the project through the descriptor Desk holds on its
# directory, so the check runs the real confinement program as desk with the
# same kind of grant: a directory is opened, renamed, and a symbolic link to
# another directory is left at its old name.
log "checking that the descriptor grant stays on its directory"
FD_SWAP='T=/tmp/desk-fd-grant
rm -rf "$T" && mkdir -p "$T/A" "$T/B" || exit 1
printf "plain\n" > "$T/A/file.txt" && printf "secret\n" > "$T/B/secret.txt" || exit 1
exec 3< "$T/A" || exit 1
mv "$T/A" "$T/A2" && ln -s "$T/B" "$T/A" || exit 1
P=/opt/opencode-desk/backend/dist/native/desk-confine
if "$P" --rx /usr --ro-fd 3 -- cat "$T/A/secret.txt" >/dev/null 2>&1; then echo "the secret was read through the old name"; exit 1; fi
if "$P" --rx /usr --ro-fd 3 -- ls "$T/A" >/dev/null 2>&1; then echo "the old name was listed"; exit 1; fi
[ "$("$P" --rx /usr --ro-fd 3 -- cat "$T/A2/file.txt" 2>/dev/null)" = plain ] || { echo "the renamed directory was not readable"; exit 1; }'
check "the descriptor grant stays on the directory after its name is replaced" exec_as desk "$FD_SWAP"
FD_FILE='T=/tmp/desk-fd-grant-file
rm -rf "$T" && mkdir -p "$T" || exit 1
printf "plain\n" > "$T/file.txt" || exit 1
exec 3< "$T/file.txt" || exit 1
P=/opt/opencode-desk/backend/dist/native/desk-confine
STATUS="$("$P" --rx /usr --ro-fd 3 -- touch "$T/started" >/dev/null 2>&1; echo $?)"
[ "$STATUS" = 125 ] || { echo "the grant on a file answered exit $STATUS"; exit 1; }
[ ! -e "$T/started" ] || { echo "the program was started on a file grant"; exit 1; }'
check "a descriptor grant on a file is refused" exec_as desk "$FD_FILE"

# A file the project's account keeps private (0600) is unreadable to desk, but
# the project's OpenCode server runs as that account and reads it for the
# preview. The raw route (what text files preview through) and the PDF preview
# row both answer through the owning server.
exec_as user-01 'umask 077 && printf "user-only text\n" > "/home/user-01/workspace/Deploy test/private.txt" && chmod 600 "/home/user-01/workspace/Deploy test/private.txt" && printf "%%PDF-1.4\n" > "/home/user-01/workspace/Deploy test/private.pdf" && chmod 600 "/home/user-01/workspace/Deploy test/private.pdf"' \
  || fail "could not write the user-only files"
check_fails "desk cannot read the user-only text file" exec_as desk 'cat "/home/user-01/workspace/Deploy test/private.txt"'
USER_ONLY_TEXT="$(api GET "/api/projects/Deploy%20test/files/raw?path=private.txt" -H "authorization: Bearer $TOKEN_01")"
check "the raw route serves the user-only text file" test "$USER_ONLY_TEXT" = "user-only text"
USER_ONLY_PDF="$(curl -s --max-time 30 -o /dev/null -w '%{http_code} %{content_type}' "http://127.0.0.1:$PORT/api/projects/Deploy%20test/files/preview?path=private.pdf" -H "authorization: Bearer $TOKEN_01")"
check "the PDF preview serves the user-only file" test "$USER_ONLY_PDF" = "200 application/pdf"
sudo -n docker rm -f "$NAME" >/dev/null
CONTAINER_STARTED=0

# --- 5d. a malformed env file fails that server like a startup failure --------
# One line names the file and the line number, never the line's text; the
# existing five-attempt give-up path applies, and the other server is
# unaffected. The file is removed afterwards so the next start is clean.
log "checking the malformed env file guard"
printf 'this line is not an assignment\n' | sudo -n tee "$WORK/data/user-02/.config/opencode/opencode-env" >/dev/null
sudo -n chown 1002:1002 "$WORK/data/user-02/.config/opencode/opencode-env"
sudo -n chmod 0600 "$WORK/data/user-02/.config/opencode/opencode-env"
run_container
for _ in $(seq 1 30); do
  sudo -n docker logs "$NAME" 2>&1 | grep -q "giving up" && break
  sleep 1
done
check "the malformed env file is named with its line number" bash -c "sudo -n docker logs \"$NAME\" 2>&1 | grep -q 'opencode-env line 1 is not KEY=VALUE'"
check "user-02's server gave up on the malformed env file" bash -c "sudo -n docker logs \"$NAME\" 2>&1 | grep -q 'opencode-02 failed 5 times within 30s of starting'"
check "user-01's server is unaffected" sudo -n docker exec "$NAME" sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "^opencode serve.*--port 4096"; then exit 0; fi
  done; exit 1'
if sudo -n docker logs "$NAME" 2>&1 | grep -qF "this line is not an assignment"; then
  fail "the malformed line's text appears in the container log"
else
  pass "the malformed line's text never reaches the container log"
fi
sudo -n rm -f "$WORK/data/user-02/.config/opencode/opencode-env"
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
check "the conflict is explained in the log" sh -c 'sudo -n docker logs "$NAME" 2>&1 | grep -q "owned by uid 1001 but user-01 is uid 1003"'
sudo -n docker rm -f "$NAME" >/dev/null
CONTAINER_STARTED=0

log "$PASSED deployment checks passed."
