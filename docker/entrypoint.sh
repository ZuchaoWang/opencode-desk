#!/usr/bin/env bash
# Container entrypoint. Runs as root:
#   1. validate the application configuration;
#   2. provision one locked Linux account and one workspace group per user,
#      with the permissions of deploy.md §2.2, and the default project;
#   3. generate one random control password per OpenCode server (memory only);
#   4. hand over to the supervisor, which runs the backend as `desk` and one
#      `opencode serve` per user under that user's account.
set -euo pipefail
umask 022

APP=/opt/opencode-desk
CONFIG="${DESK_CONFIG:-/etc/opencode-desk/config.json}"

log() { printf '[entrypoint] %s\n' "$*" >&2; }
fail() { log "ERROR: $*"; exit 1; }

[ -r "$CONFIG" ] || fail "cannot read $CONFIG; mount the configuration directory read-only at /etc/opencode-desk (root:1000, 0750; file 0640)"
runuser -u desk -- test -r "$CONFIG" || fail "$CONFIG is not readable by desk; chown root:1000 and chmod 0640 on the host"

# validate-config prints the account list without secrets and exits non-zero
# with a readable message when the configuration is invalid.
if ! users_json="$(node "$APP/backend/dist/cli/validate-config.js" --json "$CONFIG")"; then
  exit 1
fi

printf '%s' "$users_json" | node -e '
  let input = "";
  process.stdin.on("data", (chunk) => { input += chunk; });
  process.stdin.on("end", () => {
    const parsed = JSON.parse(input);
    for (const user of parsed.users) {
      const port = new URL(user.opencodeUrl).port || (user.opencodeUrl.startsWith("https") ? "443" : "80");
      process.stdout.write([user.id, user.uid, user.gid, port].join("\t") + "\n");
    }
  });
' > /run/opencode-desk-users.tsv

bash "$APP/docker/provision.sh" /run/opencode-desk-users.tsv
rm -f /run/opencode-desk-users.tsv

# One control password per server, kept in this process environment only.
export DESK_OPENCODE_PASSWORDS
DESK_OPENCODE_PASSWORDS="$(node -e '
  const crypto = require("node:crypto");
  const parsed = JSON.parse(process.argv[1]);
  const out = {};
  for (const user of parsed.users) out[user.id] = crypto.randomBytes(24).toString("hex");
  process.stdout.write(JSON.stringify(out));
' "$users_json")"
export DESK_USERS_JSON="$users_json"
unset users_json

exec node "$APP/docker/supervisor.mjs"
