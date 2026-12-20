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
- **Project status** — report the project root's Git repository (branch, upstream, remote, uncommitted changes, latest commit) and the project's automations for the Status view, both read-only.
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
| Personal LLM keys | The user's OpenCode server, from its process environment | `~/.config/opencode/opencode-env`, applied by the supervisor at each server launch; OpenCode's own credential store in `~/.local/share/opencode` |
| Preview artifacts | Backend | `/tmp/opencode-desk/previews/user-<id>/`, disposable |
| An account's sockets and temporary files, as the tools its agent runs leave them | That user's OpenCode server, through its environment | `/run/user/<uid>/`, made by the supervisor at each launch, disposable |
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

The Status view's Git summary reads the same repository without writing. Only the repository at the project root is read, and Desk never fetches, so ahead and behind compare with the remote-tracking branch as it was last fetched. The summary runs its Git commands in a private repository as a snapshot does, with the project's configuration read as data only; a repository whose index cannot be read, is split, or is missing on a branch that has a commit, or whose configuration cannot be read, reports `unavailable` rather than a count.

What a snapshot does not record, and the limits it enforces:

- A directory that is itself a repository is not recorded; a gitlink the project's own Git recorded is committed as that Git left it. A nested repository whose `HEAD` advances therefore shows a permanent modification, and a gitlink replaced by a regular file is recorded as a deletion in one snapshot and as a file in the next.
- A split index cannot be snapshotted: Desk copies only `index`, so `git ls-files` fails and every snapshot of that project warns and writes nothing.
- A project with roughly more than 150,000 entries fails every snapshot, because the `ls-files --debug` output exceeds the 32 MiB read cap. A repository file above its cap fails the snapshot instead of being read: index 64 MiB, `info/exclude` 16 MiB, `packed-refs` 64 MiB, `HEAD` 4 KiB, a ref value 1 KiB.

### 4.4 Previews

The backend authorizes preview requests against the source project. It converts Office documents to PDF and caches the result by user, project, and file. A change in source modification time or size invalidates the cached conversion, and a file-change event refreshes an open preview. Supported files that need no conversion render in the browser. Downloads return the original file.

Video and audio files are fetched whole, as images are, and played by the browser's own player; a file the browser cannot decode shows a sentence instead and is downloaded from its row like any other file. An open media preview is not fetched again when another file of the project changes, so an agent's writes do not interrupt playback; it is fetched again when its own file changes or is replaced by an upload.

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
| Automations | Completion events that trigger Git snapshots; the project's list of automations for the Status view, read-only |

Out of bounds by design: terminal parsing, `opencode run` subprocesses, an agent client protocol adapter, direct reads or writes of OpenCode's internal storage, and patches to OpenCode.

Experimental endpoints are treated as version-dependent. Anything unvalidated is not presented to users as a guaranteed capability.

## 6. Security boundary

Users are separated by Linux accounts and workspace permissions; the permission policy is not a sandbox inside a user's own account.

- Every request is authorized server-side against ownership; the browser never supplies a path or session it is trusted with.
- Every privileged operation runs on a directory Desk opened itself. One opener (`openProject`) opens the workspace entry with `O_DIRECTORY | O_NOFOLLOW` — a link or any other non-directory there means no projects for a listing, a 404 for files and previews, and a 409 for a creation — and then opens the project entry without following a link below that descriptor; the handle pins the directory for the whole request. The file routes walk every component below the handle's descriptor — the last one included — and judge the descriptor the open produced by its real path: inside the project, and free of hidden entries unless the operation is a listing or a removal, where aliases are allowed as before. Every component is opened as a file is opened and the judgment, not the open, decides what an outside path is worth, so no route reveals the kind of an outside target `desk` can open (the limits bullet below states the open's own answers on every other target): a link that leaves the project answers 403 on every route whose open completes, whatever the target is, every path below it answers the same 403, and a link whose target cannot be reached — it is missing, the link dangles, it loops, or its name is too long for the filesystem — answers 404 on every route that opens the link. A path below a link to a file answers the link's 403 too, on preview included for a name preview would open; a name it would not open answers the route's 415 by its extension before any open. Rename and remove act on the link itself, whatever it points to. A socket at a file path and a segment longer than the filesystem's name limit answer 400 and 404 in Desk's words, never a raw error. A link that stays inside the project is followed, and reading a hidden entry through it answers 404. Because the descriptor, not the name, is what is used, an entry swapped mid-request cannot redirect a read, a write, a listing, or a removal to another directory. What a rename or a deletion during a request answers depends on where the pinned directory went: a folder renamed inside the project still passes the judgment — the judge is a prefix test on the handle's real path — and receives that request's write under its new name; a folder moved out of the project fails the judgment with 403, nothing lands, and no temporary file stays; a folder deleted under the request answers the request's 404, and nothing lands. A lookup that judges after the project directory itself was renamed away answers 403, because the produced real path no longer lies below the handle's. The Git snapshot opens the same way on every path into a project: the turn-end and browser-write hooks by project id, startup catch-up through the workspace descriptor, each project entry with `O_NOFOLLOW`, and the repository directory `O_NOFOLLOW` besides.
- `desk` can traverse each home and manage its workspace through the per-user group. Private home directories are inaccessible to `desk` and to other OpenCode accounts. See [filesystem permissions](deploy.md#22-filesystem-permissions).
- OpenCode configuration, credential files, and Git metadata are excluded from project file responses and previews.
- A per-server control password authenticates the backend to OpenCode. It is generated at container start, passed to the backend and server through their environments, and is separate from the user's login and from any LLM key.
- Native responses are filtered before reaching the browser; some OpenCode endpoints return secret values, so no response is passed through unexamined.
- Agent output is untrusted: it is rendered as Markdown with raw HTML disabled, an allowlist sanitizer, and URLs restricted to `http` and `https` (`mailto` for links only).
- Git and document conversion process project-controlled input. What is enforced and tested:
  - Both helpers run as `desk`, the backend's own account, through `backend/native/desk-confine.c` (built to `backend/dist/native/desk-confine`), a static program that installs a Linux Landlock ruleset and a seccomp filter before `exec`, so the program and everything it starts are confined to the paths and descriptors listed for it. Every filesystem right the kernel handles is mediated and granted only where listed; a rule on a file carries file rights only, because Landlock refuses directory rights on a file. A snapshot's Git gets `/usr`, `/lib`, `/lib64`, `/bin`, and `/sbin` (each only when it exists) as read-and-execute, the project as read-only through the descriptor Desk holds on its directory (`--ro-fd`; no rule names the project's path), the snapshot's private repository as read-write, `/dev/null` as read-write, and `/dev/urandom` and `/etc/localtime` read-only when they exist. A conversion's LibreOffice gets the same system directories, the conversion's private directory as read-write, `/dev/null` as read-write, `/dev/urandom`, `/etc/fonts`, `/var/cache/fontconfig`, `/etc/libreoffice`, and `/etc/localtime` read-only when they exist, and `/tmp` for creating and removing its office pipe and nothing else. The seccomp filter refuses `ptrace`, `process_vm_readv`, `process_vm_writev`, `pidfd_getfd`, `kcmp`, `io_uring`, `userfaultfd`, `bpf`, `perf_event_open`, `open_by_handle_at`, the key-management calls, and the namespace, mount, chroot, and module calls: the calls that reach another process's memory or descriptors without a path, io_uring, and the calls that need privileges are answered with `EPERM`. Where the ABI offers it, a helper cannot open or bind a TCP connection (ABI 4) and cannot signal a process outside its confinement or connect to an abstract Unix socket of one (ABI 6). The backend runs `desk-confine --selftest` before it listens: the selftest proves on the host, as `desk`, that a granted directory is writable, that a path outside the grants and `/proc/self/environ` are refused, that a TCP connection is refused, and that `process_vm_readv` is refused. When a check fails or the program is missing, the backend prints the reason and exits 1, and every helper call fails before it starts. There is no setting or environment variable that runs a helper unconfined.
  - Both helpers get an environment built from scratch and a private home.
  - A snapshot runs every Git command in a private repository directory created and removed for that snapshot: the fixed configuration, a `HEAD` that is never resolved, an empty `refs/`, a private object store, a byte copy of the project's index, and a copy of its `info/exclude`. The command names that directory as `--git-dir` and receives it as `GIT_DIR` and `GIT_COMMON_DIR`, with `GIT_INDEX_FILE` and `GIT_OBJECT_DIRECTORY` inside it; the project's own object store is named only as `GIT_ALTERNATE_OBJECT_DIRECTORIES`, so the parent commit is readable and Git writes nothing there. The allowed commands are `ls-files` (tag letters, modes, ids, stages, ctime, mtime, device, inode, size, and the untracked names), `hash-object -w --no-filters` (regular files through inherited descriptors, a symlink's target from stdin), `update-index` (forced removals, index information, and the stat refresh), `write-tree`, `commit-tree`, and one `rev-parse` for the parent's tree. No `init`, `update-ref`, `add`, or `commit` runs, and no command runs against the project's repository: its object store is named only as an alternate and its work tree only as `--work-tree`. No project-defined program runs: the private configuration carries no filter, hook, filesystem monitor, maintenance task, pager, editor, or signer, and the project's configuration, hooks, `commondir`, refs, and logs are never read by a command. The work tree's `.gitignore` and `.gitattributes` are read by name as regular files when Git applies their rules (a symlink at either is refused and treated as absent); the content selects ignore rules and built-in conversion only and is never returned. Content is stored byte for byte: `--no-filters` means no clean filter and no end-of-line conversion, and paths are bytes from Git's `-z` output to `lstat`, `readlink`, and the index input.
  - The Status view's Git summary reads the project root's repository the same way, without writing: `HEAD`, the upstream's remote-tracking ref, `config`, `index`, `info/exclude` and `shallow` are read through Desk's own descriptors, and four confined commands run in a private repository created and removed for that read — `config --file /proc/self/fd/<n> --no-includes` on the project's configuration file as data, `status --porcelain=v2 -z`, `log -1` and `rev-list --left-right --count`. The private repository's `HEAD` is the commit Desk read, so the commit shown, the ahead/behind counts and the changes belong to one commit. Only `core.filemode`, `core.symlinks`, `core.ignorecase`, `core.autocrlf`, `core.eol` and `core.precomposeunicode` are copied from the project's configuration into the private one, each checked against its legal values; includes stay off. No command runs against the project's repository as a repository, nothing is fetched, and a remote's address is rebuilt without its userinfo, query string or fragment before it leaves the backend. The summary's tests plant a filesystem monitor, a pager, a clean filter, a hooks path with a `post-index-change` hook and an `include.path`, and assert that no marker file exists afterwards, that the project's `.git` is byte for byte the same, and that the recorded command lines grant the project with exactly one `--ro-fd`.
  - Desk reads a project file through a descriptor chain: each component is opened with `O_NOFOLLOW` relative to a descriptor for the previous one, so a symlink at any component is refused, and a directory renamed after it was opened still receives the writes. A path that changes between Desk's own lookups is skipped for that snapshot (debug, never the path) and the next snapshot records it. `hash-object` receives the open descriptor as `/proc/self/fd/<n>`, so it never opens a project file by name: a tracked file swapped for a symlink to another user's file or to `/proc/<pid>/environ` is refused, and the outside content never becomes an object. A file that another process truncates and rewrites while Git hashes it can fail the hash. Git takes the size with one `stat` and, for a file of up to 32 KiB, reads exactly that many bytes: a truncation before the read comes up short, and Git exits 128. A larger file is mapped and read twice, once to hash it and once to write the object: a change during those reads exits 128 or kills Git with `SIGBUS`. In every case the same command runs again on the same descriptors, up to three attempts in all, so a snapshot still commits while a small file keeps changing. A file of more than 32 KiB that is rewritten every few milliseconds can fail all three attempts, because each attempt reads it for about as long as the interval between two writes; the snapshot then fails with one warning, like any failed Git step, and the next snapshot commits. The commit holds what the file held during one read, which can be half written.
  - Desk publishes the results through descriptor chains of its own, opened once on the repository directory: objects with `O_EXCL` and a rename, leaving an existing object as it is (the content is the same by construction); the index under `index.lock`, failing loudly when the user's own Git holds the lock; the branch under its lock, comparing the value used as the parent before writing (`HEAD` moved fails the snapshot); and one reflog line per updated ref, whose failure is logged at debug. A symlink at `objects`, a fan-out, `refs/heads`, or a reflog file is refused, and a descriptor chain refuses an empty, `.`, or `..` component, so a chain never climbs out of the directory it pins. The branch name comes from `HEAD`, which the owner writes: it is checked as bytes before any path is built from it, by Git's own rules for a reference name, as `git check-ref-format` applies them (a branch under `refs/heads/`, no empty component, no component beginning with `.`, no `..`, no control character or space, no component ending in `.lock`), so Desk accepts exactly the branch names Git could have written, and a crafted `HEAD` fails the snapshot instead of redirecting a write. A detached `HEAD` is rewritten in place, a packed branch is updated with a loose ref, and a new project's skeleton is created the same way. The project's `.git/config` is not read or rewritten.
  - The unchanged-file rule matches Git's: ctime and mtime to the nanosecond, device and inode in the index's 32 bits, size when it fits, and the racy rule. Skip-worktree and assume-unchanged entries are left exactly as the index has them; the executable bit is the owner's. The stat refresh fills the data the index writes leave at zero, so a snapshot after a snapshot hashes only what changed; a project whose files carry an end-of-line or encoding attribute may have entries the refresh leaves without stat data, which costs hashing, never correctness.
  - The tests plant a hook, a clean filter, a filesystem monitor, and a promisor configuration; race a writer that rewrites `.git/config` and `.gitattributes` during a snapshot; and plant a symlink at `.git/logs/HEAD`, at a `.git/objects` fan-out, and at `.git/refs/heads` (with and without `alternates`). A snapshot ends without the project's command and without a write into the other repository. The filter is defined and named everywhere at once — the project configuration, `.git/config.worktree`, `.git/info/attributes`, a global attributes file, and the work tree — and the refresh still fills the stat data without running it. Two race tests swap a tracked file, and separately its parent directory, for a symlink to an outside file and assert that the outside blob never appears in the project's objects. A hash Git refuses is made to exit 128, and separately to be killed by `SIGBUS`, once and then on every call: the snapshot commits on the second attempt, and after three it fails with one warning and the next snapshot commits. A writer that rewrites a tracked file every millisecond runs through a snapshot, and the snapshot commits. A file rewritten right before the stat refresh makes that refresh fail: the snapshot logs it and still commits the content it hashed, and the next snapshot commits the later change. A content change with the mtime restored is recorded (ctime), a skip-worktree entry whose file is absent is kept, a name that is not valid UTF-8 is recorded when it is added, modified, and deleted, and the descriptor chain is tested on its own (a symlink at each component, a renamed directory, a created component, invalid bytes). The publish tests cover object mode `0444`, a held index lock, a branch moved between the read and the write, a packed branch, a detached `HEAD`, the reflog line, and a user's `.git/config` surviving; a differential test lets `git check-ref-format` decide 45 branch names. The confinement program is tested on its own: its ABI, its selftest, the read/write/execute rights, a refused path outside the grants and another process's environment, the exit status 125 when a granted path does not exist, the socket rule, the seccomp `EPERM`, and the descriptor grant: a `--ro-fd` rule stays on the directory when its name is replaced by a symbolic link to another directory (a read and a listing through the old name are refused, the renamed directory still reads, and the by-name control reads the target), `--ro-fd` on a regular file, a closed number, or junk answers 125 and starts nothing, and the confined program inherits no descriptor. The recorded command lines show every snapshot command granting the project with exactly one `--ro-fd` whose descriptor is the project directory's own inode, `hash-object` reading its input descriptors ahead of the project descriptor, and no rule carrying the project's path. A snapshot whose branch names a commit that exists only in another project's object store through `objects/info/alternates` fails with the branch and reflog unchanged, while a project with the parent in its own store snapshots. The anchor is raced on both halves. In the file-route tests a loop in a second process swaps an entry inside the project, and separately a nested entry, for a link to a directory in another workspace while raw reads, listings, uploads, and removals run through the HTTP routes; the tests print how many requests met a swap and assert that every request got a Desk answer (never a raw error) and that nothing outside the project was read, written, or removed. The snapshot tests swap the project's own entry the same way and assert what publishes and what stays behind. A descriptor-count test runs a hundred requests of each route and an upload refused between its stage and its commit, and compares the process's open descriptors before and after. Startup catch-up with an entry it cannot open and an entry that is a link warns once per broken entry, by name, and still snapshots the rest.
  - A failed snapshot is best effort: the file operation or the turn still succeeds, and a warning records the step and the exit status, never a path.
  - A conversion runs `soffice --headless --norestore` on a copy in a private temporary directory, with a fresh profile per conversion that sets `DisableMacrosExecution=true` and the highest macro security level before LibreOffice starts. It writes the PDF beside that copy, and Desk moves it into the preview cache, so the helper never gets the cache directory. LibreOffice ships with "High" macro security for documents, and the image has no Java runtime; a live macro document could not be run headless, so the blocking of one was not observed. The profile is removed afterwards.
- Limits that remain:
  - `stat` is not mediated, so a helper can learn that a path exists without reading it.
  - A memory-safety fault in a helper runs confined to the project it processes, its own temporary directory, and the program files. It can no longer read another workspace, a private home, or service credentials.
  - Under `/tmp`, a conversion may create and remove sockets and so may remove, but not read, files `desk` owns there: cached previews, the temporary copies of other conversions, and the files of a snapshot's private repository while it is in flight (`/tmp/desk-git-private-*`, its index and objects). That is a lost preview or snapshot, not a disclosure.
  - A project whose object store depends on an `objects/info/alternates` entry outside the project cannot be snapshotted; the snapshot fails and is logged, and the branch and the reflog stay as they were.
  - An owner who removes the repository directory while a snapshot runs loses that snapshot.
  - The project's read grant is bound to the directory's inode: the rules carry the descriptor Desk holds on the project directory (`--ro-fd`), and the program adds the rule on that descriptor without opening a path. When the project is renamed and a symbolic link to another directory is planted at its old name, a read and a listing of the target through that name are refused, and nothing from the target is read, listed, or recorded. What the window still allows follows from `stat` being unmediated (the first bullet): Git resolves `--work-tree`, the working directory, `safe.directory`, and the alternate object store by name, so a command that runs while the name is a link meets the link's target. The snapshot was measured with the name swapped for a link thousands of times a second. A project with history fails and publishes nothing: at the parent lookup, where the parent commit is read from the object store by name, in every measured case. A project without history records no content from the target either, because file content is read only through Desk's descriptors. Its untracked listing that meets the link prints a warning, lists nothing, and exits 0, so the commit lacks the untracked files and no line is logged; the next snapshot with the name stable records them. Its stat refresh that meets the link exits 1 and writes no stat data, measured with a target file of the same size and mtime as the project's. A command whose working directory is the link's target cannot read it (`write-tree` exits 128), and that snapshot publishes nothing. Afterwards neither repository holds an object or stat data from the target, and the target is untouched.
  - A FIFO at a project file still blocks until the command's timeout.
  - A link that stays inside the project is followed and its target is served like any project entry (404 when it reaches a hidden entry). A workspace entry that is not a directory — the account can replace it with a regular file or a link — lists no projects. A project entry that is not a directory is not a project: its detail, its conversations, its files and its previews answer 404, and a creation with its name answers 409 "a project with this name already exists". The listing answers 200 all the same: the permanent project stays first in it, at 0 conversations while its own entry is the one that is not a directory, and any other project whose entry is not a directory leaves the listing entirely until the entry is a directory again, with catch-up warning about it by name at each start. Desk never repairs an entry behind the account's back.
  - A link that leaves the project answers 403 "the path leaves the project" while its target exists and `desk` can open it, on every route that opens the link and for every path below it, so nothing below a link tells anything about the target; a link whose target cannot be reached — it is missing, the link dangles, it loops, or its name is too long for the filesystem — answers 404 on the same routes. Rename and remove never open the link's target: they act on the link itself, whatever it points to, and answer success (200 for a rename, 204 for a removal). A few answers say a little more, all of them the open's own error before there is any descriptor to judge: on a listing, a target that exists but cannot be opened — or whose path passes through a folder that cannot — answers 403 "this folder is not accessible"; on a listing, a target path that passes through a file answers 400 "this path is not a folder", even when `desk` cannot open that file; and a socket answers 400 on raw and on a listing. In short, the answers tell whether a path outside the project exists, in any directory `desk` can traverse, and say nothing about a target `desk` can open beyond that. Nothing outside is read, listed, written, or removed.
  - LibreOffice hangs rather than fails when a path it needs is missing; the conversion's 60-second timeout ends it.
  - The backend does not start where Landlock is unavailable: a kernel before 5.13, the LSM disabled, or a container profile that blocks its three system calls (`landlock_create_ruleset`, `landlock_add_rule`, `landlock_restrict_self`). Docker's default seccomp and AppArmor profiles allow them, verified with Docker 29.1.3 on kernel 7.0.0.
  - The confinement program builds for x86_64 and aarch64 only.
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
- Per-turn diffs list changed files. The automation schema carries a project and an optional session; this release shows no task list of its own.
- Seeded rules allow reads across the workspace and deny writes outside the active project. An absolute in-project write still succeeds; sibling and outside writes fail with a permission error and no prompt; `~/.config` reads are denied while system paths stay readable; subagents inherit the rule. Shell commands and symlinks can still cross the boundary.

Endpoint-level facts verified on the same probe (2026-12-02, 2.4.3):

- Readiness is a non-empty `GET /api/model`. The endpoint answers `200` with `[]` for the first seconds after start, so the readiness check polls until the catalog has at least one entry.
- The project directory travels as a `location[directory]` deepObject query on session and message reads.
- The event filter takes repeated `types` parameters. `/api/event` is global: one subscription covers every project, and each event carries `data.sessionID` and `location.directory`, so Desk filters by directory itself.
- Session creation and prompting are idempotent on the client-supplied id.
- A turn ends with `session.execution.succeeded`, `session.execution.failed`, or `session.execution.interrupted`; no `session.idle` event was observed.
- `durable.seq` has gaps by design; Desk never relies on consecutive sequence numbers.
- `POST /api/session/:id/prompt` answers with the user's own inbox item, which Desk returns to the browser as the send receipt.
- A session's messages come in pages (verified on the deployed 2.4.3 on 2026-12-06): `GET /api/session/:id/message` answers 50 stored messages per page without `limit`, and a `limit` above 200 is refused with HTTP 400 `InvalidRequestError`. `order` is `asc` or `desc` and applies to the first page; the default is `desc`. The answer is `{ data, cursor: { previous, next } }`, and `cursor.next` stays a non-empty string even on the last page, so a read ends on a page with fewer messages than the limit and never on an empty cursor. A cursor is base64 and can contain `=`, `+`, and `/`; it travels through `URLSearchParams`, never through string joining. A `cursor` cannot be combined with `order` (HTTP 400 `InvalidCursorError`); after an oldest-first page it continues towards the newer messages. The page size counts every stored message kind, the kinds Desk drops (`model-switched`, `synthetic`, `system`, `location-switched`, `compaction`) included. Desk follows the cursor to the end; a conversation above 500 full pages fails to open instead of opening incomplete.

Reasoning-part facts of the same release, read on 2026-12-07 from the stored conversations of the deployment's two users (counts and field names only): a reasoning part is `{ type: "reasoning", text, native, time: { created, completed } }`. In 423 stored messages the parts of assistant messages were only `text`, `reasoning`, and `tool`, and each of the 204 finished reasoning parts carried `text` and both times. A reasoning part can precede the final text of a reply, not only a tool call. In the turn that was reported that day, the reasoning part was created 45 seconds after the prompt: while the model works before its first token, storage holds an assistant message with no part. Desk therefore subscribes to no reasoning event; a finished part reaches the page with the message snapshot that the next text, tool, or step boundary causes.

Text-part facts of the same release (2.4.3), read from the pinned server's own embedded source: `session.text.started` carries `{ sessionID, assistantMessageID, ordinal }`, `session.text.delta` carries `{ sessionID, assistantMessageID, ordinal, delta }`, and `session.text.ended` carries `{ sessionID, assistantMessageID, ordinal, text, native }`; started and ended are stored events and the delta is not. `ordinal` is the part's position among the message's text parts, counted from 0, and a message's text parts never overlap. The end event's `text` is the part's whole text. A part's text is buffered in the server and published as a piece at most every 100 ms, so a read taken while a part streams can answer with that part's stored text empty or behind the stream. On these facts the Desk hub keeps each streaming part's text in memory, only while a turn runs (not a store), and places it in every `message.updated` it sends for that message; [api.md](api.md#7-events) states the rule and the sync request that carries the copy to a page that opened mid-turn.

Automation facts of the same release, checked on 2026-12-20 on a throwaway server started from the deployed image (OpenCode 2.4.3), and with read-only calls on the deployed users' servers: `GET /api/experimental/automation?directory=` answers `200 { data: [] }` for a directory the server does not know and for a project without automations, so a project created in Desk shows no automations and never an unavailable feature. A record carries `id`, `name`, `projectID`, `sessionID`, `directory`, `trigger`, `tz`, `action`, `status`, `nextDueAt`, `runCount` and `time: { created, updated }`, plus `expires` when it has one; every time is a number of epoch milliseconds, and `expires`, `lastRunAt`, `lastOutcome`, `lastOutput` and `state` are absent while unset. Three records created on that server passed the backend's schema and mapped to the contract. A record that differs fails the request with 500 rather than being skipped; a server without the endpoint answers an empty list and `supported: false`.

Still to check on the pinned release:

- What a run of an automation leaves in its record. The list itself is verified, as the paragraph above says.
- Automatic retries, and what Stop does to them and to running subagents.
- Credential loading and reload, home and project configuration precedence, and effective provider, MCP, and plugin settings.
- Whether the session event log replays stored events, which the probe did not observe.
- Whether queued inbox messages survive a killed server. Stop preserves them; the crash case was not tested.
- The automation list behind the Status view. `GET /api/experimental/automation?directory=` and the record's shape, including its timestamps as epoch milliseconds, were read from the release's OpenAPI document and not from a live server. A record that differs from that shape fails the request with 500 rather than being skipped; a server without the endpoint answers an empty list and `supported: false`.

### 7.2 Packaged deployment, as verified

`scripts/test-deploy.sh` builds the image, starts the container the way `compose.yaml` does against a throwaway `config/` and `data/` tree, and runs its checks in the groups below, stopping at the first failure. It last ran green on this host on 2026-12-06: 114 of 114 checks, against the image that runs the deployment, built by `docker compose build` with a registry-mirror base image. The first real run found two defects in the env-file checks, which had only been read: the setup wrote into a home that already belonged to the account, and the checks read a server's `/proc/<pid>/environ` as root, which the container's capability set does not allow; a server's environment is now read as that server's own account.

- **First start.** The container starts on the fresh tree and the backend answers `/api/health`; the container log carries the backend's confinement line with the Landlock ABI.
- **Accounts, groups, and permissions.** `desk` (1000) and `user-01`/`user-02` (1001/1002) exist as configured, `workspace-<id>` groups carry the right members, accounts have no login shell, homes and private directories carry the specified modes, the workspace carries `2770` plus the access and default ACLs for `desk` and the group, the permanent project's repository exists, and both the user and `desk` can write in the workspace. The confinement selftest passes inside the container as `desk`.
- **OpenCode servers: ports and control passwords.** Each server answers only its own loopback port with its own password, rejects a wrong password and the other user's password, and runs under its own account; the backend runs as `desk`. A scan of every process's `/proc/<pid>/environ` and `cmdline` inside the container finds no password outside the supervisor's environment and each server's own.
- **The per-user provider env file.** Before the first start, user-02's home carries `.config/opencode/opencode-env`, owned by uid 1002 with mode `0600`, holding a marker, a dummy credential value, a quoted value, and an `OPENCODE_PASSWORD` attempt. The server's environment carries the marker and the quoted value without its quotes, and its `OPENCODE_PASSWORD` is still the supervisor's own; the log names the reserved attempt and never contains the dummy value. The image's `/opt/opencode-desk/docker/runtime.env` is read out of the image without starting it: every `KEY=VALUE` line of it reaches user-01's server environment, and the same-named variable user-02's env file sets reaches it with the file's value. Then a malformed file (a line that is no assignment): each launch names the file and the line number and never the line's text, the server follows the five-attempt give-up path, user-01's server is unaffected, and the line's text never reaches the log.
- **One runtime directory per account.** After the env-file groups: each account opens a browser with `playwright-cli` in its own server's environment, one after the other, on `about:blank`; both servers run with `/run/user/<uid>` as `XDG_RUNTIME_DIR` and `TMPDIR`; the directory belongs to its account alone and is no link; the other account and `desk` cannot look into it; and what one account leaves there the other cannot read. This is the regression check of a failure found on a staging copy with two accounts.
- **The backend API end to end.** Readiness per user through the backend (`/api/me`, polled until ready), `GET /` serving the built application, login for both users, project creation, an upload landing in the project directory, the upload's Git commit, the docx fixture converting to `application/pdf` (through the real LibreOffice confinement), a 2 MiB document uploading under the default limits and landing whole, and the second user's isolation from the first's project and files. After the first user writes a `pre-commit` hook, a clean filter, and an attributes file into the project's repository (all three writes succeed), an upload produces exactly one commit that carries the uploaded file, with neither marker run and the user's configuration left in place; the uploaded file's index entry carries stat data on the image's Git 2.39.5. A symlink planted at `.git/logs/HEAD` naming a sentinel in the user's home is not followed: the upload commits, the sentinel keeps its bytes, and the symlink is still there. Then a shell loop as the first user rewrites `.git/config` and `.gitattributes` and records each pass in a counter file while another upload runs; the check records that the loop was still running when the upload answered and that its counter advanced, and asserts the commit landed and the raced filter did not run.
- **An object store outside the project is refused.** A second project with its own commit is created by the first user, and that commit is verified readable by `desk` without confinement through an alternate. The project under test then gets an `objects/info/alternates` entry naming the second project's object store and a branch pointing at its commit; an upload is attempted, the snapshot fails (the failure is in the container log), and the branch and the commit count are unchanged. A control project's upload commits as always, so the refusal is the boundary's and not a general upload failure. Next to it, the confinement program itself runs as `desk` in the container: a `--ro-fd` grant on an opened directory stays with the directory after it is renamed and a symbolic link to another directory is planted at the old name (reading the secret and listing through the old name are refused, the renamed directory still reads), and a `--ro-fd` grant on an open regular file answers 125 and starts nothing.
- **The workspace anchor.** With the container's own accounts, the first user's account renames their workspace and plants a link to the second user's at the old name: the listing answers no projects, a raw read and an upload through the link answer 404, the second user's guard file in the link's target keeps its bytes, and restoring the entry restores the projects.
- **Recreate with the same homes.** The container is removed and started again on the same mounts: ownership, the repository, the uploaded files, and the exact Git commit count survive, and the first user's project is still listed.
- **A conflicting uid stops startup.** A `config.json` uid that collides with an existing account stops the container, and the log explains the conflict.

### 7.3 Facts the image run established

- **`docker compose build` needs Docker Hub for a `syntax` directive, whatever `BASE_IMAGE` is.** The first production build on this host, where Docker Hub is unreachable, stopped before its first layer on 2026-12-05: BuildKit resolves `# syntax=docker/dockerfile:1` against `registry-1.docker.io` at every build. The classic builder, which `docker build` still uses here, ignores the line, so every earlier image had built through it. The Dockerfile names no frontend now.
- **The first Office conversion is slower once per container.** A fresh container has no LibreOffice profile; the first conversion builds it. It took about 60 seconds on this host on 2026-12-03 with the file cache cold, and a few seconds on later runs with the cache warm (the deployment check's first container lived 14 seconds in all, conversion included). The deploy check polls for the PDF for exactly this reason.
- **Git may need a `safe.directory` exception scoped to the project**, because a repository can be owned by `desk` or by the user depending on who recreated it. The operator's rule is in [deploy §2.2](deploy.md#22-filesystem-permissions).
- **The packaged OpenCode binary is selected for the build host's platform and CPU features.** The operator's note is [deploy's portability note](deploy.md).
- **Landlock works unprivileged in the container.** The built image, as uid 1000 (`desk`), passes `desk-confine --selftest` with every check: a granted directory is writable, a path outside the grants and `/proc/self/environ` are refused, a TCP connection is refused, and `process_vm_readv` is refused. Docker's default seccomp and AppArmor profiles allow the three Landlock calls on this host (Docker 29.1.3, kernel 7.0.0).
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
