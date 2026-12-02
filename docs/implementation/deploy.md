# Deployment

How the application is packaged, configured, and operated. One container, one Compose file, persistent host directories.

> **Status: specification.** None of the artifacts described here exist yet — no Dockerfile, no `compose.yaml`, no `templates/`. This document defines what implementation must produce and how an operator will run it once it does.

## 1. Deployment model

The preferred deployment is a single Linux server running Docker with Compose:

```mermaid
flowchart TD
  U["Browser"] -->|HTTPS| P["Reverse proxy"]
  P -->|HTTP, internal port| B["Backend<br/>desk"]
  subgraph C["Container: OpenCode Desk"]
    B
    O1["opencode serve<br/>user-a"]
    O2["opencode serve<br/>user-b"]
    B <-->|loopback| O1
    B <-->|loopback| O2
  end
  O1 --> H1["/home/user-a<br/>private dirs + workspace"]
  O2 --> H2["/home/user-b<br/>private dirs + workspace"]
  B -.->|workspace only| H1
  B -.->|workspace only| H2
```

- The container carries the whole application: frontend, backend, one pinned OpenCode V2 release, a process supervisor, and the runtime dependencies.
- The container has N+1 unprivileged Linux accounts: `desk` runs the backend, and one account per application user runs that user's `opencode serve`. None has root.
- Each user's home is bind-mounted whole from the host. It holds OpenCode configuration, credentials, state, database, workspace, and local Git history, so one mount preserves and restores all of it.
- The backend runs as `desk` and is the only client of the servers. Servers listen on loopback and are never published.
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
- Account and permission tools (`useradd`, `usermod`, `setfacl`, and their libraries).

### 1.2 Starting and stopping

Once the image exists, run these from the repository root, where `compose.yaml` will sit:

```bash
docker compose up -d --build
docker compose down
```

Startup runs as root once, in this order:

1. Read `/etc/opencode-desk/config.json`, mounted from `config/desk/`.
2. Create the `desk` account and group with fixed IDs if absent.
3. For each application user, create a locked Linux account with the configured UID and no login shell, set the bind-mounted home to `0711`, keep `.config/` and `.local/` at `0700`, create `workspace/` at `2770` with group `desk` and default ACLs, and add the default project. Existing data is left in place and ownership is reconciled. A UID conflict is reported, not fixed by moving files.
4. Verify `/etc/opencode/opencode.json`, mounted from `config/opencode/`, is root-owned and readable.
5. Generate a missing per-server control password in `state/`.
6. Render the supervisor configuration and start the backend and one `opencode serve` per user, with `HOME` set to that user's home, its fixed port, and its control password.

Shutdown stops the supervisor, the backend, and every OpenCode server. Conversation history, credentials, and workspace files are durable across a restart. Whether a turn that was interrupted by a shutdown resumes, fails, or is reported as interrupted after the next start is not established yet; see [status](../project/status.md).

## 2. Persistent storage

Everything a user would miss must live outside the container's disposable filesystem:

- Application configuration and the shared managed OpenCode policy.
- One whole home per user, holding OpenCode configuration, credentials, state, database, and workspace.
- Project files, local Git repositories, and version history.
- Per-server control passwords.

Rebuilding, replacing, or upgrading the container preserves all of it. Anything not on a mount is treated as disposable, including build output, temporary conversion work, and logs beyond the retention the operator chooses.

### 2.1 Directory layout

An example deployment, on the host:

```text
/opt/opencode-desk/
├── app/                  # cloned repository: compose.yaml, docker/, templates/
├── config/
│   ├── desk/
│   │   └── config.json   # application port, token lifetime, accounts, UIDs, home and server URLs
│   └── opencode/
│       └── opencode.json # shared managed policy, mounted at /etc/opencode/opencode.json
├── data/                 # one whole home per user, bind-mounted at /home/<user>
│   └── <user>/
│       ├── .config/opencode/       # personal OpenCode configuration and skills
│       ├── .local/share/opencode/  # native database, session records, auth store
│       ├── .local/state/opencode/  # service state
│       └── workspace/              # projects and files
│           ├── default/            # permanent default project, a Git repository
│           └── <project>/          # one directory, one Git repository
├── state/
│   └── servers/          # per-server control passwords, 0600 desk
│       └── <user>.password
├── cache/
│   └── previews/         # derived, disposable
└── logs/
```

The matching Compose mounts:

```yaml
volumes:
  - ./config/desk:/etc/opencode-desk:ro
  - ./config/opencode:/etc/opencode:ro
  - ./data/user-a:/home/user-a
  - ./data/user-b:/home/user-b
  - ./state:/var/lib/opencode-desk
  - ./cache:/var/cache/opencode-desk
  - ./logs:/var/log/opencode-desk
```

Add one `data/<user>:/home/<user>` line per provisioned user. The Dockerfile does not change when a user is added.

Rules that hold for the layout:

- Only `app/` is the Git checkout. `config/`, `data/`, `state/`, `cache/`, and `logs/` are live data, outside the repository and outside version control.
- The repository's `templates/` holds the example `desk/config.json`, `opencode/opencode.json`, and a home skeleton; an operator copies them into `config/` and each `data/<user>/` and edits the copies. The managed policy is mounted read-only at `/etc/opencode/opencode.json`; the host file must be owned by root and not writable by the service accounts, so they can read it and cannot change it.
- The backend reads `/etc/opencode-desk/config.json` and the server control passwords. It never opens `.config/`, `.local/`, an OpenCode configuration file, or a credential file.
- `data/<user>/` (the home) is `0711`, owned by that user. It is traverse-only to `desk`: the backend can reach `workspace/` but cannot list the home. `.config/` and `.local/` are `0700`, owned by the user. `workspace/` is `2770`, owned by the user with group `desk`, plus default ACLs for the user and `desk`, so files created by either side stay accessible to both. Other application users are not in `desk`.
- UIDs and GIDs come from `config.json` and are reused on every rebuild. Provisioning matches the account to the existing files; it does not renumber a home that is already owned.
- The backend runs as `desk`, in group `desk`. It can traverse every home and read and write every `workspace/` by design. It cannot read private configuration, credentials, or databases.
- A user's workspace root is never itself a Git repository; each project is one. The backend marks each workspace as a safe Git directory for its account.
- A project directory is fixed once created. The application never renames or deletes it, and neither does the file browser expose those actions for the project root.
- Executable definitions — providers, MCP servers, and plugins — live in the managed file and are shared by all users; per-user MCP or plugin definitions are out of scope. Conflicting keys are overridden; nonconflicting per-user and project settings, including model-level provider packages, are preserved.
- Preferences and prompt content — model, agents, commands, and skills — live in `data/<user>/.config/opencode/`, with optional project `.opencode/` overrides. The operator seeds them from the template; the user may change them.
- Server control passwords are `0600`, owned by `desk`. They authenticate the backend to OpenCode and are separate from application login passwords and LLM keys.
- No user preferences are stored by the backend. Language and the session token live in the browser.
- Identically named projects of different users are different directories.

## 3. Configuration and administration

Two configuration roots, with different owners and readers:

| Path in the container | Holds | Read by |
|---|---|---|
| `/etc/opencode-desk/config.json` | Application port, token lifetime, accounts, password hashes, UIDs, home and workspace paths, OpenCode URLs | Entrypoint and backend |
| `/etc/opencode/opencode.json` | Shared permission rules, hard-deny policies, provider, MCP, and plugin allowlists, and their definitions | Every OpenCode server |
| `~/.config/opencode/` | Personal default model, agents, commands, and skills | That user's OpenCode server |
| `~/.local/share/opencode/` | Native database and credential store | That user's OpenCode server |

The shared policy is not optional for this product, even though OpenCode works without it. The predefined permission policy and the provider, MCP, and plugin allowlists have to be enforced centrally and must not be editable from a user or project file. [architecture §6](architecture.md) describes what that boundary does and does not cover.

The application configuration does not contain LLM keys. An example `config.json`:

```json
{
  "port": 8080,
  "tokenLifetimeHours": 24,
  "users": [
    {
      "username": "user-a",
      "passwordHash": "...",
      "uid": 1001,
      "home": "/home/user-a",
      "workspace": "/home/user-a/workspace",
      "opencodeUrl": "http://127.0.0.1:4096"
    }
  ]
}
```

This schema is this project's own format, not an OpenCode specification. It is defined during implementation; the fields above are the intended minimum.

The deployment documentation must explain how to:

- Set the application port and the host paths used for persistent storage.
- Add and remove application users, their Linux accounts, UIDs, homes, and server ports.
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

1. Add the account, password hash, UID, home, workspace, and server URL to `config/desk/config.json`.
2. Add the home bind mount to `compose.yaml`.
3. Run the provisioning step (a container start, or the entrypoint's provision command). It creates the locked Linux account, sets home and workspace permissions and ACLs, adds the default project, and generates the server password.
4. Install that user's OpenCode configuration and credentials as that Linux account.
5. Start or restart that user's `opencode serve` program in the supervisor.

Removing a user disables the application account and stops the server. The home is retained for backup; deleting it is a separate, explicit operator action.

OpenCode watches configuration files and reloads models, agents, commands, skills, MCP servers, and plugins when they change in place; a restart is not required. The application configuration is read at backend startup, so a change to it takes effect after the backend restarts. The managed policy is mounted read-only; a change to the host copy is visible in the container immediately, and a restart of the affected servers is the guaranteed way to apply it. A credential change takes effect after that user's server restarts.

Application accounts are provisioned by the administrator: no public registration, no password reset, no profile editing, and no self-service account changes. Linux accounts are invisible to browser users: no password, no login shell, no SSH, and no sudo.

Third-party skills, MCP servers, plugins, and LLM services are not bundled or maintained by this project. They are installed by the operator, and their behavior is their own.

## 4. Networking and HTTPS

- One application port, bound to the host loopback or a private interface, reached only through the reverse proxy.
- Each OpenCode server listens on loopback on its own port. The backend is its only client; no server port is published.
- The proxy terminates TLS; the application is unaware of the public hostname.
- The live event stream must not be buffered by the proxy, and the connection timeout must be generous enough for idle periods. This is a deployment requirement, not a user-facing setting.
- WebSocket is not required; the interface uses server-sent events over HTTP.

## 5. Backup, restore, upgrade

- **Backup** — stop the stack first (`docker compose stop`), then copy `config/`, `data/`, and `state/`, plus `cache/` and `logs/` if they are worth keeping. Each user's home is one directory, so its configuration, credentials, database, workspace, and Git history are copied together. Copying from a running container can catch a Git commit or a session write halfway; `SIGSTOP`-style pausing is not a consistent snapshot either. This is the only procedure this document guarantees.
- **Live backup, if downtime is unacceptable** — snapshot every persistent path at the same instant, not one after another: a single snapshot covering them, or a coordinated snapshot across the volumes, with `config/`, `data/`, and `state/` in the same set. Independent snapshots taken minutes apart will restore conversation records and project files from different points in time. Validate the snapshot and a test restore on the target storage before relying on it.
- **Restore** — restore the same directories to a deployment of the same application version, then start. The entrypoint reconciles Linux accounts and ownership; verify that each home belongs to the expected UID and that the workspace group and ACLs are intact. Conversation state and files come back together because each home is one unit. If they were captured at different times, treat the result as unverified: check that the latest conversations' files exist before handing it back to users.
- **Upgrade** — pull the new source, rebuild, and start. The entrypoint reuses existing Linux accounts, homes, UIDs, and databases. Configuration, credentials, conversations, files, and history are untouched; only the container is replaced. If the pinned OpenCode release changes, expect a configuration migration step and follow the release notes.
- **Rollback** — rebuild from the previous source revision. If OpenCode's own storage changed format, restore the pre-upgrade backup instead; do not mix a new home or database with an older release.

## 6. Deliverables

The repository will provide:

1. **Application source** — frontend, backend, and the native OpenCode integration.
2. **Dockerfile** — a reproducible definition of the application and its runtime environment, including the supervisor and account tools.
3. **Docker Compose configuration** — how to build, configure, and run it, including persistent storage and networking.
4. **Entrypoint and supervisor configuration** — per-user Linux accounts with fixed UIDs, home and workspace permissions, server passwords, and one server program per user.
5. **Configuration templates** — example application configuration, shared managed OpenCode policy, and personal home configuration.
6. **Automated tests** — application behavior, account provisioning, filesystem permissions, and OpenCode API compatibility with multiple servers.
7. **README** — the entry point for deployment, configuration, usage, and maintenance.

Not required: prebuilt images, a container registry, or separate installation scripts.

## 7. Completion

The initial release is complete when an administrator can clone the repository, configure the deployment, and start it with `docker compose up -d --build`; provision accounts; configure OpenCode; optionally install skills, MCP servers, and plugins; and give users a URL.

From there, users research, investigate, analyze, and produce documents without installing anything locally or touching the server terminal. Subsequent rebuilds and upgrades preserve configuration, credentials, conversations, project files, and local version history.

## 8. Assumptions and limits

- One Linux host with Docker and Compose; no orchestration, no horizontal scaling.
- A small number of trusted users. Accounts are provisioned by the administrator, not self-registered.
- The container starts as root once to create Linux accounts, set ownership and ACLs, and render supervisor configuration. The backend then runs as `desk`; each OpenCode server runs as its application user. No application process runs as root.
- Users are separated by Linux accounts, home permissions, and workspace permissions. The backend is trusted across all workspaces and cannot read the private directories inside a home.
- The backend never reads provider keys, OpenCode configuration, or the private directories inside a home. Only the user's own OpenCode process reads those.
- Document conversion runs as `desk` inside the container, reads workspaces through their group and ACLs, and treats every input as untrusted.
- Independent process startup, account provisioning, UID mapping, filesystem permissions, concurrent execution, and restart recovery are the first integration tests. They are not yet validated.
- The pinned OpenCode release is the boundary of supported behavior. A different release is unsupported until the compatibility list in [architecture §7](architecture.md) is re-checked.
