# UI design

Pages, routes, and the behavior a user sees. This describes intent and interaction, not implementation.

## 1. Shape

The interface is chat-first. Desktop adds context around the conversation; mobile shows one context at a time.

- **Desktop** — three panels: navigation (projects, conversations), conversation, workspace (files and status, preview). Side panels collapse and resize independently; the conversation always stays visible.
- **Mobile** — one view at a time: the conversation by default, navigation in a drawer, files and status as full views, previews full screen.
- **Both** — the composer is always reachable, and the layout adapts to the viewport and the virtual keyboard.

```mermaid
flowchart LR
  login["Login"] --> conv["Conversation"]
  conv --> files["Workspace panel:<br/>files, status, preview"]
  nav["Projects & conversations"] --> conv
```

## 2. Routes

Hash routing, so the app mounts under any URL prefix and deep links survive a reload.

| Route | View | Notes |
|---|---|---|
| `/#/login` | Login | Only page reachable while signed out |
| `/#/` | Redirect | Last opened conversation, else the default project |
| `/#/new` | New conversation | Empty transcript and composer; `?project=` preselects a project |
| `/#/c/:conversationID` | Conversation | Default view after opening a conversation |
| `/#/c/:conversationID?files=1` | Conversation + workspace | Desktop: workspace panel open beside the conversation. Mobile: files take the screen |
| `/#/c/:conversationID?files=1&file=<path>` | Conversation + preview | Path is relative to the project root; preview over the workspace panel, full screen on mobile |
| `/#/c/:conversationID?status=1` | Conversation + status | Workspace panel opened on the status tab; conversation-scoped |

Panel state is a query parameter, not a page. There is no files page and no status page: on desktop both render beside the conversation, in the same workspace panel; on mobile they are the same URL shown as a full view. Nothing exists at a URL whose desktop rendering is a panel without the conversation.

There is no project page. A project is a group in the navigation panel, not a destination: selecting one expands its conversations and sets the project for a new chat.

Unknown IDs redirect to `/#/`. A conversation route without a valid project membership is not rendered.

## 3. Login

**Goal:** get in with the credentials the administrator issued, and nothing else.

- Two fields and one button. No registration, password reset, profile, or account settings links.
- A failed attempt reports failure without disclosing whether the account exists.
- On success, return to the page that was requested, so a shared deep link works for a signed-out user; with no target, land on `/#/`, which resolves to the last conversation or the default project.

## 4. Navigation panel

**Goal:** find a project or conversation quickly, and start a new one.

- One primary action: **New chat**. It opens the composer in the default project, or in the project currently selected.
- Projects list with their conversations, grouped and collapsible. The default project is always present and offers no rename or delete action.
- Per conversation: title, last-activity time, and a status marker when the agent is running, waiting on a question, or failed.
- Search filters across conversation titles and project names.
- Project actions: create (which opens a new conversation in it), delete (with explicit confirmation naming the directory), and copy its path. Rename is not available in the initial release.
- Collapsible on desktop; a drawer on mobile, closed after a selection.
- Remaining visible while a conversation is open: the current item stays highlighted.

## 5. Conversation

**Goal:** the whole exchange in one column, with the controls for each moment available when that moment happens.

- User messages: plain text, right-aligned or distinct, with time and copy action. No attachments, no file chips.
- Assistant responses: rendered Markdown — tables, math, code blocks, lists, links — streaming in place. Copy action per message.
- Tool activity: one compact row per call: status icon, tool name, duration. Running rows show elapsed time. No arguments, outputs, reasoning, or logs. Rows stay after the turn as a record of what happened.
- Question forms: rendered in the transcript where the agent asked, blocking the turn until answered or dismissed by the user.
- Permission requests: rendered with what is being requested and approve/reject actions; stays visible until answered.
- Errors: a short cause with a retry or resume action where one is available. No stack traces or transport details.
- Pending messages: a strip above the composer for messages the agent has not taken yet, each cancellable. There is no choice of delivery mode.
- Turn boundary: a subtle divider or duration summary, so the user can tell where a later instruction took effect.

### 5.1 Composer

- Multiline text, Enter to send, Shift+Enter for a newline; the mobile keyboard never covers it.
- One send action, always available. While the agent is running the message is accepted and shown as pending; the label says nothing about how it will be delivered.
- A stop action while running.
- Secondary actions in an overflow: compact context, copy conversation link.
- Refuses to send empty input, and reports why a send failed.

## 6. Workspace panel

**Goal:** the project's files next to the conversation, because that is where the work happens.

- Two tabs: **Files** and **Status**.
- File tree follows the open conversation's project. Directories expand in place; entries show name, size, and modification time.
- Actions: upload (including drag and drop on desktop), download, rename, delete (with confirmation), create directory, copy relative path, refresh. File content is never edited in the browser.
- The relative path is the recommended way to reference a file in a message; the UI states this where the path is copied.
- Panels resize on desktop; on mobile the tab opens a full view with a back action.
- A change on disk refreshes the tree without the user reloading the page.

### 6.1 Preview

- Opens over the workspace area on desktop, full screen on mobile.
- Supported formats: PDF (paginated), Word, PowerPoint, Excel, CSV/TSV, Markdown, images, plain text.
- Read-only always. A download action is present for every file, whether or not a preview exists.
- Unsupported or failed formats show a clear message and the download action, never a blank frame.
- A preview refreshes when its source file changes, without the user reopening it. If a refresh fails, the user gets a manual reload instead of a stale frame.

### 6.2 Status

Scope is the open conversation, not the application.

- Primary agent state and elapsed time.
- Subagents: description, state, duration. No child transcripts.
- Scheduled tasks for the conversation: schedule, next run, state, and pause/resume actions where supported.
- Pending messages not yet taken by the agent.
- Pending questions and permission requests with a shortcut to them.
- Connection status, worded as transport state, never as execution state.
- Errors and retry state for the last turn.

## 7. Cross-cutting behavior

- **Deep links.** Every state worth sharing has a URL: conversation, workspace open, file preview, status. Opening one restores the same view.
- **Reconnection.** A dropped connection shows a reconnecting state and recovers by itself; the user never has to reload to resume live updates, and a running task is reported as still running.
- **Empty states.** No projects yet, no conversations in a project, empty directory, empty conversation — each says what to do next.
- **Loading.** Skeletons for lists and previews; no layout jump when data arrives.
- **Errors.** One message style: what failed, what the user can do. Transport failures and execution failures are worded differently.
- **Touch.** Targets sized for touch, no hover-only actions on mobile, no horizontal scrolling in the conversation.
- **Keyboard.** Send, stop, and close/preview-close are reachable by keyboard on desktop.
- **Installability.** The app can be added to a mobile home screen and launches without browser chrome. It does not promise offline work; execution is server-side.

## 8. Boundaries

Not present anywhere in the interface: model selector, agent selector, workspace directory picker, skill or MCP management, user profiles, API keys or provider settings, terminal, code editor, raw execution details, Git operations, debug views, theme marketplace, or a settings page.
