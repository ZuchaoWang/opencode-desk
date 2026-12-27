#!/usr/bin/env bash
# Provision Linux accounts and workspace permissions. Idempotent: an existing
# account with the configured uid is kept, anything already inside a home is
# left alone, and only the paths named in deploy.md §2.2 get their owner, group,
# mode, and ACL re-applied. A conflicting uid or gid stops startup.
#
# Usage: provision.sh <tsv file>   (lines: id, uid, gid, opencode port)
set -euo pipefail

APP=/opt/opencode-desk
USERS_FILE="${1:?users file required}"
ALLOW_UNMOUNTED="${DESK_ALLOW_UNMOUNTED_HOMES:-0}"

log() { printf '[provision] %s\n' "$*" >&2; }
fail() { log "ERROR: $*"; exit 1; }

[ "$(id -u)" = 0 ] || fail "must run as root"
[ "$(id -u desk 2>/dev/null)" = 1000 ] && [ "$(id -g desk 2>/dev/null)" = 1000 ] \
  || fail "desk must be uid 1000 and gid 1000 in this image"

while IFS=$'\t' read -r id uid gid port; do
  [ -n "$id" ] || continue
  user="user-$id"
  group="workspace-$id"
  home="/home/user-$id"

  # Workspace group: keep an existing group only if its gid matches the config.
  if existing_gid="$(getent group "$group" | cut -d: -f3)"; [ -n "$existing_gid" ]; then
    [ "$existing_gid" = "$gid" ] || fail "group $group exists with gid $existing_gid but the configuration says $gid"
  elif getent group "$gid" >/dev/null; then
    fail "gid $gid is already taken by $(getent group "$gid" | cut -d: -f1); choose another workspace gid for $user"
  else
    groupadd -g "$gid" "$group"
  fi

  # Linux account: no password, no login shell. An existing account must have
  # the configured uid (its name is derived from the id, so a rename of the
  # login name never touches it).
  if existing_uid="$(getent passwd "$user" | cut -d: -f3)"; [ -n "$existing_uid" ]; then
    [ "$existing_uid" = "$uid" ] || fail "account $user exists with uid $existing_uid but the configuration says $uid"
  elif getent passwd "$uid" >/dev/null; then
    fail "uid $uid is already taken by $(getent passwd "$uid" | cut -d: -f1); choose another uid for $user"
  else
    useradd -u "$uid" -U -d "$home" -s /usr/sbin/nologin -M "$user"
  fi
  usermod -aG "$group" "$user"
  usermod -aG "$group" desk

  # Software installation inside the container (deploy.md §3.2): the account
  # may use sudo without a password. The group and its sudoers rule come with
  # the image; container root is an unprivileged host account when the
  # deployment runs on rootless Docker.
  getent group desk-sudo >/dev/null || fail "group desk-sudo is missing from the image"
  usermod -aG desk-sudo "$user"

  # The whole home is bind-mounted from the host. A home that is not a mount
  # point would live in the container layer and vanish on the next rebuild.
  if ! mountpoint -q "$home"; then
    if [ "$ALLOW_UNMOUNTED" = 1 ]; then
      log "WARNING: $home is not a mount point; its data will not survive the container"
    else
      fail "$home is not a mount point; add its bind mount to compose.yaml (set DESK_ALLOW_UNMOUNTED_HOMES=1 only for throwaway tests)"
    fi
  fi

  [ "$(stat -c %u "$home")" = "$uid" ] || fail "$home is owned by uid $(stat -c %u "$home") but $user is uid $uid; fix the ownership on the host"
  chown "$user:$user" "$home"
  chmod 0711 "$home"

  # Private directories: configuration, credentials, state, cache.
  for dir in .config .local .cache .local/share .local/state; do
    install -d -o "$user" -g "$user" -m 0700 "$home/$dir"
  done

  # nvm and pyenv: seeded from the image into the home's own copy, so the
  # Node and Python versions a user installs with them stay in the
  # bind-mounted home across a rebuilt container. An existing directory is the
  # user's and is left alone.
  for tool in nvm pyenv; do
    [ -e "$home/.$tool" ] && continue
    cp -a "$APP/toolchains/$tool" "$home/.$tool"
    chown -R "$user:$user" "$home/.$tool"
    chmod 0700 "$home/.$tool"
  done

  # Workspace: shared with desk through the workspace group; setgid keeps the
  # group on new directories and default ACLs keep both writers in control.
  install -d -o "$user" -g "$group" -m 2770 "$home/workspace"
  setfacl -m "u:$user:rwx,g:$group:rwx,u:desk:rwx" "$home/workspace"
  setfacl -d -m "u:$user:rwx,g:$group:rwx,u:desk:rwx" "$home/workspace"

  # The permanent default project with its own Git repository.
  install -d -o "$user" -g "$group" -m 2770 "$home/workspace/default"
  setfacl -d -m "u:$user:rwx,g:$group:rwx,u:desk:rwx" "$home/workspace/default"
  runuser -u desk -- node "$APP/backend/dist/cli/init-project.js" "$home/workspace/default"

  log "provisioned $user (uid $uid, workspace group $group gid $gid, server port $port)"
done < "$USERS_FILE"
