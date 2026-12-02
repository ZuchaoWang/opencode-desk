# Architecture

The system outline: what its parts are, who owns which state, and how a request and an execution move through them. Deliberately high level. It does not define modules, endpoints, or algorithms; those come after OpenCode V2 compatibility is validated.

## 1. Summary

OpenCode Desk is a thin web application in front of one or more OpenCode servers.

It covers:

- The browser interface and its live connection to the backend.
- Authentication, ownership checks, and per-user separation.
- Adapter behavior between the browser and OpenCode's native API.
- Project files, previews, and local Git history.

It does not cover:

- Agent execution, model access, tool calling, or prompt construction. OpenCode owns these.
- Delegation to OpenCode's agent engine — OpenCode Desk uses it as it is, without additional system prompts or execution policies.
- Deployment internals. See [deploy.md](deploy.md).

```mermaid
flowchart TD
    Browser["Web Browser"]

    subgraph Docker["Docker Container"]
        subgraph Desk["OpenCode Desk"]
            UI["Web Frontend"]
            Backend["Application Backend<br/>desk"]
            UI <-->|HTTP / SSE| Backend
        end

        OC["OpenCode V2 Server<br/>One per user<br/>Separate Linux account"]
        Backend <-->|V2 API / SSE| OC
    end

    subgraph Storage["Persistent Storage"]
        AppConfig["Application Configuration<br/>/etc/opencode-desk/config.json"]
        Home["User Homes<br/>One per user, bind-mounted whole"]
        Workspace["Workspaces<br/>~/workspace"]
    end

    Browser <--> UI
    Backend -->|reads| AppConfig
    Backend <-->|workspace only| Workspace
    OC <-->|reads and writes| Home
    Home --> Workspace
    OC <--> External["LLM Providers / External Services"]
```

The backend is the only component that reaches OpenCode. Browsers see HTTP and one event stream; the native API and each user's server stay behind the application boundary.

| Part | Responsibility |
|---|---|
| Web frontend | User interface |
| Application backend | Authentication, access control, API routing, file management |
| OpenCode server | Native agent execution and session management |
| Linux accounts | One per application user, plus `desk` for the backend |
| Workspace groups | One per user; `desk` and that user are members |
| Application configuration | Accounts, uids, home and workspace paths, server URLs, server passwords |
| User homes | OpenCode configuration, credentials, database, and workspace |
| OpenCode configuration and credentials | Per-user home |
| User workspaces | Projects, files, and local Git repositories |
| OpenCode databases | One native database per user |
| External services | LLM providers and remote tools |

Configuration is split by reader:

| Configuration | Accessed by |
|---|---|
| User accounts and password hashes | Application backend |
| User-to-workspace and user-to-server mapping | Application backend |
| OpenCode server passwords | Application backend |
| LLM API keys | OpenCode |
| Model and agent configuration | OpenCode |
| Skills, MCP servers, and plugins | OpenCode |
| Permission rules and provider, MCP, and plugin definitions | OpenCode |

The container has N+1 unprivileged Linux accounts: `desk` for the web application, and one per application user. The `desk` account runs the backend. Each user account runs that user's `opencode serve` process. None has a password, a login shell, or sudo; users reach the system only through the web interface.

Each user's whole home is bind-mounted from the host and holds OpenCode configuration, credentials, state, database, and the `workspace/` directory. The home is `0711`, owned by the user: `desk` can traverse it to reach the workspace but cannot list it. `.config/`, `.local/`, and `.cache/` are `0700` and stay private. `workspace/` is `2770` with a per-user group such as `workspace-01`, whose members are `desk` and that user, plus default ACLs, so the backend can list, read, write, preview, and commit project files without access to the private directories. UIDs and GIDs are fixed in the application configuration and reused across rebuilds, so bind-mounted ownership survives container replacement.

The backend resolves every file path beneath `~/workspace`; it never reads `.config`, `.local`, or a credential file. A user's server hosts all of that user's projects and conversations. Each server has its own home, configuration, data, state, database, and port, and no database is shared.

Each server reads its own home configuration and credentials. The backend never reads them.

OpenCode configuration is files the operator places in each user's home. `~/.config/opencode` carries the permission rules, the provider, MCP, and plugin definitions and allowlists, the default model, agents, commands, and skills; a project may add its own `.opencode/` overrides. The operator seeds it from the deployment template, and afterward it belongs to the user. There is no central policy in the initial release, so a user who edits the file can change the rules. The policy constrains the agent, not the account owner; the deployment trusts its users.

Provider, MCP, and plugin definitions sit in the same per-user file as the allowlists that name them. The allowlists govern what the agent can add while it runs: provider IDs, configured MCP names, and unversioned plugin package names or absolute paths; plugin lists accumulate across files. They do not pin plugin versions or constrain what a provider package executes, and without a higher-priority managed file they do not bind a user who edits the configuration. OpenCode preserves nonconflicting settings across files, so effective provider, MCP, and plugin behavior is a validation item (§7). OpenCode V2 has no configuration write API for these settings (`GET /api/config` reads, and `PATCH /api/experimental/config` accepts only `shell`), and the browser reaches none of it.

## 2. Components

### 2.1 Web interface

The product. Renders projects and conversations, the transcript, agent interactions, and the file workspace. Holds view state and browser preferences: which conversation is open, panel sizes, transient input, the language, and the session token. It owns no durable server data and survives a reload by reloading from the backend.

Its contract with the backend is a small HTTP API plus one live event stream per browser. It never talks to OpenCode directly.

### 2.2 Application backend

The only component with authority. Responsibilities:

- **Identity** — authenticate a predefined account, keep the user signed in, and resolve every request to a user.
- **Separation** — bind each request to that user's workspace, projects, conversations, and OpenCode server. Reject anything outside it.
- **Adaptation** — expose the small surface the interface needs, over OpenCode's native API. Shape native responses into what the UI renders and drop what it must not see.
- **Live updates** — hold one upstream subscription per OpenCode server, filter events per user, and fan them out to that user's connected browsers.
- **Files** — list, upload, download, rename, delete, and preview entries inside the user's project directories, never the project root, refusing traversal and symlink escapes.
- **Versioning** — commit each project at meaningful boundaries, serialized per project, with each workspace marked safe for Git where ownership is shared.
- **Sessions** — issue and validate a signed session token with a fixed 24-hour lifetime; keep no server-side session store and no user preferences.
- **Routing** — map each user to that user's server port and authenticate with that server's control password. It does not start, stop, or supervise the servers.
- **Health** — check each server endpoint and report connection state; process lifecycle belongs to the container supervisor.

It runs as the `desk` service account. That account can traverse every home and read and write every `workspace/` through its membership in each per-user workspace group. It cannot read `.config/`, `.local/`, OpenCode configuration, or credentials. It holds no authority outside the workspace path.

It is stateless with respect to conversations and sessions. A restart drops live connections, which clients re-establish, and invalidates signed tokens, so users sign in again; it loses no conversation state.

### 2.3 OpenCode servers

The agent engine. One `opencode serve` process runs per user, started by the container supervisor at boot and kept running, not on demand. The supervisor starts each server as that user's Linux account, with `HOME` set to the user's bind-mounted home and the server's fixed port and control password in its environment. Each server has its own configuration, data, state, database, and port. It hosts all of that user's projects and conversations, and no database is shared with another server.

Do not use `opencode --standalone`, whose server ends with the client that started it; `opencode run`, which is a one-shot subprocess; or the native service manager, because the container supervisor owns process lifecycle. Servers listen on loopback only; the backend is their only client and authenticates with a per-server password.

All servers run continuously, so memory is spent per user whether or not that user is active. The alternative, starting a server on demand, adds a cold start to the first request and complicates supervision.

Each server reads its own home configuration, with project `.opencode/` overrides. Because there is no shared policy, two users can run different models, agents, skills, providers, MCP servers, plugins, and permissions. The operator seeds each home from the same template; divergence afterward is expected. Effective provider, MCP, and plugin behavior is a validation item.

Within that file, `permissions` is an ordered rule list and agent rules are appended last, so a user-defined agent can add rules. The `tool.use` policy denials are evaluated after permissions and saved approvals. They constrain the agent while the file says so.

Restart recovery is the supervisor's job. Conversation state is durable, but whether a turn in flight at restart resumes is a version-specific compatibility check, not an assumed behavior.

### 2.4 Storage

The persistent kinds, all outside the container's disposable filesystem:

- **User homes** — one whole home per user, bind-mounted from the host, holding OpenCode configuration, credentials, state, database, and `workspace/`. The home is traverse-only to `desk`; `.config/`, `.local/`, and `.cache/` are private to the user, and `workspace/` carries the group and ACL that let the backend manage files.
- **Workspaces** — `~/workspace/` holds project directories directly below it, each with its own Git repository; a project's name is its directory name. Each workspace has its own group, and `desk` is a member of every one.
- **Application configuration** — `/etc/opencode-desk/config.json`, bind-mounted read-only: application port and predefined accounts with their login name, internal `id`, UID, workspace GID, and server URL. The account `user-<id>`, group `workspace-<id>`, and their paths are derived. The `desk` account has fixed IDs in the image; only the per-user IDs are configured.
- **Server control passwords** — generated at container start, held in process environments, never written to disk.
- **Preview cache** — derived artifacts under `/tmp/opencode-desk/previews/`, separated by user, disposable and rebuilt on demand.

OpenCode's own session data lives in each user's home; it is the record of conversations. No database, configuration, credential store, or service state directory is shared between users.

## 3. State ownership

No state is stored twice. The rule for adding anything is that the owner below already fails to provide it.

| State | Owner | Persistence |
|---|---|---|
| Conversations, messages, tool activity, questions, permissions, subagents, scheduled tasks | OpenCode | Per-user database in the user's home |
| Execution status of a turn | OpenCode | Durable in session records and events |
| Project files and deliverables | Filesystem | User workspace |
| Local version history | Git | `.git` inside each project |
| Accounts, internal ids, uids, workspace gids, server URLs | Backend and entrypoint, from `/etc/opencode-desk/config.json` | Bind-mounted read-only |
| Server control passwords | Entrypoint generates; backend and servers hold | Process environment, container lifetime only |
| Permission rules and provider, MCP, and plugin definitions | Operator seeds; the user may change; OpenCode reads | `~/.config/opencode` in the user's home |
| Per-user OpenCode configuration | User or operator; OpenCode reads | `~/.config/opencode` in the user's home |
| Language and session token | Browser | `localStorage`, not durable server state |
| Personal LLM keys | OpenCode, from the user's own credential store | `~/.local/share/opencode` |
| Preview artifacts | Backend | `/tmp/opencode-desk/previews/user-<id>/`, disposable |
| Live connection and subscriptions | Backend | Memory only |
| Open panel, open conversation, draft input | Browser | Memory, with the URL carrying the view |

Deliberate absences: no conversation database, no duplicate event log, no message queue outside OpenCode's inbox, no task scheduler, no file index, no server-side session store, no per-user settings store, no credential handling in the backend, no shared OpenCode database, no process supervision in the backend.

## 4. Flows

### 4.1 Sending a message

The browser posts text to the backend. The backend resolves the user, the conversation, and therefore the project and OpenCode process, then delivers the message with OpenCode's steer delivery mode: the engine applies it at its next opportunity while a turn is running, or starts a turn when idle.

The interface presents one send action and never asks which path applies. Steering, queueing, and context compaction are runtime behavior with no interface. A message the agent has not taken yet is shown as pending but cannot be switched or cancelled; retries are reported from runtime state rather than started by the user. Once taken it becomes an ordinary user message in the transcript. Running state comes from OpenCode, not from a timer or from whether a browser is connected.

### 4.2 Live updates

The backend keeps one subscription per OpenCode process and forwards what belongs to each user. A browser that connects or reconnects replays from the last durable event it saw, then follows live, so a dropped connection costs no visible history.

Transient updates that OpenCode does not persist are not reconstructed; the interface falls back to the current runtime state — for example the running state and elapsed time of a turn.

### 4.3 Files and versioning

Uploads and edits land directly in the project directory. A file operation, the end of a turn, and the end of a scheduled task are the boundaries at which the project is committed, and only when something changed. Commits within one project are serialized so two boundaries cannot interleave.

Files are the only exchange channel: users reference them by relative path in ordinary messages, and agents read and write them with their normal tools.

### 4.4 Previews

A preview is produced on request from a project file and cached on the server. It is regenerated when the file's modification time or size differs from what was recorded when the preview was produced, and a preview open in the browser refreshes after a file-change event. Previews never modify the source and never replace the download.

### 4.5 Credentials

The administrator provisions a user's keys in that user's own credential store, or in a file the user's OpenCode configuration references, using that Linux account. The process loads them at startup; the backend never reads them. A change takes effect after that user's server restarts; conversation state is durable, so a restart does not lose history. No key is exposed to the browser.

### 4.6 Disconnection and recovery

Execution continues in OpenCode regardless of the browser. On return, the interface reloads the conversation, pending questions, pending messages, retry state, subagent state, scheduled tasks, and connection state from native records. Nothing in the browser is authoritative for what happened.

This is design intent that the compatibility work must confirm. Recovery after a browser disconnect relies on replay and is expected to work. After a server restart the interface re-reads the session and reports the outcome OpenCode recorded; if the turn did not finish, it says so and shows any runtime retry. It never claims or attempts resumption on its own. Whether OpenCode can resume an interrupted turn is a compatibility question, not a behavior the interface assumes.

## 5. Integration scope

OpenCode Desk uses a pinned OpenCode V2 release through its HTTP API and its server-sent event streams. Capability areas:

| Area | Purpose |
|---|---|
| Locations and projects | Project identity and execution scope |
| Sessions | Conversations |
| Messages | History |
| Prompt delivery | Messages and mid-turn instructions |
| Inbox | Pending and undelivered input |
| Execution control | Interrupt, resume, compaction |
| Events | Live updates |
| Session event logs | Replay and recovery after disconnection |
| Forms | Native agent questions |
| Permissions | Predefined operation policy |
| Subagents | Child session discovery and status |
| Automations | Scheduled task discovery and control |
| Configuration | Loading configuration and provider credentials |

Out of bounds by design: terminal parsing, `opencode run` subprocesses, an agent client protocol adapter, direct reads or writes of OpenCode's internal storage, and patches to OpenCode.

Experimental endpoints are treated as version-dependent. Anything unvalidated is not presented to users as a guaranteed capability.

## 6. Security boundary

Users are separated by Linux accounts and workspace permissions; the permission policy is not a sandbox inside a user's own account.

- Every request is authorized server-side against ownership; the browser never supplies a path or session it is trusted with.
- Paths are resolved inside the user's workspace, with traversal and symlink escapes refused.
- Each home is traverse-only (`0711`), so `desk` can reach `workspace/` without listing the home. `.config/`, `.local/`, and `.cache/` are `0700`, so the backend and other users cannot read configuration, credentials, or databases. `workspace/` is `2770` with its per-user group and default ACLs.
- Configuration and credential files are neither served nor previewable. The OpenCode configuration in a home is writable by that user and unreadable by the backend and other users.
- A per-server control password authenticates the backend to OpenCode. It is generated at container start, passed to the backend and server through their environments, and is separate from the user's login and from any LLM key.
- Native responses are filtered before reaching the browser; some OpenCode endpoints return secret values, so no response is passed through unexamined.
- Agent output is untrusted: it is rendered as Markdown with raw HTML disabled, an allowlist sanitizer, and URLs restricted to `http` and `https` (`mailto` for links only). Document conversion is treated as untrusted input in the same way.
- The application ships a Content Security Policy that forbids inline and remote script. It is a required control because the session token lives in `localStorage` and is sent as a bearer header: any script that runs on the origin can read it.

Known limit: inside a user's own account, the agent has that account's filesystem rights. The permission policy is what keeps it inside the project; a shell that bypasses the policy can reach that user's own home and workspace, including the permission file and credentials. It cannot reach another user's private directories or workspace, because those are separate Linux accounts and each workspace group excludes the other users. The backend is trusted across all workspaces by design, can traverse every home, and cannot read `.config/` or `.local/`. The container root and the host operator can read everything.

The permission rules and allowlists live in the user's own configuration. `tool.use` denials run after permissions and saved approvals while that file says so. A user who edits the file can change the rules; the policy constrains the agent, not the account owner. A shell that bypasses the policy can also change the file. OpenCode preserves nonconflicting settings from home and project files; a project `.opencode` can add provider model-level packages or other options, and a model-level package runs code. The agent can therefore change models, agents, commands, and skills, and add nonconflicting runtime options. The allowlists do not make the runtime safe. Validate the effective permission, provider, MCP, and plugin configuration on the pinned release before claiming enforcement.

## 7. Compatibility to validate

Before the architecture is final:

- Project identification, creation, and session association through locations.
- Project rename migration: canonical update, moving root and child sessions, stale project records, and scheduled tasks.
- Concurrent execution across independent projects.
- Boot time and memory with one persistent `opencode serve` per user, and session listing across servers.
- Whole-home bind mounts that preserve configuration, credentials, database, workspace, and local Git history across rebuilds.
- Multiple servers in one container, each under its own Linux account with separate home, configuration, data, state, database, and port.
- Fixed ports and per-server `OPENCODE_PASSWORD` authentication from the backend.
- Supervisor start, restart, and log handling for per-user servers, and backend behavior while a server is down.
- Entrypoint provisioning of Linux accounts with fixed UIDs and private directories inside each home, idempotent on restart and stable across container rebuilds.
- Home permissions (`0711` traverse, private `0700` directories), per-user workspace groups, and default ACLs, so the backend reads and writes workspace files without access to `.config/` or `.local/`, including Git safe.directory behavior.
- No shared database: sessions stay with the server that created them.
- Restart recovery of a turn in flight under the supervisor.
- Concurrent use of different provider keys, and per-user configuration inheritance.
- Credential loading and reload behavior from the per-user store, including process restarts, without backend access.
- Durable event replay and recovery of pending questions, pending messages, and retry state.
- Availability of tool name, status, and timing for the condensed tool rows.
- Subagent discovery, status, and control.
- Scheduled tasks scoped to a conversation.
- Interactive questions, permission enforcement, and mid-turn instructions through the native API.
- Path-based permission enforcement, including shell commands and symlinks.
- Discovery and precedence of `~/.config/opencode` and project `.opencode/` files, and what a project override can change.
- Permission rules seeded in per-user configuration, what the agent can change while a turn runs, and how a project override interacts with them.
- Effective provider, MCP, and plugin configuration when per-user or project files add nonconflicting settings, including model-level provider packages.
- Execution continuing after the last client disconnects.
- What native responses expose that must be filtered.

## 8. Decisions

Each decision records what was chosen, what was rejected, and why. The dated list with project-level status is in [status](../project/status.md).

- **Native API only.** Rejected: terminal scraping (fragile, no state model), a subprocess wrapper per turn (no steering, no shared session), ACP (narrower surface than the web API, aimed at editors), direct database access (couples to internals). The HTTP API exposes execution control, interaction, and replay, which is exactly the surface this product needs.
- **OpenCode owns conversation state.** Rejected: a mirror database. A mirror doubles writes, needs conflict resolution, and would drift from the engine's notion of a turn.
- **One Linux account and one persistent server per user, plus `desk` for the application.** Rejected: one shared process, and multiple processes under one account with separate homes, which gives weaker filesystem separation. Accepted cost: one idle server's memory per user and a fixed port per user.
- **Internal accounts are `user-<id>`, mapped from the login name.** Linux account names have charset and length limits that login names do not, and putting an email or display name into a path invites escaping and renaming problems. The config maps a public `username` to a stable `id`; the account `user-01`, group `workspace-01`, home `/home/user-01`, and workspace path are derived. Rejected: using the login name as the Linux name (constrains the login and couples a rename to ownership) and deriving the ID from array position (deleting a user renumbers the rest). IDs are never reused.
- **Git per project.** Rejected: snapshot archives (opaque, space-heavy) and no history (data loss after a bad agent action). Git gives inspectable, deduplicated history with no service to run.
- **Files as the exchange channel.** Rejected: chat attachments, which need their own storage, lifetime, and reference syntax, and duplicate what the project directory already does.
- **Foreground `opencode serve` under the container supervisor.** Rejected: `--standalone` (the server ends with its client), `opencode run` (one-shot, no shared session), the native service manager (competes with the container supervisor), and a shared database (two servers can resume each other's sessions).
- **Whole home per user, workspace shared by a per-user group and ACL.** Rejected: one shared `desk` workspace group (membership would grant every user's workspace to the same group) and a group-readable home (exposes configuration and keys). The home is traverse-only, private directories are `0700`, and only `workspace/` carries `workspace-<id>` with `desk` and that user as members.
- **Single container.** Rejected: separate application and database containers. There is no database, and the backend and one server per user belong in the same image so versions and Linux accounts are provisioned together.
- **Three host directories: `app/`, `config/`, `data/`.** Server control passwords are generated at container start, previews go to `/tmp`, and logs go to stdout and stderr. Rejected: persisted server passwords, a host preview cache, a host log volume, and a shared `/etc/opencode` policy. The cost of the last is that permission rules and allowlists are user-level and editable.
- **Server-side configuration, per user.** Rejected: a settings UI for providers, agents, skills, and permissions. It would grow without bound, expose privileged state, and duplicate OpenCode's own configuration.

## 9. Constraints and gotchas

- **Version drift.** OpenCode V2 moves quickly; experimental endpoints change. The release is pinned, and the compatibility list is re-checked when it moves.
- **Secrets in native responses.** Some native endpoints include secret values by design. Filtering is a correctness requirement, not a nicety.
- **Many browsers, one upstream.** Several tabs for one user must share the backend's subscription instead of opening their own upstream streams.
- **Restart cost.** A per-user process restart re-reads configuration and re-registers its model catalog; turns may take longer immediately after a change. History survives because OpenCode stores it durably, but a turn in flight at restart is not guaranteed to resume, so restarting during execution risks the turn, not only its latency.
- **Backend trust.** The backend can traverse every home and read every workspace by design; it must resolve every path beneath `~/workspace` and never open `.config/` or `.local/`. A bug that exposes one user's workspace to another is an authorization failure, not a sandbox escape.
- **UID stability.** Bind-mounted files carry numeric owners. Provision each account with the UID from the application configuration and reuse it on rebuild, or files become unreadable to their user.
- **No central policy.** A user can edit the permission rules and allowlists in their own configuration. The design relies on trusted users; it does not enforce a policy against the account owner.
- **Workspace group membership.** `desk` is in every `workspace-<id>` group by design. Adding a user means creating that group with a stable GID, adding both accounts, and applying the directory's group and default ACLs. A missing step shows up as permission denied, not as data loss.
- **Generated passwords.** Server control passwords exist only in process environments. A backend restart without restarting the servers loses them, so the supervisor restarts both together.
- **Git ownership.** Shared workspace ownership trips Git's safe.directory check; mark each workspace explicitly and keep file modes group-writable.
- **Git is infrastructure.** Commits must never surprise a user by appearing in their file tree, must never include credentials or caches, and must never be attempted while another commit in the same project is running.
