# Desk API

The HTTP API between the browser and the OpenCode Desk backend. Every payload is defined once, as a zod schema in [`shared/src/contract.ts`](../../shared/src/contract.ts); this page is the readable companion. The browser never talks to OpenCode directly and never receives a native OpenCode response: the backend shapes what the interface needs and drops everything else.

## 1. Conventions

- Base path is `api/` relative to the document, so the build mounts under any URL prefix.
- Every route except `POST /api/auth/login` and `GET /api/health` requires `Authorization: Bearer <token>`. The token is HMAC-signed with a key generated at process start and lives 30 days; there is no server-side session store.
- Errors are JSON: `{ "error": "<code>", "message": "<sentence>" }`. The code is stable and the frontend switches on it; the message is safe to show and never contains a secret or a stack trace.

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_request` | The body or query failed validation |
| 401 | `unauthorized` | Missing, expired, or invalid token, or wrong login |
| 403 | `forbidden` | The path resolves outside the project or into Git metadata, or the folder holding the entry cannot be changed by the Desk account |
| 404 | `not_found` | Unknown or inaccessible project, conversation, file, or form |
| 409 | `conflict` | A project or file with that name already exists, an entry kept changing while it was being removed, or the workspace is not a folder so no project can be created |
| 413 | `too_large` | A file exceeded `maxUploadBytes`, or a request exceeded its file count or total size |
| 415 | `unsupported` | The file has no preview |
| 422 | `conversion_failed` | Office to PDF conversion failed |
| 429 | `too_many_requests` | Too many failed logins |
| 502 | `uncertain` | OpenCode did not confirm a Send; the outcome is unknown |
| 503 | `opencode_unavailable` | The user's OpenCode server cannot be reached |
| 503 | `opencode_not_ready` | The server is starting; its model catalog is not loaded |
| 500 | `internal` | Anything else |

## 2. Session

| Method and path | Request | Response |
|---|---|---|
| `POST /api/auth/login` | `{ username, password }` | `200 { token, user: { id, username } }` or `401` |
| `GET /api/auth/session` | — | `200 { user, opencode: { state } }` |
| `GET /api/me` | — | Same as `GET /api/auth/session` |
| `GET /api/health` | — | `200 { status: "ok" }` (public) |

`opencode.state` reports the user's OpenCode server: `ready` once it answers with a loaded model catalog, `starting` while it is reachable but not ready, `unavailable` when it cannot be reached. The browser disables Send unless the state is `ready`.

## 3. Projects

A project is a directory directly under the user's workspace; its id and name are the directory name. `conversationCount` counts the unarchived root sessions in the project's conversation list. The workspace and project entries must be directories: with a link or file at the workspace entry, the listing answers `200 { projects: [] }` and the creation answers `409`.

| Method and path | Request | Response |
|---|---|---|
| `GET /api/projects` | — | `200 { projects: ProjectSummary[] }` |
| `POST /api/projects` | `{ name }` | `201 { project, conversations: [] }`, `400`, `409` (name exists, or the workspace is not a folder) |
| `GET /api/projects/:projectId` | — | `200 { project, conversations: ConversationSummary[] }` or `404` |

```ts
type ProjectSummary = { id: string; name: string; permanent: boolean; conversationCount: number };
```

Project names are 1–80 characters, contain no `/`, `\`, or control characters, do not start with `.`, are not `.` or `..`, and are unique ignoring case. `default` is permanent and always listed first, counted at 0 conversations while its entry cannot be opened.

## 4. Conversations

A conversation is one OpenCode session bound to a project directory. `state` is `running` while OpenCode reports the session active and `idle` otherwise; `outcome` is the result of the last turn (`succeeded`, `failed`, `interrupted`) or `null` when none was recorded. `pending` lists the user messages OpenCode accepted into its inbox but has not delivered yet, in the inbox's order, with the text and creation time the interface shows while they wait.

| Method and path | Request | Response |
|---|---|---|
| `GET /api/projects/:projectId/conversations?q=` | — | `200 { conversations: ConversationSummary[] }` |
| `POST /api/projects/:projectId/conversations` | `{ text, clientSessionId, clientMessageId }` | `202 { conversation: { id } }` |
| `GET /api/projects/:projectId/conversations/:chatId` | — | `200 Conversation` |
| `POST …/:chatId/sync` | — | `204`; the copy travels on the event stream (section 7) |
| `POST …/:chatId/messages` | `{ text, clientMessageId }` | `202 { accepted: true }` |
| `POST …/:chatId/stop` | — | `200 { interrupted: boolean }` |
| `POST …/:chatId/forms/:formId/reply` | `{ answer: Record<string, string \| number \| boolean \| string[]> }` | `204` |

```ts
type Conversation = {
  id: string; title: string; state: "running" | "idle"; outcome: Outcome | null;
  startedAt: number | null;            // start of the active turn, epoch ms
  createdAt: number; updatedAt: number; // creation and last change of the conversation, epoch ms
  messages: Message[]; forms: Form[]; subagents: Subagent[];
  pending: PendingMessage[];
};
type PendingMessage = { id: string; text: string; createdAt: number };
type Message =
  | { id: string; role: "user"; text: string; createdAt: number }
  | { id: string; role: "assistant"; createdAt: number; parts: Part[];
      state: "streaming" | "complete" | "error" | "incomplete"; error: Reason | null }
  | { id: string; role: "notice"; outcome: Outcome; error: Reason | null; createdAt: number;
      source: "opencode" | "desk" };
type Part = { type: "text"; text: string }
          | { type: "reasoning"; text: string; startedAt: number; completedAt: number | null }
          | { type: "tool"; id: string; name: string; status: "running" | "completed" | "error";
              startedAt: number; completedAt: number | null };
type Form = { id: string; title: string; fields: Field[] };
type Subagent = { id: string; title: string; state: "running" | "idle"; createdAt: number; endedAt: number | null };
```

A `notice` with `source: "desk"` means Desk inferred `interrupted` after the OpenCode server was cut off mid-turn and recorded no outcome; the reply above it is `incomplete`.

The conversation record carries every stored message of the session, not one page of them: the backend follows the native server's message pages to the end (at most 200 messages per request, the next page named by the server's own cursor). A conversation longer than 500 full pages — 100,000 stored messages — fails the read with 500 `internal` instead of opening incomplete, because a partial history is the fault this rule removes.

Lists and title searches request `parentID=null&archived=false` from OpenCode. The filter applies before pagination and the 500-conversation limit. Archiving does not delete the conversation or disable direct links to it.

The backend caches lists for five seconds and never caches searches with `?q=`. A send, a summary change, or an archive or restore event invalidates the project's cached list before the browser refreshes it.

A message's `error` is one reason from a closed vocabulary, or `null`:

```ts
type Reason =
  | "rate_limited"        // wait a moment, then send again
  | "credential_rejected" // the server's model credential was refused: tell the operator
  | "quota_exhausted"     // quota or billing is exhausted: tell the operator
  | "model_unavailable"   // the model is not available: tell the operator
  | "request_too_long"    // start a new conversation
  | "service_unavailable" // try again shortly
  | "timed_out"           // send again
  | "other";              // try again; if it persists, tell the operator
```

The server classifies the provider's failure text into this set and drops the text. No failure text from a provider or from the native server reaches the browser: not in a transcript, a conversation read, a list summary, an event frame, a send receipt, or an error response. (Reply text, the model's reasoning, titles and form labels are the product's content and do cross.) The interface shows its own sentence for the reason, in the user's language; OpenCode's log keeps the full text. API error `message` values are Desk's own sentences for the same reason. Tool parts carry the name, status, and times only; arguments and output never leave the backend.

A reasoning part is one block of the model's reasoning as OpenCode stored it: its text whole, `completedAt` set once the block has ended. The browser shows it as one row that says the model thought and for how long; the text is not shown.

### 4.1 Sending

The browser generates `clientSessionId` (`ses_…`) and `clientMessageId` (`msg_…`) before the first Send. OpenCode treats a repeated session or message id as the same item, so a retry cannot create a duplicate. `POST /api/projects/:projectId/conversations` creates the session and delivers the message; `202` means OpenCode accepted it. On `502 uncertain` the browser reloads `GET …/conversations/<clientSessionId>`: if the message is in `messages` or `pending`, it was accepted; if the session exists without it, or `404`, the user may Send again with the same ids.

A message accepted while a turn runs is in `pending` until OpenCode delivers it. The interface shows it at the end of the transcript at once, dimmed, from the conversation's `pending` or a `pending.updated` event, and removes it when the delivered user message arrives in `messages`; the two may arrive in either order and the message is never shown twice. The interface offers no control to cancel or reorder pending messages.

### 4.2 Stopping

`stop` asks OpenCode to interrupt the active turn. `interrupted: false` means nothing was running; the interface shows no outcome in that case.

## 5. Files

All paths are project-relative with `/` separators; the empty string is the project root. Only `.git` is hidden and reserved, at any depth. Desk treats `.opencode/`, `opencode.json`, and `opencode.jsonc` like other project entries. Upload, folder creation, rename, and delete run as `desk` under filesystem permissions, independently of the agent's OpenCode permission rules.

Uploading a file replaces an existing file at the same path without confirmation. A directory at that path gives `409 conflict` and remains intact. Desk keeps no trash or backup copy of a replaced file. A Git commit or backup can recover only the version it recorded.

| Method and path | Request | Response |
|---|---|---|
| `GET /api/projects/:projectId/files?path=` | — | `200 { path, entries: FileEntry[] }` |
| `POST /api/projects/:projectId/files/upload?path=` | multipart, field `files` | `201 { entries: FileEntry[] }` |
| `POST /api/projects/:projectId/files/mkdir` | `{ path, name }` | `201 { entry }` |
| `POST /api/projects/:projectId/files/rename` | `{ path, name }` | `200 { entry }` |
| `DELETE /api/projects/:projectId/files?path=` | — | `204` |
| `GET /api/projects/:projectId/files/raw?path=&download=1` | — | File bytes; `download=1` forces `Content-Disposition: attachment` |
| `GET /api/projects/:projectId/files/preview?path=` | — | PDF for Office documents; the file itself for PDF |

```ts
type FileEntry = { name: string; path: string; kind: "file" | "dir"; size: number | null; modifiedAt: number | null };
```

An upload is atomic. Every part is staged to a temporary file beside its target and committed only once the last part has been staged, so either every file lands and one change hook (the Git snapshot, when enabled) runs, or nothing lands and the request answers its first error; the remaining parts are read to their end, whatever their size, so that error is always delivered. Uploads to one project run one at a time, so two requests cannot commit over each other. The atomicity is against a failed request, not against a process stop: a stop while staging leaves the staged `.part` files, and a stop between the two renames of a replaced file leaves the previous bytes under a `<name>.<suffix>.part` file beside it. The per-file limit is `maxUploadBytes` (100 MiB by default), enforced by the file writer: the parser carries no limit of its own, and a part past the limit is read to its end and discarded. A body that is not well-formed multipart answers 400 `invalid_request` and lands nothing. One request may carry at most 20 files and 400 MiB in total (`maxUploadFiles` and `maxUploadTotalBytes`, both in the application configuration); past either cap it answers 413 and lands nothing. Two parts with the same name keep the last one's content.

Rename and delete never target the project root. File and preview responses carry `Content-Security-Policy: sandbox; default-src 'none'` so a project file can never run script on the Desk origin, where the session token lives in `localStorage`.

When `desk` cannot open an existing project file (`EACCES`, for example a file owned by the project's user with mode `0600` or an ACL that gives the backend nothing), `raw` and `preview` read it through the project's own OpenCode server (`GET /api/fs/read/<resolved relative path>?location[directory]=<project directory>`). Before asking, the backend resolves the path and accepts only a regular, non-hidden file inside the project; a link that stays inside resolves to its target, while a link outside or to a hidden entry keeps the existing 404. After the response headers arrive it resolves the path again and refuses if the target changed. The server's raw bytes supply the response; its `Content-Length` sets the size and its `Last-Modified` the modification time used for preview caching. Office conversion first writes the bytes into a private temporary file and unlinks it while the descriptor remains open for the conversion. A missing file from the OpenCode server answers `404 not_found`; any other OpenCode failure answers `503 opencode_unavailable`. The open, containment, and hidden-entry rules are otherwise unchanged.

## 6. Project status

Three read-only routes feed the Status view. All are project-wide: none needs a conversation, and none changes anything. Desk never contacts a Git remote and never changes an automation.

| Method and path | Request | Response |
|---|---|---|
| `GET /api/projects/:projectId/git` | — | `200 { git: ProjectGit }` or `404` |
| `GET /api/projects/:projectId/automations` | — | `200 { automations: Automation[], supported: boolean }`, `404`, `503` |
| `GET /api/projects/:projectId/times` | — | `200 { createdAt: number \| null, updatedAt: number }` or `404` |

### 6.1 Git repository

```ts
type ProjectGit =
  | { state: "none" }
  | { state: "unavailable" }
  | {
      state: "ready";
      branch: string | null;                          // null on a detached HEAD
      upstream: string | null;                        // "origin/main" as configured; null when the branch tracks none
      ahead: number | null; behind: number | null;    // against the remote-tracking branch as last fetched
      remotes: { name: string; label: string | null; href: string | null }[];   // the tracked remote first
      changes: { modified: number; added: number; deleted: number; conflicts: number };
      commit: { hash: string; shortHash: string; committedAt: number; subject: string } | null;
    };
```

- `none` means the project root holds no `.git` directory; a `.git` file or link is not followed, and a repository below the root is not read. `unavailable` means a repository is there and could not be read: a timeout, an oversized answer, malformed output, an index that cannot be read or is split, a missing index on a branch that has a commit, a configuration that cannot be read, and a commit whose details cannot be read are `unavailable`, never zero changes or a missing commit. Before the first commit a repository has no index until its first `git add`, and the summary is `ready` without one. The route logs one warning for an `unavailable` answer, naming the step and the exit status, never a path or an address.
- A read that finds `HEAD` or the index changed while it ran takes the whole read again once; a repository that is still changing on that second read answers `unavailable`. One read has one deadline of 15 seconds.
- `ahead` and `behind` are `null` when the branch has no remote-tracking branch (the remote's fetch mapping names none, or Desk cannot resolve it), when that branch is missing, or when the two cannot be compared. Desk never fetches, so the counts describe the last fetch. A shallow repository keeps its boundary, so the counts are the ones `git status` reports.
- `remotes` lists every remote, the one the branch tracks first, then the others by name; it is empty when there is none. Each `label` and `href` is rebuilt from that remote's first configured fetch address, without its userinfo, query string or fragment, so a credential in the address never reaches the browser. `href` exists only for an `http` or `https` address, and `label` is `null` when the address cannot be shown safely.
- `changes` counts paths in the work tree, each once: an untracked file counts as added, and so does a file marked intent-to-add; a path changed both in the index and in the work tree counts once, an unmerged path counts as a conflict, and a submodule's own changes are not counted. Before the first commit every path is new, and `commit` is `null`.
- The repository is read without letting the project's own configuration govern a command; see the [security boundary](architecture.md#6-security-boundary).

### 6.2 Automations

```ts
type Automation = {
  id: string; name: string;
  status: "active" | "paused" | "done";
  trigger: { type: "at"; at: string } | { type: "every"; every: string }
         | { type: "cron"; cron: string } | { type: "event"; server: string; event: string };
  timeZone: string;
  action: "prompt" | "code" | "shell";
  nextDueAt: number | null; lastRunAt: number | null;
  lastOutcome: "fired" | "late" | "skipped" | "disabled" | "failed" | "expired" | null;
  runCount: number; expiresAt: number | null;
  conversation: { id: string; title: string } | null;
  createdAt: number; updatedAt: number;
};
```

- The list is read from OpenCode's experimental automation endpoint on each request. A server without that endpoint answers `404`, `405` or `501`, which becomes `200 { automations: [], supported: false }`. A native failure that makes the server unusable answers `503 opencode_unavailable`, and a record of an unexpected shape fails the request with `500` rather than being skipped. A directory the server does not know answers an empty list.
- A record carries only what the view shows. An automation's prompt, code, command, last output and internal state never leave the backend, and no route changes an automation.
- `conversation` links to the creating session if it appears in the project's conversation list. Otherwise it is `null`, including when the session is archived.
- The list is sorted for reading: active first by next run (those without one last), then paused, then done; ties by name, then id.
- A native record that does not have the expected shape fails the request with `500 internal` instead of being skipped.

### 6.3 Folder times

```ts
type ProjectTimes = { createdAt: number | null; updatedAt: number };
```

- Both are the project folder's own times in epoch milliseconds. `createdAt` is the folder's birth time, and `null` when the filesystem records none. `updatedAt` is the folder's last change: a top-level entry created, renamed or removed moves it; a change inside a file or a subfolder does not.
- Neither time comes from Git or from a conversation. The route reads one `fstat` of the directory the project handle pins, so the answer describes the project that was opened, whatever happened to the names since.
- A project whose entry is not a directory answers `404`, like its detail.

## 7. Events

`GET /api/events` is a server-sent event stream with the same bearer authentication as the other routes. The browser reads it with `fetch` because `EventSource` cannot send headers. The backend keeps one subscription to each user's OpenCode server, shared by all that user's browsers, and forwards only what those browsers may see. The stream is volatile: a comment line (`: heartbeat`) arrives every 25 seconds, and events missed during a disconnect are recovered by reloading the conversation.

Every `data:` line is one JSON object with a `type`:

| Type | Fields | When |
|---|---|---|
| `opencode.status` | `state` | The server becomes ready, starts, or is unavailable; always the first event |
| `conversation.updated` | `conversation: ConversationSummary` | Title, running state, or outcome changed; also for a new conversation |
| `conversation.deleted` | `id` | The conversation no longer exists |
| `conversations.changed` | `project` | OpenCode archived or restored a session; refresh the project's lists and counts |
| `message.updated` | `conversationId, message` | Replace the message by id (streaming snapshots, tool states) |
| `pending.updated` | `conversationId, pending: PendingMessage[]` | The user messages OpenCode has accepted but not yet delivered |
| `text.delta` | `conversationId, messageId, delta` | Append to the streaming text part |
| `forms.updated` | `conversationId, forms` | A question was asked, answered, or cancelled |
| `subagents.updated` | `conversationId, subagents` | A child session started or ended |
| `files.changed` | `project, path` | A file under the project changed; `path` is `null` when unknown |

`message.updated` always wins over accumulated `text.delta`s, and a transition to `idle` makes the browser reload the conversation so the stored record is the source of truth. A `conversation.updated` that brings a conversation the browser has not seen, or a change of its title or running state, also makes the browser refresh every project list it shows; the backend has dropped that project's cached list before it sent the event. When OpenCode enqueues or delivers a user message, the hub reads the conversation's inbox and sends `pending.updated` with the current pending messages; on delivery the delivered message's `message.updated` is sent first. A page that applies a `pending.updated` or a read's `pending` drops any item whose id is already among the conversation's messages, and applying a user `message.updated` removes that id from the pending list.

While a turn runs, the hub is the authority for a part's text. It keeps each streaming text part's text in memory, keyed by message and by the part's `ordinal` among the message's text parts: a `text.started` opens an entry, each `text.delta` appends to it, `text.ended` completes it with the event's whole text, and a delta that finds no entry opens one whose beginning is missing until its end event. The entries live in memory only — while the turn runs — and are dropped when the turn of the session ends, when the upstream reconnects, and when the hub stops. While entries exist, every `message.updated` the hub sends for that message carries their text instead of the stored one: the part at position `ordinal` is replaced, and a part the stored record does not hold yet is added as a new last text part, because a read taken while a part streams answers with the part's stored text empty or behind the stream. An entry whose beginning was missed is not placed until its end event, whose text is whole.

`POST /api/projects/:projectId/conversations/:chatId/sync` answers `204` and asks the hub for a fresh copy of what the stream alone carries for that conversation. It has the read's authentication and its ownership rule: a child session, a conversation outside the project, and an unknown id answer the read's 404. After every event the hub had already queued, it sends, in band: `message.updated` for the conversation's last user message and its last assistant message (each a fresh read, with the entries' text placed; an assistant message that cannot be read while an entry holds its text is sent from the entry alone, as a streaming reply), then `forms.updated`, `subagents.updated`, and `pending.updated` for the conversation. A user stream that is not registered sends nothing — so a request that goes out before the page's stream is registered is answered with silence, and once the stream is connected the page asks again. The page sends this request after each conversation read that reports the conversation `running`; a request that fails is asked for again, at most three requests for the read and two seconds apart. The copy carries the pieces, tool rows, forms, subagent states, and pending messages the page missed while it held no record of the conversation.

Three page rules stand beside that contract. Between a stored running answer and the copy's snapshot the page drops that conversation's text pieces — a piece would otherwise append to the answer's stored part and show a piece of the reply's middle — and the hold ends only on evidence: at the next assistant `message.updated` the page applies, at a read's answer that no longer says `running`, at the conversation's removal, or at the slice's reset — never by time. A copy that is still lost after the last attempt leaves the reply as the stored answer has it, under Stop, until the next assistant snapshot — the part's end brings one — and never a piece of the reply's middle. It does not begin when the read's answer was joined with a record the page had already moved past (its longer text kept, or its own streaming reply), because the page is ahead and its pieces keep appending. And an assistant `message.updated` never cuts a streaming reply back: when both the page's message and the snapshot's are streaming and end in a text part and the snapshot's text is a shorter prefix of the page's, the page keeps its own text and takes everything else from the snapshot; in every other case the snapshot replaces the message. The pieces of a reply therefore show whole from their first letter after the hold ends, and the copy of a reconnect — whose begun-elsewhere entries are not placed — cannot empty a reply the page holds. And a `message.updated` is dated, once it is applied, by the step the conversation ends with — as a read is — and not by its arrival: the copy repeats what the read brought, and dated by its arrival it would start the thinking line over after every reload during a turn. A snapshot that ends with text, which storage does not date, is dated at its arrival.

## 8. Decisions

- **One contract package.** The frontend imports the inferred types; the backend validates every outgoing payload against the same schemas in its tests. Rejected: hand-written TypeScript types in the frontend, which drift from the backend.
- **Project id equals directory name.** The id is `encodeURIComponent(name)` in routes; the backend authorizes it on every request. Rejected: a synthetic id with a mapping, which would be a second record of what the filesystem already owns.
- **Client-generated ids for the first Send.** Rejected: server-generated ids, which cannot make a retry idempotent across a lost response.
- **Notices as messages.** A turn outcome is part of the transcript the user reads, so it is a message with `role: "notice"` rather than a field on the conversation that the transcript would have to reconstruct.
- **Fetch-based event stream.** `EventSource` cannot carry the bearer header; a cookie would widen the CSRF surface. Rejected: tokens in the query string, which leak into logs.
- **A five-second list cache.** Desk drops the project's entry on send and before it emits `conversation.updated` or `conversations.changed`. Invalidating only on send left the overview showing stale titles and finished turns as `running`.
