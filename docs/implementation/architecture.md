# Architecture

How the browser, backend, and per-user OpenCode servers work together. The application API contract follows once the [compatibility checks](#7-compatibility-to-validate) establish what the chosen OpenCode V2 release supports.

## 1. Summary

The backend authenticates browser users, routes requests to their OpenCode server, and manages project files, previews, and local Git history. OpenCode runs the agent and owns conversations, model access, and tool execution. Both run in one container; [Deployment](deploy.md) covers provisioning and operations.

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

Browsers connect only to the backend. The backend reads the application configuration and uses the authenticated account's stable internal ID to find its workspace and OpenCode endpoint. Each OpenCode server reads its own configuration and provider credentials from its home.

## 2. Components

### 2.1 Web interface

The [web interface](../project/ui_design.md) renders projects, conversations, and project files. The URL carries the current view. The browser keeps transient input in memory and stores the language and application session token in `localStorage`.

The browser uses the backend HTTP API and reads a live event stream with the same bearer authentication as other protected requests.

### 2.2 Application backend

The backend is responsible for:

- **Identity** — authenticate a predefined account, keep the user signed in, and resolve every request to a user.
- **Separation** — bind each request to that user's workspace, projects, conversations, and OpenCode server. Reject anything outside it.
- **Adaptation** — expose the small surface the interface needs, over OpenCode's native API. Shape native responses into what the UI renders and drop what it must not see.
- **Live updates** — share upstream subscriptions across a user's browsers and forward only the events those browsers may see.
- **Files** — list, upload, download, rename, delete, and preview entries inside the user's project directories, never the project root, refusing traversal and symlink escapes.
- **Versioning** — serialize automatic Git commits within each project.
- **Sessions** — issue and validate a signed session token with a fixed 24-hour lifetime; keep no server-side session store and no user preferences.
- **Routing** — map each user to that user's server port and authenticate with that server's control password. It does not start, stop, or supervise the servers.
- **Health** — check each server endpoint and report connection state; process lifecycle belongs to the container supervisor.

It runs as `desk`, a member of every `workspace-<id>` group. This lets it manage project files across all workspaces. Filesystem permissions protect private home directories; application authorization limits each browser user to their own workspace.

The backend stores no conversation data or browser sessions. See [Disconnection and recovery](#46-disconnection-and-recovery) for what happens when it restarts.

### 2.3 OpenCode servers

The supervisor starts one foreground [`opencode serve`](https://opencode.ai/docs/cli/web#standalone) process per user at container startup, under that user's Linux account. Each server has its own home, loopback port, and database and serves all of the user's projects and conversations. The backend authenticates with a per-server control password.

Servers remain running when users are idle. The supervisor restarts failed processes with bounded startup retries ([deployment](deploy.md#12-starting-and-stopping)). Restarting a server is expected; resuming the interrupted turn is not attempted. See [Disconnection and recovery](#46-disconnection-and-recovery).

### 2.4 Storage

The host provides two kinds of mounts: read-only application configuration and each user's whole home. The home contains the native database, configuration, credentials, and the workspace. Each project is a directory directly under that workspace and has its own Git repository. The [deployment layout](deploy.md#21-directory-layout) lists the host and container paths.

## 3. State ownership

Read durable state from its owner. Cache only derived or transient data.

| State | Owner | Persistence |
|---|---|---|
| Conversations, messages, tool activity, questions, subagents, scheduled tasks | OpenCode | Native records in each user's home |
| Execution status of a turn | OpenCode | Current state and native session records |
| Project files and deliverables | Filesystem | User workspace |
| Local version history | Git | `.git` inside each project |
| Application configuration and account mappings | Administrator; backend and entrypoint read | `/etc/opencode-desk/config.json`, bind-mounted read-only |
| Server control passwords | Entrypoint generates; backend receives the map, each server receives one password | Memory, container lifetime only |
| Per-user OpenCode configuration, including permission rules | Administrator seeds; OpenCode reads | `~/.config/opencode/` and project configuration |
| Language and session token | Browser | `localStorage`, not durable server state |
| Personal LLM keys | OpenCode, from the user's own credential store | `~/.local/share/opencode` |
| Preview artifacts | Backend | `/tmp/opencode-desk/previews/user-<id>/`, disposable |
| Live connection and subscriptions | Backend | Memory only |
| Open panel, open conversation, draft input | Browser | Memory, with the URL carrying the view |

OpenCode Desk adds no conversation database, event log, message queue, scheduler, file index, or server-side session store.

## 4. Flows

### 4.1 Sending a message

The browser posts text to the backend. The backend resolves the user, the conversation, and therefore the project and OpenCode process, then delivers the message with OpenCode's steer delivery mode: the engine applies it at its next opportunity while a turn is running, or starts a turn when idle.

The interface presents one Send action. A sent message joins the transcript when OpenCode delivers it to the agent. The interface does not list queued messages or automatic retries. Running state comes from OpenCode and is independent of browser connectivity.

For the first Send, creating the session and delivering the message are separate operations. OpenCode accepts a client-supplied session ID and message ID: repeating either returns the original item instead of creating a second one. Use those IDs so a retry cannot duplicate a session or a message, and keep the draft until the outcome is known. If Desk still cannot confirm delivery, say so.

Stop requests an interruption of the conversation's active turn. Report the outcome when OpenCode confirms it. A message that was pending when the turn stopped stays in the inbox and is delivered at the next turn. Verify what OpenCode does with retries and subagents; display subagent state.

### 4.2 Live updates

The backend keeps upstream subscriptions even when no browser is connected, so it can observe turn and scheduled-task completion. Browsers signed in as the same user share those subscriptions. One subscription covers every project location on the server.

The event stream is volatile: a slow consumer fails its stream, and events during a disconnect are missed. Recover from native records instead: messages, the idle message's outcome, pending forms, the inbox, and the active-session status. On the probed 2.4.3 release the experimental session log sent its sync marker but did not replay stored events; do not rely on replay until the pinned release is checked.

Transient updates that OpenCode does not persist are not reconstructed; the interface falls back to the current runtime state — for example the running state and elapsed time of a turn.

### 4.3 Files and versioning

Uploads and edits land directly in the project directory. Commit uncommitted project changes after an explicit file operation, when a turn ends (including a confirmed interruption), or when a scheduled task ends. Commits are serialized within a project. Writes can overlap, so a snapshot may include changes from several operations. The native per-turn diff lists the files a turn changed and can scope a commit when no writes overlapped.

When the backend starts or reconnects to OpenCode after an event gap, check for uncommitted project changes. Take one catch-up snapshot per changed project once it is idle. Files already written remain in the workspace; any intermediate snapshots that were missed cannot be reconstructed.

Files are the only exchange channel: users reference them by relative path in ordinary messages, and agents read and write them with their normal tools.

What a snapshot does not record, and the limits it enforces:

- A directory that is itself a repository is not recorded; a gitlink the project's own Git recorded is committed as that Git left it. A nested repository whose `HEAD` advances therefore shows a permanent modification, and a gitlink replaced by a regular file is recorded as a deletion in one snapshot and as a file in the next.
- A split index cannot be snapshotted: Desk copies only `index`, so `git ls-files` fails and every snapshot of that project warns and writes nothing.
- A project with roughly more than 150,000 entries fails every snapshot, because the `ls-files --debug` output exceeds the 32 MiB read cap. A repository file above its cap fails the snapshot instead of being read: index 64 MiB, `info/exclude` 16 MiB, `packed-refs` 64 MiB, `HEAD` 4 KiB, a ref value 1 KiB.

### 4.4 Previews

The backend authorizes preview requests against the source project. It converts Office documents to PDF and caches the result by user, project, and file. A change in source modification time or size invalidates the cached conversion, and a file-change event refreshes an open preview. Supported files that need no conversion render in the browser. Downloads return the original file.

### 4.5 Credentials

The administrator provisions the user's provider credentials in that user's home. OpenCode loads them; the backend does not read them. Credential reload behavior is a compatibility check.

### 4.6 Disconnection and recovery

- **Browser disconnect:** OpenCode keeps running. On reconnect, Desk reloads the transcript and available execution state, including pending questions, the active turn, and subagents. Desk reports browser connectivity separately from OpenCode availability.
- **Backend restart:** OpenCode keeps running. The backend generates a new token-signing key, so all users sign in again before reconnecting.
- **OpenCode server restart:** An active turn may be interrupted. Restarting the server is expected and supervised; resuming the turn is not attempted. Normal turns end with an idle record that carries `succeeded`, `failed`, or `interrupted`. After a killed server, 2.4.3 recorded no outcome and left the last assistant message incomplete, so Desk marks the turn interrupted and does not infer a result. Desk does not resend the prompt, because repeating it could repeat file changes or external calls. The user sends again when ready. Until the server answers again with its model catalog loaded, the conversation header reports it as unavailable and Send is not available.

## 5. Integration scope

OpenCode Desk will use a pinned OpenCode V2 release through its [HTTP API](https://opencode.ai/docs/api) and server-sent event streams. This table describes the integration scope to validate:

| Area | Purpose |
|---|---|
| Locations and projects | Project identity and execution scope |
| Sessions | Conversations |
| Messages | History |
| Prompt delivery | Messages and mid-turn instructions |
| Inbox | Pending and undelivered input |
| Execution control | Interrupt a turn |
| Events | Live updates |
| Session event logs | Experimental replay; not used for recovery until verified |
| Forms | Native agent questions |
| Permissions | Read the workspace, write the project; seeded rules and their limits |
| Subagents | Child session discovery and status |
| Automations | Completion events that trigger Git snapshots |

Out of bounds by design: terminal parsing, `opencode run` subprocesses, an agent client protocol adapter, direct reads or writes of OpenCode's internal storage, and patches to OpenCode.

Experimental endpoints are treated as version-dependent. Anything unvalidated is not presented to users as a guaranteed capability.

## 6. Security boundary

Users are separated by Linux accounts and workspace permissions; the permission policy is not a sandbox inside a user's own account.

- Every request is authorized server-side against ownership; the browser never supplies a path or session it is trusted with.
- Backend file operations resolve paths inside the authorized project directory, with traversal and symlink escapes refused.
- `desk` can traverse each home and manage its workspace through the per-user group. Private home directories are inaccessible to `desk` and to other OpenCode accounts. See [filesystem permissions](deploy.md#22-filesystem-permissions).
- OpenCode configuration, credential files, and Git metadata are excluded from project file responses and previews.
- A per-server control password authenticates the backend to OpenCode. It is generated at container start, passed to the backend and server through their environments, and is separate from the user's login and from any LLM key.
- Native responses are filtered before reaching the browser; some OpenCode endpoints return secret values, so no response is passed through unexamined.
- Agent output is untrusted: it is rendered as Markdown with raw HTML disabled, an allowlist sanitizer, and URLs restricted to `http` and `https` (`mailto` for links only).
- Git and document conversion process project-controlled input. What is enforced and tested:
  - Both helpers run as `desk`, the backend's own account, with an environment built from scratch and a private home.
  - A snapshot runs every Git command in a private repository directory created and removed for that snapshot: the fixed configuration, a `HEAD` that is never resolved, an empty `refs/`, a private object store, a byte copy of the project's index, and a copy of its `info/exclude`. The command names that directory as `--git-dir` and receives it as `GIT_DIR` and `GIT_COMMON_DIR`, with `GIT_INDEX_FILE` and `GIT_OBJECT_DIRECTORY` inside it; the project's own object store is named only as `GIT_ALTERNATE_OBJECT_DIRECTORIES`, so the parent commit is readable and Git writes nothing there. The allowed commands are `ls-files` (tag letters, modes, ids, stages, ctime, mtime, device, inode, size, and the untracked names), `hash-object -w --no-filters` (regular files through inherited descriptors, a symlink's target from stdin), `update-index` (forced removals, index information, and the stat refresh), `write-tree`, `commit-tree`, and one `rev-parse` for the parent's tree. No `init`, `update-ref`, `add`, or `commit` runs, and no command runs against the project's repository: its object store is named only as an alternate and its work tree only as `--work-tree`. No project-defined program runs: the private configuration carries no filter, hook, filesystem monitor, maintenance task, pager, editor, or signer, and the project's configuration, hooks, `commondir`, refs, and logs are never read by a command. The work tree's `.gitignore` and `.gitattributes` are read by name as regular files when Git applies their rules (a symlink at either is refused and treated as absent); the content selects ignore rules and built-in conversion only and is never returned. Content is stored byte for byte: `--no-filters` means no clean filter and no end-of-line conversion, and paths are bytes from Git's `-z` output to `lstat`, `readlink`, and the index input.
  - Desk reads a project file through a descriptor chain: each component is opened with `O_NOFOLLOW` relative to a descriptor for the previous one, so a symlink at any component is refused, and a directory renamed after it was opened still receives the writes. A path that changes between Desk's own lookups is skipped for that snapshot (debug, never the path) and the next snapshot records it. `hash-object` receives the open descriptor as `/proc/self/fd/<n>`, so it never opens a project file by name: a tracked file swapped for a symlink to another user's file or to `/proc/<pid>/environ` is refused, and the outside content never becomes an object.
  - Desk publishes the results through descriptor chains of its own, opened once on the repository directory: objects with `O_EXCL` and a rename, leaving an existing object as it is (the content is the same by construction); the index under `index.lock`, failing loudly when the user's own Git holds the lock; the branch under its lock, comparing the value used as the parent before writing (`HEAD` moved fails the snapshot); and one reflog line per updated ref, whose failure is logged at debug. A symlink at `objects`, a fan-out, `refs/heads`, or a reflog file is refused, and a descriptor chain refuses an empty, `.`, or `..` component, so a chain never climbs out of the directory it pins. The branch name comes from `HEAD`, which the owner writes: it is checked as bytes before any path is built from it, by Git's own rules for a reference name, as `git check-ref-format` applies them (a branch under `refs/heads/`, no empty component, no component beginning with `.`, no `..`, no control character or space, no component ending in `.lock`), so Desk accepts exactly the branch names Git could have written, and a crafted `HEAD` fails the snapshot instead of redirecting a write. A detached `HEAD` is rewritten in place, a packed branch is updated with a loose ref, and a new project's skeleton is created the same way. The project's `.git/config` is not read or rewritten.
  - The unchanged-file rule matches Git's: ctime and mtime to the nanosecond, device and inode in the index's 32 bits, size when it fits, and the racy rule. Skip-worktree and assume-unchanged entries are left exactly as the index has them; the executable bit is the owner's. The stat refresh fills the data the index writes leave at zero, so a snapshot after a snapshot hashes only what changed; a project whose files carry an end-of-line or encoding attribute may have entries the refresh leaves without stat data, which costs hashing, never correctness.
  - The tests plant a hook, a clean filter, a filesystem monitor, and a promisor configuration; race a writer that rewrites `.git/config` and `.gitattributes` during a snapshot; and plant a symlink at `.git/logs/HEAD`, at a `.git/objects` fan-out, and at `.git/refs/heads` (with and without `alternates`). A snapshot ends without the project's command and without a write into the other repository. The filter is defined and named everywhere at once — the project configuration, `.git/config.worktree`, `.git/info/attributes`, a global attributes file, and the work tree — and the refresh still fills the stat data without running it. Two race tests swap a tracked file, and separately its parent directory, for a symlink to an outside file and assert that the outside blob never appears in the project's objects. A content change with the mtime restored is recorded (ctime), a skip-worktree entry whose file is absent is kept, a name that is not valid UTF-8 is recorded when it is added, modified, and deleted, and the descriptor chain is tested on its own (a symlink at each component, a renamed directory, a created component, invalid bytes). The publish tests cover object mode `0444`, a held index lock, a branch moved between the read and the write, a packed branch, a detached `HEAD`, the reflog line, and a user's `.git/config` surviving; a differential test lets `git check-ref-format` decide 45 branch names.
  - A failed snapshot is best effort: the file operation or the turn still succeeds, and a warning records the step and the exit status, never a path.
  - A conversion runs `soffice --headless --norestore` on a copy in a private temporary directory, with a fresh profile per conversion that sets `DisableMacrosExecution=true` and the highest macro security level before LibreOffice starts. LibreOffice ships with "High" macro security for documents, and the image has no Java runtime; a live macro document could not be run headless, so the blocking of one was not observed. The profile is removed afterwards.
- What is not enforced: there is no operating-system sandbox. A helper is not confined to the project directory. Both run with `desk`'s access: every workspace (not the private homes), and the service credentials that `desk` can read in the backend's own process environment. Git parses the project's index (a copy) and, through the alternate, reads the project's object store: both are project-controlled bytes, and a memory-safety fault there runs with that access. A project's `objects/info/alternates` (read recursively by Git) can redirect object *reads* to another store the account can read; no object content leaves the snapshot. A FIFO at a `.gitignore` or a project file blocks until the command's timeout. Git's stat refresh and `ls-files --others` read a racy project file and the work tree's `.gitignore` and `.gitattributes` by name under the private configuration; the read is of a regular file (a symlink is refused and treated as absent), no filter can be defined there, and the bytes only decide whether an entry is up to date or which ignore and built-in conversion rules apply. An owner who removes the repository directory while a snapshot runs loses that snapshot. LibreOffice's setting is enforced, not its effect: it ships with "High" macro security and the image has no Java runtime, and a live macro document could not be run headless. Accepted for trusted users, because the container offers an unprivileged process no sandbox primitive. To close it, run the helpers under the project owner's account through the supervisor, or under a Landlock or seccomp sandbox where the host allows one.
- The application ships a Content Security Policy that forbids inline and remote script. It is a required control because the session token lives in `localStorage` and is sent as a bearer header: any script that runs on the origin can read it.

An agent runs with its user's filesystem permissions. The [seeded rules](deploy.md#3-configuration-and-administration) allow reads and tool execution across the user's workspace, including other projects, and allow writes only inside the conversation's project. Paths inside the project are matched relative to it, so the edit deny on `/*` blocks writes outside without blocking the project. Reads of the private home outside the workspace are denied; system paths stay readable. The rules are per-user configuration and that account can edit them.

The boundary is tool policy, not a sandbox. A shell command runs with the account's authority, and a symlink inside the project can point outside it; both can write where an edit rule would deny a file tool. The browser never shows an approval prompt, so seeded rules replace anything OpenCode would otherwise ask. Provider packages, plugins, and local MCP servers can also run code under that account. Linux permissions still separate other users' private data and workspaces. The backend is trusted across workspaces.

## 7. Compatibility to validate

Record the exact candidate OpenCode V2 version and its OpenAPI document. Check the native integration on a disposable two-server setup before defining the Desk API. Verify the packaged deployment separately against the same release.

### 7.1 Native integration

Probed on 2026-12-02 with OpenCode 2.4.3: two isolated servers, each its own home, configuration, database, password, and port.

Verified:

- Sessions bind to a requested project directory and survive that server's restart. Sessions and passwords do not cross servers.
- One event subscription covers sessions in every project on a server. Execution continues and history is complete with no subscriber; the stream itself is volatile and does not replay.
- A turn reports execution events, and its idle record carries the outcome. Stop interrupts the turn and records `interrupted`. A pending steered message survives Stop and is delivered at the next turn.
- Agent questions arrive as forms with typed fields; replying resumes the turn. Tool rows carry name, status, and timestamps. A session's title is generated from its first message, and title search matches titles.
- Session creation and prompting are idempotent for a client-supplied ID. An uncertain first Send can be retried without a duplicate.
- Child sessions carry the parent ID, so subagents can be listed; they also appear in the plain session list and must be filtered out of conversation lists.
- Per-turn diffs list changed files. The automation schema carries a project and an optional session; this release does not show a task list.
- Seeded rules allow reads across the workspace and deny writes outside the active project. An absolute in-project write still succeeds; sibling and outside writes fail with a permission error and no prompt; `~/.config` reads are denied while system paths stay readable; subagents inherit the rule. Shell commands and symlinks can still cross the boundary.

Endpoint-level facts verified on the same probe (2026-12-02, 2.4.3):

- Readiness is a non-empty `GET /api/model`. The endpoint answers `200` with `[]` for the first seconds after start, so the readiness check polls until the catalog has at least one entry.
- The project directory travels as a `location[directory]` deepObject query on session and message reads.
- The event filter takes repeated `types` parameters. `/api/event` is global: one subscription covers every project, and each event carries `data.sessionID` and `location.directory`, so Desk filters by directory itself.
- Session creation and prompting are idempotent on the client-supplied id.
- A turn ends with `session.execution.succeeded`, `session.execution.failed`, or `session.execution.interrupted`; no `session.idle` event was observed.
- `durable.seq` has gaps by design; Desk never relies on consecutive sequence numbers.
- `POST /api/session/:id/prompt` answers with the user's own inbox item, which Desk returns to the browser as the send receipt.

Still to check on the pinned release:

- Automatic retries, and what Stop does to them and to running subagents.
- Credential loading and reload, home and project configuration precedence, and effective provider, MCP, and plugin settings.
- Whether the session event log replays stored events, which the probe did not observe.
- Whether queued inbox messages survive a killed server. Stop preserves them; the crash case was not tested.

### 7.2 Packaged deployment, as verified

`scripts/test-deploy.sh` builds the image, starts the container the way `compose.yaml` does against a throwaway `config/` and `data/` tree, and runs its checks in the groups below, stopping at the first failure. It last ran green on this host on 2026-12-03: 70 of 70 checks.

- **First start.** The container starts on the fresh tree and the backend answers `/api/health`.
- **Accounts, groups, and permissions.** `desk` (1000) and `user-01`/`user-02` (1001/1002) exist as configured, `workspace-<id>` groups carry the right members, accounts have no login shell, homes and private directories carry the specified modes, the workspace carries `2770` plus the access and default ACLs for `desk` and the group, the permanent project's repository exists, and both the user and `desk` can write in the workspace.
- **OpenCode servers: ports and control passwords.** Each server answers only its own loopback port with its own password, rejects a wrong password and the other user's password, and runs under its own account; the backend runs as `desk`. A scan of every process's `/proc/<pid>/environ` and `cmdline` inside the container finds no password outside the supervisor's environment and each server's own.
- **The backend API end to end.** Readiness per user through the backend (`/api/me`, polled until ready), `GET /` serving the built application, login for both users, project creation, an upload landing in the project directory, the upload's Git commit, the docx fixture converting to `application/pdf`, a 2 MiB document uploading under the default limits and landing whole, and the second user's isolation from the first's project and files. After the first user writes a `pre-commit` hook, a clean filter, and an attributes file into the project's repository (all three writes succeed), an upload produces exactly one commit that carries the uploaded file, with neither marker run and the user's configuration left in place; the uploaded file's index entry carries stat data on the image's Git 2.39.5. A symlink planted at `.git/logs/HEAD` naming a sentinel in the user's home is not followed: the upload commits, the sentinel keeps its bytes, and the symlink is still there. Then a shell loop as the first user rewrites `.git/config` and `.gitattributes` and records each pass in a counter file while another upload runs; the check records that the loop was still running when the upload answered and that its counter advanced, and asserts the commit landed and the raced filter did not run.
- **Recreate with the same homes.** The container is removed and started again on the same mounts: ownership, the repository, the uploaded files, and the exact Git commit count survive, and the first user's project is still listed.
- **A conflicting uid stops startup.** A `config.json` uid that collides with an existing account stops the container, and the log explains the conflict.

### 7.3 Facts the image run established

- **The first Office conversion is slower once per container.** A fresh container has no LibreOffice profile; the first conversion builds it. It took about 60 seconds on this host on 2026-12-03 with the file cache cold, and a few seconds on later runs with the cache warm (the deployment check's first container lived 14 seconds in all, conversion included). The deploy check polls for the PDF for exactly this reason.
- **Git may need a `safe.directory` exception scoped to the project**, because a repository can be owned by `desk` or by the user depending on who recreated it. The operator's rule is in [deploy §2.2](deploy.md#22-filesystem-permissions).
- **The packaged OpenCode binary is selected for the build host's platform and CPU features.** The operator's note is [deploy's portability note](deploy.md).
- **LibreOffice ships with "High" macro security, and the image has no Java runtime.** Read from the image's `/usr/lib/libreoffice/share/registry/main.xcd` on 2026-12-03 (LibreOffice 7.4.7.2): `MacroSecurityLevel=2` (High), `DisableMacrosExecution=false`, `CheckDocumentEvents=true`, and `AllowedDocumentEventURLs` empty. Each conversion starts a fresh profile that sets `DisableMacrosExecution=true` and level `3`; LibreOffice keeps both values when it rewrites that profile during the conversion.
- **One idle OpenCode server holds roughly 300 MB resident on this host**, measured during the packaged probe — the per-user cost of the one-server-per-user decision in §8.

## 8. Decisions

Each decision records what was chosen, what was rejected, and why. The dated list with project-level status is in [status](../project/status.md).

- **Native API only.** Rejected: terminal scraping (fragile, no state model), a subprocess wrapper per turn (no steering, no shared session), ACP (narrower surface than the web API, aimed at editors), direct database access (couples to internals). The HTTP API exposes execution control, interaction, and the native records Desk uses for recovery.
- **OpenCode owns conversation state.** Rejected: a mirror database. A mirror doubles writes, needs conflict resolution, and would drift from the engine's notion of a turn.
- **One Linux account and one persistent server per user, plus `desk` for the application.** Rejected: one shared process, and multiple processes under one account with separate homes, which gives weaker filesystem separation. Accepted cost: one idle server's memory per user and a fixed port per user.
- **Internal accounts are `user-<id>`, mapped from the login name.** Linux account names have charset and length limits that login names do not, and putting an email or display name into a path invites escaping and renaming problems. The config maps a public `username` to a stable `id`; the account `user-01`, group `workspace-01`, home `/home/user-01`, and workspace path are derived. Rejected: using the login name as the Linux name (constrains the login and couples a rename to ownership) and deriving the ID from array position (deleting a user renumbers the rest). IDs are never reused.
- **Git per project.** Rejected: snapshot archives (opaque, space-heavy) and no history (data loss after a bad agent action). Git gives inspectable, deduplicated history with no service to run.
- **Files as the exchange channel.** Rejected: chat attachments, which need their own storage, lifetime, and reference syntax, and duplicate what the project directory already does.
- **Foreground `opencode serve` under the container supervisor.** The supervisor owns process lifecycle. OpenCode's shared service and client-started private servers are unnecessary for this deployment.
- **Whole home per user, workspace shared by a per-user group and ACL.** Rejected: one shared `desk` workspace group (membership would grant every user's workspace to the same group) and a group-readable home (exposes configuration and keys). The home is traverse-only, private directories are `0700`, and only `workspace/` carries `workspace-<id>` with `desk` and that user as members.
- **Single container.** Package the backend and OpenCode together so their versions and Linux accounts are provisioned together. OpenCode keeps a native database in each user's home.
- **Three host directories: `app/`, `config/`, `data/`.** Server control passwords are generated at container start, previews go to `/tmp`, and logs go to stdout and stderr. Rejected: persisted server passwords, a host preview cache, a host log volume, and a shared `/etc/opencode` policy. The cost of the last is that permission rules and allowlists are user-level and editable.
- **Server-side configuration, per user.** Rejected: a settings UI for providers, agents, skills, and permissions. It would grow without bound, expose privileged state, and duplicate OpenCode's own configuration.

## 9. Constraints and gotchas

- **Version drift.** Repeat the compatibility checks when the OpenCode pin changes, especially for experimental endpoints.
- **Restart scope.** A supervisor-managed backend or OpenCode restart reuses the control passwords for that container start. A backend restart still invalidates the application session tokens; an OpenCode restart can interrupt a turn.
- **Git ownership.** Use project-specific `safe.directory` exceptions if Git requires them. Keep credentials and caches out of automatic commits.
