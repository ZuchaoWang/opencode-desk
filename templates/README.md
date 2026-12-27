# Templates

Copy these into place; nothing here is read by the application directly.

## `config.json` → `/opt/opencode-desk/config/config.json`

The application configuration, mounted read-only at `/etc/opencode-desk/config.json`.

| Field | Meaning |
|---|---|
| `port` | Backend port inside the container. Must equal the container port published in `compose.yaml`. |
| `users[].username` | Login name the user types. Unique. May be an email address; it is never used in a path. |
| `users[].id` | Stable two-digit internal id. Derives `user-<id>`, `workspace-<id>`, `/home/user-<id>`. Never reuse a retired id. |
| `users[].passwordHash` | scrypt hash from `scripts/hash-password.sh`. |
| `users[].uid` | Linux uid of `user-<id>`. 1000 is `desk`; keep each uid stable across rebuilds. |
| `users[].gid` | gid of `workspace-<id>`, the group that shares the workspace with `desk`. |
| `users[].opencodeUrl` | That user's OpenCode server on container loopback, `http://127.0.0.1:<port>`. One distinct port per user, different from `port`. |
| `gitSnapshots` | Optional boolean, default `true`. When `false`, Desk makes no automatic Git snapshot commits; the user's agent commits its own work. |

Before `docker compose up`, on the host:

```bash
sudo chown root:1000 config && sudo chmod 0750 config
sudo chown root:1000 config/config.json && sudo chmod 0640 config/config.json
sudo install -d -o 1001 -g 1001 data/user-01   # uid/gid of the account; the entrypoint fixes modes and ACLs
```

Under rootless Docker the host-side ids are the mapped ones: `root:1000` becomes the daemon account and its subgid for container gid 1000, and `1001:1001` becomes the mapped ids of container 1001:1001 ([deploy.md §1.3](../docs/implementation/deploy.md#13-rootless-docker)).

Add one bind mount per user to `compose.yaml` (`../data/user-<id>:/home/user-<id>`).

## `opencode.json` → `/opt/opencode-desk/data/user-<id>/.config/opencode/opencode.json`

That user's OpenCode configuration: permissions, the default `model`, providers, MCP servers, plugins, agents, and skills. Set at least `model` before handing out the URL; the example pins nothing because the provider is your choice. The permission rules are the ones from [deploy.md §3](../docs/implementation/deploy.md#3-configuration-and-administration): the agent reads the whole workspace and writes only inside the conversation's project. Provider credentials go into `opencode-env` (below), that user's OpenCode credential store, or a private file referenced from the configuration, never into this repository.

## `opencode-env` → `/opt/opencode-desk/data/user-<id>/.config/opencode/opencode-env`

Optional. One `KEY=VALUE` per line (`#` comments; an optional leading `export ` and matching surrounding quotes are stripped; no expansion): the supervisor adds these variables to that user's OpenCode server environment at every launch — provider credentials and model variables, as the provider setup expects. The supervisor's own variables (`HOME`, the XDG paths, `OPENCODE_PASSWORD`, `OPENCODE_DISABLE_AUTOUPDATE`, `BASH_ENV`, `PATH`, `LANG`) cannot be overridden from the file. Own the file by the user's uid, mode `0600`; a change applies at that server's next launch, and values from the file are never logged. See [deploy.md §3](../docs/implementation/deploy.md#3-configuration-and-administration).
