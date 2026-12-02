# Deployment

How the application is packaged, configured, and operated. One container, one Compose file, persistent host directories.

> **Status: specification.** None of the artifacts described here exist yet — no Dockerfile, no `compose.yaml`, no `templates/`. This document defines what implementation must produce and how an operator will run it once it does.

## 1. Deployment model

The preferred deployment is a single Linux server running Docker with Compose:

```mermaid
flowchart TD
  U["Browser"] -->|HTTPS| P["Reverse proxy"]
  P -->|HTTP, internal port| C["Container: OpenCode Desk"]
  C --> S["OpenCode server(s)"]
  S --> F["Host-mounted workspaces"]
```

- The container carries the whole application: frontend, backend, a pinned OpenCode V2 release, and the runtime dependencies.
- A reverse proxy in front terminates HTTPS. The container's port is not published to the internet.
- The OpenCode server inside the container is never exposed to browsers; only the backend reaches it.
- No prebuilt application image or project-specific registry is involved. The build still pulls its base image and system packages from public sources, or takes them from the Docker cache when the host already has them.

The deployment requires no external database, execution service, Open WebUI, or Open Terminal installation.

### 1.1 What the image will contain

- The frontend build and the application backend.
- A compatible, pinned OpenCode V2 release.
- Agent execution dependencies the pinned release needs, including a shell.
- Git, used for automatic local project version history.
- Document conversion dependencies for previews (LibreOffice for Office formats).
- Service initialization and lifecycle management.

### 1.2 Starting and stopping

Once the image exists, run these from the repository root, where `compose.yaml` will sit:

```bash
docker compose up -d --build
docker compose down
```

Startup prepares storage, verifies configuration, initializes the default project for each known user, then serves. Shutdown stops the application and its OpenCode servers.

Conversation history is durable in OpenCode's data directory across a restart. Whether a turn that was interrupted by a shutdown resumes, fails, or is reported as interrupted after the next start is not established yet; see [status](../project/status.md).

## 2. Persistent storage

Everything a user would miss must live outside the container's disposable filesystem:

- Application configuration and predefined user accounts.
- OpenCode configuration.
- Personal LLM credentials.
- User-installed skills, plugins, and MCP configuration.
- OpenCode conversation history and persistent state.
- User workspaces and project files.
- Local Git repositories and version history.

Rebuilding, replacing, or upgrading the container preserves all of it. Anything not on a mount is treated as disposable, including build output, temporary conversion work, and logs beyond the retention the operator chooses.

### 2.1 Directory layout

An example deployment, on the host:

```text
/opt/opencode-desk/
├── app/                  # cloned repository: compose.yaml, docker/, templates/
├── config/               # live configuration, copied from templates/
│   ├── app.json          # ports, paths, session settings
│   ├── users.json        # predefined accounts and password hashes
│   └── opencode.json     # shared OpenCode configuration
├── credentials/
│   └── <user>/           # per-user provider keys, restrictive permissions
├── state/
│   └── opencode/         # OpenCode data: session records, message history, its own config state
├── workspaces/
│   └── <user>/
│       ├── default/      # permanent default project, a Git repository
│       └── <project>/    # one directory, one Git repository
├── cache/
│   └── previews/         # derived, disposable
└── logs/
```

Rules that hold for the layout:

- Only `app/` is the Git checkout. `config/`, `credentials/`, `state/`, `workspaces/`, `cache/`, and `logs/` are live data, outside the repository and outside version control.
- The repository's `templates/` holds the example `app.json`, `users.json`, and `opencode.json`; an operator copies them into `config/` and edits the copies.
- `state/opencode/` holds what makes a conversation restorable: OpenCode's durable session records. It is part of every backup.
- A user's workspace root is never itself a Git repository; each project is one.
- A project directory is fixed once created. The application never renames or deletes it, and neither does the file browser expose those actions for the project root.
- `config/` and `credentials/` are never inside a workspace and are never served by the application.
- Identically named projects of different users are different directories.

## 3. Configuration and administration

Configuration is server-side, through files: the application reads its own configuration and provisions the OpenCode configuration and provider credentials that OpenCode reads when it starts. The application provides no administration or key-management interface.

The deployment documentation must explain how to:

- Set the application port and the host paths used for persistent storage.
- Add and remove user accounts.
- Change a user's login credentials.
- Configure LLM providers and the default model.
- Configure personal LLM API keys for a user.
- Install and configure skills.
- Install and configure MCP servers.
- Install and configure OpenCode plugins.
- Configure agents, permissions, compaction, and other native OpenCode settings.
- Extend the container with additional execution dependencies.
- Upgrade OpenCode and OpenCode Desk.
- Back up and restore persistent data.
- Put HTTPS in front of the application with an external reverse proxy.

Account provisioning and configuration are administrator actions: no public registration, no password reset, no profile editing, and no self-service account changes.

Third-party skills, MCP servers, plugins, and LLM services are not bundled or maintained by this project. They are installed by the operator, and their behavior is their own.

## 4. Networking and HTTPS

- One application port, bound to the host loopback or a private interface, reached only through the reverse proxy.
- The proxy terminates TLS; the application is unaware of the public hostname.
- The live event stream must not be buffered by the proxy, and the connection timeout must be generous enough for idle periods. This is a deployment requirement, not a user-facing setting.
- WebSocket is not required; the interface uses server-sent events over HTTP.

## 5. Backup, restore, upgrade

- **Backup** — stop the stack first (`docker compose stop`), then copy `config/`, `credentials/`, `state/`, `workspaces/`, and `cache/` if the preview cache is worth keeping. Copying from a running container can catch a Git commit or a session write halfway; `SIGSTOP`-style pausing is not a consistent snapshot either. This is the only procedure this document guarantees. Local Git history is part of the copy, not a substitute for it.
- **Live backup, if downtime is unacceptable** — snapshot every persistent path at the same instant, not one after another: a single snapshot covering them, or a coordinated snapshot across the volumes, with `state/` and `workspaces/` in the same set. Independent snapshots taken minutes apart will restore conversation records and project files from different points in time, which breaks the pairing described under *Restore*. Validate the snapshot and a test restore on the target storage before relying on it.
- **Restore** — restore the same directories to a deployment of the same application version, then start. Conversation state and files come back together because OpenCode's records and the workspaces are restored as one unit. If they were captured at different times, treat the result as unverified: check that the latest conversations' files exist before handing it back to users.
- **Upgrade** — pull the new source, rebuild, and start. Configuration, credentials, conversations, files, and history are untouched; only the container is replaced. If the pinned OpenCode release changes, expect a configuration migration step and follow the release notes.
- **Rollback** — rebuild from the previous source revision. If OpenCode's own storage changed format, restore the pre-upgrade backup instead; do not mix a new data directory with an older release.

## 6. Deliverables

The repository will provide:

1. **Application source** — frontend, backend, and the native OpenCode integration.
2. **Dockerfile** — a reproducible definition of the application and its runtime environment.
3. **Docker Compose configuration** — how to build, configure, and run it, including persistent storage and networking.
4. **Configuration templates** — example application, user account, and OpenCode configuration.
5. **Automated tests** — application behavior and OpenCode API compatibility.
6. **README** — the entry point for deployment, configuration, usage, and maintenance.

Not required: prebuilt images, a container registry, or separate installation scripts.

## 7. Completion

The initial release is complete when an administrator can clone the repository, configure the deployment, and start it with `docker compose up -d --build`; provision accounts; configure OpenCode; optionally install skills, MCP servers, and plugins; and give users a URL.

From there, users research, investigate, analyze, and produce documents without installing anything locally or touching the server terminal. Subsequent rebuilds and upgrades preserve configuration, credentials, conversations, project files, and local version history.

## 8. Assumptions and limits

- One Linux host with Docker and Compose; no orchestration, no horizontal scaling.
- A small number of trusted users. Accounts are provisioned by the administrator, not self-registered.
- User separation is at the application level. Containers are not per-user, so agents in the same container share an execution environment and may reach files outside their assigned workspace. Strict tenant isolation would need one container or operating-system account per user, which this project does not provide.
- Document conversion runs inside the container with the privileges of the service account and treats every input as untrusted.
- The pinned OpenCode release is the boundary of supported behavior. A different release is unsupported until the compatibility list in [architecture §7](architecture.md) is re-checked.
