# Deployment

How the application is packaged, configured, and operated. One container, one Compose file, persistent host directories.

> **Status: specification.** None of the artifacts described here exist yet — no Dockerfile, no `compose.yaml`, no `templates/`. This document defines what implementation must produce and how an operator will run it once it does.

## 1. Deployment model

The preferred deployment is a single Linux server running Docker with Compose:

```mermaid
flowchart TD
  U["Browser"] -->|HTTPS| P["Reverse proxy"]
  P -->|HTTP, internal port| B["Backend<br/>ocdesk"]
  subgraph C["Container: OpenCode Desk"]
    B
    O1["opencode serve<br/>user A"]
    O2["opencode serve<br/>user B"]
    B <-->|loopback| O1
    B <-->|loopback| O2
  end
  O1 --> HA["Home A<br/>0700, private"]
  O1 --> WA["Workspace A<br/>shared with ocdesk"]
  O2 --> HB["Home B<br/>0700, private"]
  O2 --> WB["Workspace B<br/>shared with ocdesk"]
  B --> WA
  B --> WB
```

- The container carries the whole application: frontend, backend, one pinned OpenCode V2 release, a process supervisor, and the runtime dependencies.
- One unprivileged Linux account exists per application user. That account runs one persistent `opencode serve` process for the user, with its own home, configuration, credentials, database, state, and port.
- The backend runs as a separate `ocdesk` service account and is the only client of those servers. Servers listen on loopback and are never published.
- A reverse proxy terminates HTTPS. Only the application port is published, bound to loopback or a private interface.
- No prebuilt application image or project-specific registry is involved. The build still pulls its base image and system packages from public sources, or takes them from the Docker cache when the host already has them.

The deployment requires no external database, execution service, Open WebUI, or Open Terminal installation.

### 1.1 What the image will contain

- The frontend build and the application backend.
- A compatible, pinned OpenCode V2 release.
- Agent execution dependencies the pinned release needs, including a shell.
- Git, used for automatic local project version history.
- Document conversion dependencies for previews (LibreOffice for Office formats).
- A process supervisor that starts the backend and one OpenCode server per user, each under the right Linux account.
- Account and permission tools (`useradd`, `setfacl`, and their libraries).

### 1.2 Starting and stopping

Once the image exists, run these from the repository root, where `compose.yaml` will sit:

```bash
docker compose up -d --build
docker compose down
```

Startup runs as root once, in this order:

1. Read `config/app.json` and `config/users.json`.
2. Create the `ocdesk` service account and group if absent.
3. For each application user, create a locked Linux account with no login shell, private home, OpenCode directories, workspace, default project, and server port. Existing accounts, homes, and workspaces are left in place and reconciled.
4. Install `config/opencode-managed.json` as `/etc/opencode/opencode.json`, owned by root.
5. Generate a missing per-server control password and store it where the backend can read it.
6. Render the supervisor configuration and start the backend and one `opencode serve` per user.

Shutdown stops the supervisor, the backend, and every OpenCode server. Conversation history and workspace files are durable across a restart. Whether a turn that was interrupted by a shutdown resumes, fails, or is reported as interrupted after the next start is not established yet; see [status](../project/status.md).

## 2. Persistent storage

Everything a user would miss must live outside the container's disposable filesystem:

- Application configuration, predefined user accounts, and per-server control passwords.
- The shared managed OpenCode policy.
- One private home per user, holding OpenCode configuration, credentials, state, and database.
- User workspaces and project files.
- Local Git repositories and version history.

Rebuilding, replacing, or upgrading the container preserves all of it. Anything not on a mount is treated as disposable, including build output, temporary conversion work, and logs beyond the retention the operator chooses.

### 2.1 Directory layout

An example deployment, on the host:

```text
/opt/opencode-desk/
├── app/                  # cloned repository: compose.yaml, docker/, templates/
├── config/               # live configuration, copied from templates/ (read-only to the backend)
│   ├── app.json          # ports, paths, token lifetime
│   ├── users.json        # accounts, password hashes, Linux user, port
│   └── opencode-managed.json  # installed as /etc/opencode/opencode.json, root-owned
├── state/
│   └── servers/          # per-server control passwords, 0600 ocdesk
│       └── <user>.password
├── homes/                # one per Linux account, 0700 user:user
│   └── <user>/
│       ├── .config/opencode/       # personal OpenCode configuration and skills
│       ├── .local/share/opencode/  # native database, session records, auth store
│       └── .local/state/opencode/  # service state
├── workspaces/           # outside the homes, 2770 user:ocdesk with default ACLs
│   └── <user>/
│       ├── default/      # permanent default project, a Git repository
│       └── <project>/    # one directory, one Git repository
├── cache/
│   └── previews/         # derived, disposable
└── logs/
```

Rules that hold for the layout:

- Only `app/` is the Git checkout. `config/`, `state/`, `homes/`, `workspaces/`, `cache/`, and `logs/` are live data, outside the repository and outside version control.
- The repository's `templates/` holds the example `app.json`, `users.json`, `opencode-managed.json`, and `home-config/`; an operator copies them into `config/` and each home and edits the copies. `opencode-managed.json` is installed at `/etc/opencode/opencode.json` and owned by root, so the service accounts read it and cannot write it.
- The backend reads `config/` and the server control passwords only. OpenCode reads the managed policy and the user's own home. The backend never opens a home, OpenCode configuration, or credential file.
- Each Linux account has its own home, configuration, data, state, database, and port. No database, credential store, or service state directory is shared between users.
- `homes/<user>/` is `0700`, owned by that user. `workspaces/<user>/` is `2770`, owned by that user with group `ocdesk`, plus default ACLs for the user and `ocdesk`, so files created by either side stay accessible to both. Other application users are not in `ocdesk`.
- The backend runs as `ocdesk`, in group `ocdesk`. It can read and write every workspace by design and cannot read any home.
- A user's workspace root is never itself a Git repository; each project is one. The backend marks each workspace as a safe Git directory for its account.
- A project directory is fixed once created. The application never renames or deletes it, and neither does the file browser expose those actions for the project root.
- Executable definitions — providers, MCP servers, and plugins — live in the managed file and are shared by all users; per-user MCP or plugin definitions are out of scope. Conflicting keys are overridden; nonconflicting per-user and project settings, including model-level provider packages, are preserved.
- Preferences and prompt content — model, agents, commands, and skills — live in `homes/<user>/.config/opencode/`, with optional project `.opencode/` overrides. The operator seeds them from the template; the user may change them.
- Server control passwords are `0600`, owned by `ocdesk`. They authenticate the backend to OpenCode and are separate from application login passwords and LLM keys.
- No user preferences are stored by the backend. Language and the session token live in the browser.
- Identically named projects of different users are different directories.

## 3. Configuration and administration

Configuration is server-side, through files. The backend reads application configuration and the server control passwords. OpenCode reads its own configuration and credentials, which live in each user's private home. The backend never reads a home. Language and the session token live in the browser. The application provides no administration or key-management interface.

The deployment documentation must explain how to:

- Set the application port and the host paths used for persistent storage.
- Add and remove application users, their Linux accounts, workspaces, and server ports.
- Change a user's application login credentials.
- Configure provider definitions and the provider allowlist in the managed policy.
- Set the default model, agents, commands, and skills in a user's `~/.config/opencode/`.
- Provision a user's LLM credentials in their OpenCode auth store or a referenced file in their home.
- Install and configure MCP servers and their allowlist in the managed policy.
- Install and configure OpenCode plugins in the managed policy.
- Configure permissions and hard-deny policies in the managed file.
- Restart one user's server without touching the others.
- Extend the container with additional execution dependencies.
- Upgrade OpenCode and OpenCode Desk.
- Back up and restore persistent data.
- Put HTTPS in front of the application with an external reverse proxy.

Adding a user is an administrator action:

1. Add the account, password hash, Linux user name, and port to `config/users.json`.
2. Run the provisioning step (a container start, or the entrypoint's provision command). It creates the locked Linux account, home, workspace, ACLs, default project, and server password.
3. Install that user's OpenCode configuration and credentials as that Linux account.
4. Start or restart that user's `opencode serve` program in the supervisor.

Removing a user disables the application account and stops the server. The home and workspace are retained for backup; deleting them is a separate, explicit operator action.

OpenCode watches configuration files and reloads models, agents, commands, skills, MCP servers, and plugins when they change in place; a restart is not required. The managed policy is copied from `config/` at startup, so a change to that host file takes effect after the container restarts. A credential change takes effect after that user's server restarts.

Application accounts are provisioned by the administrator: no public registration, no password reset, no profile editing, and no self-service account changes. Linux accounts are invisible to browser users: no password, no login shell, no SSH, and no sudo.

Third-party skills, MCP servers, plugins, and LLM services are not bundled or maintained by this project. They are installed by the operator, and their behavior is their own.

## 4. Networking and HTTPS

- One application port, bound to the host loopback or a private interface, reached only through the reverse proxy.
- Each OpenCode server listens on loopback on its own port. The backend is its only client; no server port is published.
- The proxy terminates TLS; the application is unaware of the public hostname.
- The live event stream must not be buffered by the proxy, and the connection timeout must be generous enough for idle periods. This is a deployment requirement, not a user-facing setting.
- WebSocket is not required; the interface uses server-sent events over HTTP.

## 5. Backup, restore, upgrade

- **Backup** — stop the stack first (`docker compose stop`), then copy `config/`, `state/`, `homes/`, `workspaces/`, and `cache/` if the preview cache is worth keeping. Copying from a running container can catch a Git commit or a session write halfway; `SIGSTOP`-style pausing is not a consistent snapshot either. This is the only procedure this document guarantees. Local Git history is part of the copy, not a substitute for it.
- **Live backup, if downtime is unacceptable** — snapshot every persistent path at the same instant, not one after another: a single snapshot covering them, or a coordinated snapshot across the volumes, with `homes/` and `workspaces/` in the same set. Independent snapshots taken minutes apart will restore conversation records and project files from different points in time, which breaks the pairing described under *Restore*. Validate the snapshot and a test restore on the target storage before relying on it.
- **Restore** — restore the same directories to a deployment of the same application version, then start. The entrypoint reconciles Linux accounts and ownership; verify that each home and workspace belongs to the expected account and that the workspace ACLs are intact. Conversation state and files come back together because OpenCode's records and the workspaces are restored as one unit. If they were captured at different times, treat the result as unverified: check that the latest conversations' files exist before handing it back to users.
- **Upgrade** — pull the new source, rebuild, and start. The entrypoint reuses existing Linux accounts, homes, workspaces, and databases. Configuration, credentials, conversations, files, and history are untouched; only the container is replaced. If the pinned OpenCode release changes, expect a configuration migration step and follow the release notes.
- **Rollback** — rebuild from the previous source revision. If OpenCode's own storage changed format, restore the pre-upgrade backup instead; do not mix a new home or database with an older release.

## 6. Deliverables

The repository will provide:

1. **Application source** — frontend, backend, and the native OpenCode integration.
2. **Dockerfile** — a reproducible definition of the application and its runtime environment, including the supervisor and account tools.
3. **Docker Compose configuration** — how to build, configure, and run it, including persistent storage and networking.
4. **Entrypoint and supervisor configuration** — per-user Linux accounts, homes, workspaces, ACLs, server passwords, and one server program per user.
5. **Configuration templates** — example application, user account, managed OpenCode policy, and personal configuration.
6. **Automated tests** — application behavior, account provisioning, and OpenCode API compatibility with multiple servers.
7. **README** — the entry point for deployment, configuration, usage, and maintenance.

Not required: prebuilt images, a container registry, or separate installation scripts.

## 7. Completion

The initial release is complete when an administrator can clone the repository, configure the deployment, and start it with `docker compose up -d --build`; provision accounts; configure OpenCode; optionally install skills, MCP servers, and plugins; and give users a URL.

From there, users research, investigate, analyze, and produce documents without installing anything locally or touching the server terminal. Subsequent rebuilds and upgrades preserve configuration, credentials, conversations, project files, and local version history.

## 8. Assumptions and limits

- One Linux host with Docker and Compose; no orchestration, no horizontal scaling.
- A small number of trusted users. Accounts are provisioned by the administrator, not self-registered.
- The container starts as root once to create Linux accounts, install the managed policy, and fix ownership. The backend then runs as `ocdesk`; each OpenCode server runs as its application user. No application process runs as root.
- Application users are separated by Linux accounts and workspace permissions. The backend is trusted across all workspaces and cannot read homes. The container root and the host operator can read everything.
- The backend never reads provider keys, OpenCode configuration, or user homes. Only the user's own OpenCode process does.
- Document conversion runs as `ocdesk` inside the container, reads workspaces through their group and ACLs, and treats every input as untrusted.
- Independent process startup, account provisioning, configuration loading, workspace permissions, concurrent execution, and restart recovery are the first integration tests. They are not yet validated.
- The pinned OpenCode release is the boundary of supported behavior. A different release is unsupported until the compatibility list in [architecture §7](architecture.md) is re-checked.
