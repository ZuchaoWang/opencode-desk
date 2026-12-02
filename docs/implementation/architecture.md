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
    Browser["Web Browser<br/>Desktop / Mobile / PWA"]

    subgraph Docker["Docker Compose Deployment"]
        direction TB
        subgraph Desk["OpenCode Desk"]
            direction TB
            UI["Responsive Web Frontend"]
            Backend["Application Backend<br/>Authentication · Access Control<br/>File Management · Preview · Git"]
            UI <-->|HTTP / SSE| Backend
        end
        OC["OpenCode V2 Server<br/>One per user<br/>Agent Engine · Sessions · Events<br/>Subagents · Scheduled Tasks"]
        Backend <-->|Native V2 API / SSE| OC
    end

    subgraph Storage["Persistent Host Storage"]
        direction TB
        AppConfig["Application Configuration<br/>Accounts · Users · App Settings"]
        OCConfig["OpenCode Configuration<br/>Models · Agents · Skills · MCP · Plugins"]
        Keys["User Credentials<br/>Provider Keys, one set per user"]
        DB[("OpenCode Native Database")]
        Workspace["User Workspace<br/>(One per user)"]
        Project["Native OpenCode Project<br/>(Multiple per workspace)"]
        Data["Project Files · Local Git Repository"]
        Workspace --> Project --> Data
    end

    Browser <--> UI
    Backend -->|reads and writes| AppConfig
    Backend -->|provisions| OCConfig
    Backend -->|reads| Keys
    Backend -.->|keys at process start| OC
    Backend <--> Workspace
    OC -->|reads at start| OCConfig
    OC <--> DB
    OC <--> Workspace
    OC <--> External["LLM Providers / External Services"]
```

The backend is the only component that reaches OpenCode. Browsers see HTTP and one event stream; the native API and the OpenCode server stay behind the application boundary.

The backend is the only component that writes configuration. It reads and writes application configuration (accounts, users, settings) and provisions OpenCode configuration and per-user credentials as files. OpenCode reads those files when its process starts; it never sees application accounts or settings, and its own configuration API cannot replace this. OpenCode V2 exposes `GET /api/config` (read) and `PATCH /api/experimental/config`, which accepts only `shell`, so models, agents, skills, MCP servers, plugins, and provider keys can only be supplied as files or environment. The browser reaches none of it.

## 2. Components

### 2.1 Web interface

The product. Renders projects and conversations, the transcript, agent interactions, and the file workspace. Holds only view state: which conversation is open, panel sizes, transient input. It owns no durable data and survives a reload by reloading from the backend.

Its contract with the backend is a small HTTP API plus one live event stream per browser. It never talks to OpenCode directly.

### 2.2 Application backend

The only component with authority. Responsibilities:

- **Identity** — authenticate a predefined account, keep the user signed in, and resolve every request to a user.
- **Separation** — bind each request to that user's workspace, projects, conversations, and OpenCode server. Reject anything outside it.
- **Adaptation** — expose the small surface the interface needs, over OpenCode's native API. Shape native responses into what the UI renders and drop what it must not see.
- **Live updates** — hold the upstream event subscriptions, filter them per user, and fan them out to that user's connected browsers.
- **Files** — list, upload, download, rename, delete, and preview entries inside the user's project directories, never the project root, refusing traversal and symlink escapes.
- **Versioning** — commit each project at meaningful boundaries, serialized per project.
- **Credentials** — store each user's provider keys server-side and supply them to that user's OpenCode process.
- **Runtime** — start, health-check, and supervise the OpenCode servers it needs.

It is stateless with respect to conversations. Restarting it loses nothing but live connections, which clients re-establish.

### 2.3 OpenCode servers

The agent engine. Each process receives its configuration and provider credentials from the backend when it starts, then reads its configuration files, and owns its session storage and event stream. They are unmodified OpenCode V2 releases.

A single shared server is preferred for simplicity, but personal LLM credentials and per-user configuration cannot be isolated inside one process, so the design assumes **one OpenCode process per user**, started on demand. The trade-off is memory per active user; startup time, memory, and cross-process session listing are compatibility checks in §7.

OpenCode servers are never exposed to browsers. The backend is the only client.

### 2.4 Storage

Four kinds, all outside the container's disposable filesystem:

- **User workspaces** — project directories directly under one workspace root, each with its own Git repository; a project's name is its directory name.
- **Configuration** — application settings and predefined accounts, which only the backend reads, plus the OpenCode configuration that its servers read when they start.
- **Credentials** — one directory per user, restrictive permissions, never in the repository.
- **Preview cache** — derived artifacts, disposable, rebuilt on demand.

OpenCode's own session data lives under a persistent mount as well; it is the record of conversations.

## 3. State ownership

No state is stored twice. The rule for adding anything is that the owner below already fails to provide it.

| State | Owner | Persistence |
|---|---|---|
| Conversations, messages, tool activity, questions, permissions, subagents, scheduled tasks | OpenCode | OpenCode data directory, durable |
| Execution status of a turn | OpenCode | Durable in session records and events |
| Project files and deliverables | Filesystem | User workspace |
| Local version history | Git | `.git` inside each project |
| Accounts and application settings | Backend, from configuration files | Deployment config mount |
| OpenCode configuration | Backend writes, OpenCode reads at start | Deployment config mount |
| Personal LLM keys | Backend, from per-user credential files | Credentials mount, restrictive permissions |
| Preview artifacts | Backend | Preview cache, disposable |
| Live connection and subscriptions | Backend | Memory only |
| Open panel, open conversation, draft input | Browser | Memory, with the URL carrying the view |

Deliberate absences: no conversation database, no duplicate event log, no message queue outside OpenCode's inbox, no task scheduler, no file index.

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

The administrator writes a user's keys to that user's own credential file, which is supplied to that user's OpenCode process. A change takes effect for subsequent turns, which may mean restarting that user's process; conversation state is durable, so a restart does not lose history. No key is exposed to the browser.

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

The application provides user separation, not execution sandboxing.

- Every request is authorized server-side against ownership; the browser never supplies a path or session it is trusted with.
- Paths are resolved inside the user's workspace, with traversal and symlink escapes refused.
- Configuration and credential files are neither served nor previewable.
- Native responses are filtered before reaching the browser; some OpenCode endpoints return secret values, so no response is passed through unexamined.
- Agent-generated content is rendered safely, and document conversion is treated as untrusted input.
- Credential files are readable only by the service account.

Known limit: the workspace policy is enforced through OpenCode permission rules, not an operating-system sandbox. Agents of users who share an operating-system account and execution environment may still reach files outside their assigned workspace if a rule or tool path bypasses the policy. Isolation at that level requires separate accounts or containers, which this project does not provide.

## 7. Compatibility to validate

Before the architecture is final:

- Project identification, creation, and session association through locations.
- Project rename migration: canonical update, moving root and child sessions, stale project records, and scheduled tasks.
- Concurrent execution across independent projects.
- Startup time, memory, and session listing with one server process per user.
- Concurrent use of different provider keys, and per-user configuration inheritance.
- Credential precedence and reload behavior, including process restarts.
- Durable event replay and recovery of pending questions, pending messages, and retry state.
- Availability of tool name, status, and timing for the condensed tool rows.
- Subagent discovery, status, and control.
- Scheduled tasks scoped to a conversation.
- Interactive questions, permission enforcement, and mid-turn instructions through the native API.
- Path-based permission enforcement, including shell commands and symlinks.
- Execution continuing after the last client disconnects.
- What native responses expose that must be filtered.

## 8. Decisions

Each decision records what was chosen, what was rejected, and why. The dated list with project-level status is in [status](../project/status.md).

- **Native API only.** Rejected: terminal scraping (fragile, no state model), a subprocess wrapper per turn (no steering, no shared session), ACP (narrower surface than the web API, aimed at editors), direct database access (couples to internals). The HTTP API exposes execution control, interaction, and replay, which is exactly the surface this product needs.
- **OpenCode owns conversation state.** Rejected: a mirror database. A mirror doubles writes, needs conflict resolution, and would drift from the engine's notion of a turn.
- **One process per user.** Rejected: one shared process with credential switching, which cannot isolate keys or configuration between users. Accepted cost: memory per active user.
- **Git per project.** Rejected: snapshot archives (opaque, space-heavy) and no history (data loss after a bad agent action). Git gives inspectable, deduplicated history with no service to run.
- **Files as the exchange channel.** Rejected: chat attachments, which need their own storage, lifetime, and reference syntax, and duplicate what the project directory already does.
- **Single container.** Rejected: separate application and database containers. There is no database, and the only companion process is OpenCode, which belongs in the same image for version pinning.
- **Server-side configuration.** Rejected: a settings UI for providers, agents, skills, and permissions. It would grow without bound, expose privileged state, and duplicate OpenCode's own configuration.

## 9. Constraints and gotchas

- **Version drift.** OpenCode V2 moves quickly; experimental endpoints change. The release is pinned, and the compatibility list is re-checked when it moves.
- **Secrets in native responses.** Some native endpoints include secret values by design. Filtering is a correctness requirement, not a nicety.
- **Many browsers, one upstream.** Several tabs for one user must share the backend's subscription instead of opening their own upstream streams.
- **Restart cost.** A per-user process restart re-reads configuration and re-registers its model catalog; turns may take longer immediately after a change. History survives because OpenCode stores it durably, but a turn in flight at restart is not guaranteed to resume, so restarting during execution risks the turn, not only its latency.
- **Shared machine, shared agents.** Two users' agents may see each other's files if they run as the same operating-system user. The interface isolates views, not execution.
- **Git is infrastructure.** Commits must never surprise a user by appearing in their file tree, must never include credentials or caches, and must never be attempted while another commit in the same project is running.
