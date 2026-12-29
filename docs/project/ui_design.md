# UI design

Pages, navigation, and user-visible behavior. The [low-fidelity, interactive mockup](../../frontend/design/index.html) demonstrates the main desktop and mobile flows with sample data. The production app should match those flows, controls, and responsive behavior. This specification governs behavior, including states the mockup does not simulate. Pixel-for-pixel matching is not required.

## 1. Design principles

- A ChatGPT-like interface for nontechnical users doing research, investigation, data analysis, and document production.
- One way to send a message, stop a turn, or answer an agent question.
- Project-oriented navigation and file management.
- Responsive layouts for desktop and mobile browsers.
- One primary entry point for each action.
- URL-driven navigation: the active project, conversation, and page are determined by the current route.
- The project directory is the agent's intended working boundary. See [Questions and permissions](#66-questions-and-permissions).
- Use [Mantine's components and theme](https://mantine.dev/theming/theme-object/) for a consistent visual design. Start with its typography, spacing, and component variants; make shared adjustments in the app theme. Use [Tabler Icons](https://tabler.io/icons), one of the icon sets listed in [Mantine's icon guide](https://mantine.dev/guides/icons/). Give icon-only controls accessible names and keep focus and disabled states easy to see. The mockup's fonts, colors, measurements, and icons are illustrative.

## 2. Layout

### 2.1 Desktop

Three panels when a conversation or a project page is active:

| Panel | Purpose |
|---|---|
| Left | Project and conversation navigation |
| Middle | Conversation and message input, or the project overview |
| Right | Project files, previews, and status |

The sidebar stays available on signed-in pages. Home, New Project, and Settings use a single content area beside it.

The right panel holds two top-level tabs, Files and Status; it has no separate container title. It belongs to the project: a conversation, New Chat, and the Project Overview show the same panel for the same project, and only Status differs, because the overview has no conversation to report (§4.8). Inside the Files tab, in a window at least 768 px wide and 560 px high, the panel's body does not scroll as a whole: the file browser fills the body and scrolls inside itself until a file is opened, and from then on the open file has the whole body to itself, the browser is hidden, and the preview scrolls inside itself. In a narrower or shorter window without a preview the body scrolls the whole view, the project's name included, and a short list keeps the height of its rows. In such a window a preview replaces the browser, with a **Back to files** button, and takes the height it needs up to what the body has, so a PDF's page buttons stay in view without scrolling the panel. On a narrow screen the selected panel replaces the page's body between the header and the bottom navigation. Side panels are collapsible and resizable; the right panel can be widened to 1200 px, as far as the window leaves the conversation 360 px.

### 2.2 Mobile

The same pages and interaction logic, presented one panel at a time:

| Area | Presentation |
|---|---|
| Sidebar | Not an overlay drawer; its contents are the Home page |
| Home | Project and conversation navigation, including Settings; no welcome text |
| Project overview | Full-screen conversation list, or the selected panel between the header and bottom navigation |
| New project | Full-screen form |
| New chat | Full-screen chat |
| Conversation | Full-screen chat |
| Files | Page body between the header and bottom navigation |
| Status | Page body between the header and bottom navigation |
| Preview | Page body; header and bottom navigation stay |
| Settings | Full-screen page, reached from Home |

On mobile, the top-left button on a project page, New Project, Settings, New Chat, or a conversation returns to Home. Chat, Files, Status, and Preview keep the same header and bottom navigation; only the content between them changes. Use Chat in the bottom navigation to return to the transcript. Preview has a back action to Files.

While a conversation or New Chat is open, bottom navigation switches between Chat, Files, and Status. While a project page is open, it switches between Overview, Files, and Status, and Overview returns to the conversation list. The mobile app can be installed from the browser; it needs a connection to load projects and conversations.

The page itself stays put. A drag that reaches the end of a view's scroll area does not move the header, the bottom navigation, or the page behind them, and does not start the browser's pull-to-refresh; only the view's own scroll area moves. In the installed app, pinch zoom is off, and double-tap does not zoom either; a browser tab keeps its zoom. The page keeps the panning it needs for its own scroll areas, and if a browser still magnifies the page (an ignored block, or the operating system's zoom), a one-finger drag pans the visual viewport, so a zoomed reader is not trapped.

## 3. Navigation

### 3.1 Routes

| Page | Route | Main content |
|---|---|---|
| Login | `/login` | Login name and password |
| Home | `/` | Project navigation; welcome message on a wide screen |
| New Project | `/new-project` | Project name input |
| Project Overview | `/projects/:projectId` | New Chat button and conversation list, with the Files and Status panel on desktop |
| New Chat | `/projects/:projectId/new-chat` | Unsaved conversation interface |
| Conversation | `/projects/:projectId/chats/:chatId` | Conversation, with the Files and Status panel on desktop |
| Files | `/projects/:projectId/chats/:chatId/files` | File browser; desktop panel, mobile middle view |
| Status | `/projects/:projectId/chats/:chatId/status` | Conversation activity and agents, the project's Git repository and automations; desktop panel, mobile middle view |
| File preview | `/projects/:projectId/chats/:chatId/files/:path` | One file, read-only; desktop panel, mobile middle view |
| Project Files | `/projects/:projectId/files` | The project's file browser; desktop panel, mobile middle view |
| Project Status | `/projects/:projectId/status` | The project folder's times, the project's Git repository and automations; desktop panel, mobile middle view |
| Project file preview | `/projects/:projectId/files/:path` | One file of the project, read-only; desktop panel, mobile middle view |
| Settings | `/settings` | Language selection and logout |

Treat `:projectId` and `:chatId` as opaque navigation IDs. For `:path`, percent-encode each filename segment and join the segments with slashes. The backend still authorizes the project and validates the decoded file path.

Browser Back, Forward, refresh, and direct URL entry all work. Routes are client-side and resolved under a hash prefix (`/#/projects/…`), so the app mounts under any URL prefix without server rewrite rules.

A signed-out request for a protected page goes to Login first; after signing in, the app always opens Home, so the original destination is not resumed. Unknown or inaccessible project, conversation, and file IDs return to Home. The Files, Status, and File preview routes exist once a session exists; an unsaved New Chat shows the same views without a route (§4.5). The project page has its own three routes, which name no conversation.

### 3.2 Flow

```mermaid
flowchart TD
  login["Login"] --> home["Home"]
  home --> newProject["New Project"]
  home --> project["Project Overview"]
  newProject --> project
  project --> newChat["New Chat"]
  project --> conversation["Conversation"]
  newChat -->|first message| conversation
  conversation --> files["Files"]
  files --> preview["File preview"]
  conversation --> status["Conversation Status"]
  project --> projectFiles["Project Files"]
  projectFiles --> projectPreview["Project file preview"]
  project --> projectStatus["Project Status"]
  home --> settings["Settings"]
  settings --> logout["Logout"]
```

On desktop, Settings is available from the sidebar on signed-in pages. On mobile, open Settings from Home. The Login → Home edge is the sign-in path.

## 4. Pages

The overview mounts anew when the address names another project, the conversation view when it names another project or conversation, and the files browser when it names another project; a file's preview stays mounted and shows only the file its address names. A switch therefore shows at once an answer the page already holds for the new address, and otherwise the loading state a direct visit shows and, when a request fails, what a direct visit shows — never the previous entity's data. A conversation page reads the conversation's stored record from the server again on every open, and that read's answer replaces what the page held, except for a reply the stream is still writing: the page keeps its text for the answer's streaming reply when that reply ends in text in both records and the page's text is longer and continues the answer's, and keeps a reply the stream began after the answer was read while the answer says the conversation is running; while the read is on its way, and when it fails, the page keeps what it held — only an unknown conversation is different, and goes Home (§3.1). An answer read on an earlier visit is never applied in its place, so a title or a reply the stream delivered while the conversation was closed is not undone by the page's return.

### 4.1 Login

The user enters their administrator-provisioned login name and password. On success, the app opens Home. The browser stores the signed session token and includes it with protected requests. An expired token returns the user to Login.

### 4.2 Home

No project or conversation is selected. Every project remains available in the sidebar. On a wide screen the content area shows:

> Select or create a project to continue.

On a narrow screen there is no content area: Home shows the sidebar itself, with the brand, the project list, and Settings, and no welcome text.

### 4.3 New Project

The primary entry is the New Project button in the sidebar; the URL is also valid directly once signed in. The user enters a name. The backend creates `<workspace>/<name>/` as a direct child of the user's workspace, initializes a local Git repository there, and navigates to the project overview.

No conversation is created automatically.

### 4.4 Project Overview

The overview shows the project name, a **New Chat** button, and the conversation list. Search filters conversation titles within this project. The sidebar, overview, search results, and conversation counts exclude archived sessions. A direct link still opens an archived conversation.

The overview also carries the project's Files and Status panel: on desktop beside the conversation list, on mobile through the bottom navigation, which switches between Overview, Files, and Status. The panel has its own addresses, which name the project alone: `/projects/:projectId/files`, `/projects/:projectId/status`, and `/projects/:projectId/files/:path`. A file opened from the overview is previewed in the panel as on a conversation, and the overview's Status is the project's (§4.8).

There is no composer and no chat welcome prompt here. Projects cannot be renamed in the initial release: the name is the folder name. Deletion is not offered, and the default project is permanent.

### 4.5 New Chat

The primary entry is the New Chat button on a project page; the URL is also valid directly once signed in. It shows an empty conversation interface bound to that project, with the file browser immediately available.

Before the first message, Files, Status, and File preview open within New Chat. These views keep the New Chat URL and do not create a session. Files are available even if the project has no conversations. A file opened from the Files tab is previewed on that page, and the preview belongs to that page: it is not open on arrival at another project's New chat page, and returning to the page shows the file tree again.

The first Send starts session creation. Once OpenCode accepts the message, the app opens the conversation URL — but only while the user is still on this page: if they have opened another page since, the conversation appears in the project's lists and the page they are on stays. If Send fails, the draft stays in the composer. If the result is uncertain, Desk checks OpenCode. The user can press Send again once Desk confirms the message wasn't accepted and knows whether to reuse the existing session. If the result remains unknown, Desk says so and keeps the draft.

Text typed on this page stays in its composer across a leave and a return, and another project's New chat page never shows it. As with a conversation's draft, it also goes at a reload, the end of the session, and a sign-out; otherwise it leaves only when a send from this page is accepted. After a first send is accepted while the user is still on this page, the page opens the new conversation; whatever was typed while that send was on its way waits on this project's New chat page.

Leaving New Chat without sending creates no conversation. Files already saved stay in the project.

### 4.6 Conversation

The chat itself: the message transcript, tool rows, question forms, and the composer. On desktop the Files or Status panel sits beside it; on mobile the selected panel replaces the transcript between the header and the bottom navigation.

An unsent message stays with the conversation it was typed in: opening another conversation — or another project's New chat page — and coming back shows it again, and no other conversation's composer ever shows it. It lives in the browser's memory only: a reload, the end of the session, or signing out clears it. Only an accepted send removes it — and then only the text that was sent: when the send is made on this page, whatever the user typed while it was on its way stays in the composer. A failed or uncertain send keeps the draft.

The header keeps the conversation title across Chat, Files, Status, and Preview. It reports connection state separately from agent execution.

- **Server unavailable or starting:** The transcript stays as last loaded, Send is disabled, and the draft is kept. Desk reconnects and reloads the history and current state when OpenCode is ready.
- **Server restarted:** If the restart cut off a turn and OpenCode recorded no outcome, mark the turn as interrupted and any partial reply as incomplete. The user can send again once the server is ready.
- **Browser reconnected:** Reload the transcript and current state. A browser reconnect does not mean the turn stopped.

Send starts a turn or delivers a message during a running turn. Stop requests an interruption. Question forms accept answers.

OpenCode titles a conversation from its first message. The interface does not offer renaming, and search matches titles.

### 4.7 Files

A project-relative file browser for the open page's project: a conversation's, New Chat's, or the Project Overview's. On desktop it is the right panel beside the page; on mobile it replaces the page's body between the header and the bottom navigation. Rows are compact: one row is at most 30 px high, with the name on one line cut off by an ellipsis and the size at its end, so the tree shows many files at once. Every row has a menu: upload here, rename and delete for a folder; rename, copy relative path, download, and delete for a file. Download returns the original file without opening its preview. In a window at least 768 px wide and 560 px high, an open file takes the whole panel's body: the tree is hidden, the preview scrolls inside itself, and its header carries **Back to files**, which returns to the tree. Renaming, deleting, and uploading are done from the tree. Without a preview the tree fills the body and scrolls inside itself. In a narrower or shorter window — a phone in any orientation, a laptop window cut short — the preview replaces the tree, with a **Back to files** button, and never reaches past the bottom of the panel, so a PDF's page buttons stay in view without scrolling. Without a preview in such a window the whole view scrolls in the panel, the project's name included, and a short list keeps the height of its rows. The lines that report an upload or a download stay at the top of the panel, above the preview while a file is open, while the view scrolls, and the tree keeps its place when such a line appears or goes away: only while the project's name is in view does a line push the tree down under it. A download reports itself from the moment it starts: the file's row shows a spinner in its menu button while its bytes are fetched, and the line under the project's name carries one too.

See [file operations](#71-files).

### 4.8 Status

The execution view for the open conversation and the state of its project: the conversation's first and last activity, the project root's Git repository, the primary agent, its subagents, and the project's automations, in that order. The Git repository and Automations sections belong to the project, so they also show on New Chat, where there is no conversation and no Activity section. On the Project Overview, where no conversation is open at all, Status shows the project alone: when the project folder was created and when it last changed, the project root's Git repository, and the project's automations, in that order, with no Activity, Primary agent, or Subagents section. On desktop it is the right panel beside the page; on mobile it replaces the page's body between the header and the bottom navigation.

The contents are in §7.2.

### 4.9 File preview

A read-only rendering of one file, opened from the file browser. On desktop it takes the whole body of the right panel in place of the file browser, with a **Back to files** button in its header: an arrow with its label. In a narrower or shorter window the button is the arrow alone, under the same accessible name, and the preview replaces the file browser as well and takes the height it needs up to what the panel has. In both layouts it scrolls inside itself. On mobile it replaces the page's body and keeps the header and bottom navigation. The preview shows no Copy path button and no Download button: the menu of a file's row copies the file's project-relative path and downloads the file itself (§4.7), and a download always returns the original file. The preview shows the file as it is now, so when an upload replaces the open file the preview shows the replacement without being reopened. A plain-text file — including dotfiles such as `.gitignore` and `.env`, extensionless files such as `Dockerfile` and `Makefile`, and unknown extensions whose bytes are valid UTF-8 without a NUL byte — shows as plain text. A known binary file such as a `.zip`, an unsupported format, or bytes that fail the UTF-8 check shows "No preview available" and downloads from its row like any other file. A CSV or TSV renders as a table by default, with a **View as text** toggle in the preview header that toggles to **View as table**; that toggle is the preview's only button besides **Back to files**. A video or audio file plays in the browser's own player, with the browser's controls; a file the browser cannot decode shows "This browser cannot play this file" and no player, and downloads from its row like any other file. A media preview is not interrupted when another file of the project changes. For a paged document, the page navigation — previous, page count, next — sticks to the bottom of the preview's scroll area, so the buttons stay in view at every scroll position and sit right under a page shorter than the preview.

In a Markdown preview, a table wider than the panel scrolls horizontally without widening the preview.

See the [supported preview formats](#71-files).

## 5. Sidebar

The sidebar contains:

- The application name, linking to the home page.
- A **New Project** button.
- Every project belonging to the authenticated user.
- Expandable conversation lists under each project.
- A **Settings** button at the bottom. On mobile it appears only on Home, which shows the sidebar itself.

Each expanded project shows at most **five** recent conversations. If more exist, a **Show more** entry opens the project overview.

Clicking a project name opens its overview. Clicking a conversation opens it.

There is no global New Chat button, no per-project creation shortcut in the sidebar, no rename action, and no user profile.

## 6. Conversation

Resembles a chat application: user messages, streaming assistant responses, Markdown, reasoning rows, a line that says the agent is thinking, and lightweight tool activity. The composer accepts **plain text only**. No attachments, images, voice input, model selector, or agent selector. The input is one line when empty, grows upward as text is added, and scrolls after **eight** lines. Send stays visible when disabled, including when the input is empty.

### 6.1 Messages

User messages and agent responses form one transcript. Responses stream in place and render Markdown. Refresh or reconnect restores the history from OpenCode. A sent message joins the transcript when OpenCode delivers it to the agent. A page opened while a reply streams shows the reply empty and then whole from its first letter — the words streamed before the page opened included — never a piece of its middle, and whole while the turn still runs; while a turn runs every finished step shows as it happens: a tool row from its call to its end, with status and duration; text as it streams and whole at its part's end; a question form when it is asked; a subagent's state. Each block of the model's reasoning stays in the transcript where it ran, as one row, and a line at its end reports a turn that shows nothing else; see [Thinking line and reasoning](#63-thinking-line-and-reasoning). Every message shows when it was sent: a muted line above a user's message, and the time beside the **OpenCode** label of a reply, in the browser's time zone. A reply whose time OpenCode has not recorded yet shows none, and neither does the line that says how a turn ended.

### 6.2 Tool activity

A tool call shows only the name, status, and elapsed time.

```text
✓ Web search        3.2s
✓ Read file         0.8s
◌ Shell             Running · 8s
✕ Edit file         Failed · 0.1s
```

Arguments, raw output, and debug logs are never shown.

### 6.3 Thinking line and reasoning

While a turn runs and nothing else reports its progress, the end of the transcript says what the agent is doing and for how long:

```text
◌ Thinking… 23.0s
```

The line appears one second after the last visible change — the prompt, the end of a tool call, the last piece of text — and counts from that moment. A page opened or reloaded during a turn counts on from the prompt or from the end of the last tool call, because storage dates both; the time of a piece of text is not stored, so a page opened during a pause that follows text counts from its opening. It goes when a tool call starts, text arrives, a question is asked, or the turn ends; a prompt that arrives while a tool call still runs does not bring it back, because that call's row reports the turn until it ends. The time shows one decimal under a minute (`23.0s`) and reads as minutes and seconds above it (`1m 04s`).

Each block of the model's reasoning stays in the transcript where it ran, before the tool rows or the text it led to, as one row in the shape of a tool row:

```text
✓ Thinking          33.5s
```

A block shows only that the model thought and for how long: the name **Thinking** and the duration. Its text is not shown and cannot be opened. A block that never completed shows the name alone, without the mark. A block appears when it ends, together with the next tool call or text, and not word by word. A block that is still running draws nothing; the thinking line stands for it.

### 6.4 Controls

The user has three interactions:

| Control | Interaction |
|---|---|
| Send | Start or continue a conversation |
| Stop | Request interruption of the conversation's active turn |
| Interactive questions | Answer a native question form, which lets the turn continue |

Sending while the agent is running is applied at its next opportunity. The message appears at the end of the transcript at once, dimmed, until the agent takes it. The interface does not name this behavior, offer a delivery-mode choice, or provide a queue action.

Steering, queueing, and context compaction are handled by the agent runtime. They never appear as buttons, menu items, or settings.

After Stop, show the outcome when OpenCode confirms it. Status continues to show the agent and any subagents that OpenCode still reports.

### 6.5 Delivery and retries

A message sent while the agent is running is delivered at its next opportunity. While it waits in OpenCode's inbox, it shows at the end of the transcript as the user's message in the usual bubble, dimmed; when the agent takes it, the dimmed bubble leaves and the delivered message joins the transcript once, in the same place. Pending messages cannot be cancelled or reordered. Automatic retries are runtime behavior and are not shown. Stopping a turn leaves a queued message in place; it is delivered at the next turn.

If a turn fails and is not retried, the transcript reports the failure. The user can send the instruction again; there is no Retry button.

### 6.6 Questions and permissions

Question forms come from the agent and are rendered natively; the turn waits for the answer.

The administrator seeds rules that let the agent read the user's workspace, including other projects, and write only inside the current project. The browser shows no permission prompts. Shell commands and symlinks can still cross that boundary; see the [security boundary](../implementation/architecture.md#6-security-boundary) for what the rules can enforce.

## 7. Files and Status

Two top-level tabs: **Files** and **Status**. On desktop the panel sits beside the conversation or the project overview, with no container title above the tabs. On mobile the selected panel replaces the page's body between the header and the bottom navigation.

### 7.1 Files

The browser follows the open page's project directory. The agent can read files in other projects, but the panel and its operations stay within the current one.

| Operation | Supported |
|---|---|
| Browse files and directories | Yes |
| Upload files and images | Yes |
| Download files | Yes |
| Create directories | Yes |
| Rename and delete | Files and subdirectories; never the project root |
| Replace existing files | Yes |
| Copy relative path to clipboard | Yes |
| Read-only preview | Yes |
| File editing | No |
| Manual Git operations | No |

PDF, Markdown, images, CSV, and plain text render in the browser. Plain text also covers dotfiles, extensionless names, and other files whose bytes are valid UTF-8 without a NUL byte; known binary formats show no preview. A CSV or TSV renders as a table by default and has a **View as text** toggle. The backend converts Word, PowerPoint, and Excel to PDF for read-only preview. Video (`.mp4`, `.m4v`, `.webm`, `.ogv`, `.mov`, `.mkv`) and audio (`.mp3`, `.wav`, `.ogg`, `.oga`, `.opus`, `.m4a`, `.aac`, `.flac`, `.weba`) play in the browser's own player; a format the browser cannot decode says so. A PDF's page navigation stays visible while its pages scroll (§4.9). Markdown renders images that are in the project: a relative path is resolved against the Markdown file's folder in a preview and against the project root in an agent's reply, and an image that cannot be fetched shows its alternative text. A fenced `mermaid` block renders as a diagram in the browser, and one that cannot be drawn shows its code. Images from other hosts are not loaded.

Files are referenced by copying their project-relative path and pasting it into a message. A file is downloaded from the menu of its row; a folder cannot be downloaded. Only `.git` is hidden. Project configuration files such as `opencode.json`, `opencode.jsonc`, and files under `.opencode/` are visible.

The agent's permission rules do not restrict the user's file actions. Desk still checks project ownership, filesystem permissions, and [upload limits](../implementation/api.md#5-files). **Upload** writes to the project root, even when a subfolder is expanded; a folder's menu has **Upload here**, which writes to that folder. A file with the same name there is replaced without confirmation. A folder with that name blocks the upload. Desk has no trash or undo for replacements or deletions.

### 7.2 Status

On a conversation, five sections, in this order:

- **Activity:** when the conversation started and when it was last active, each as date and time in the browser's time zone. While a turn runs, the last activity follows what the page shows; when the turn ends, the time is OpenCode's.
- **Git repository:** the repository at the project root, read-only.
- **Primary agent:** state and elapsed time.
- **Subagents:** description, state, duration.
- **Automations:** the project's automations, read-only.

Activity, Primary agent, and Subagents belong to the open conversation. Git repository and Automations belong to the project, so they also show on New Chat, where there is no conversation.

On the Project Overview, where no conversation is open, three sections show, in this order:

- **Folder:** when the project folder was created and when it last changed, each as date and time in the browser's time zone. Both are the folder's own times, read from the filesystem. Created is the folder's birth time; Updated moves when a file or folder is created, renamed, or removed directly in the project folder, and does not move when a file's contents change or when something changes inside a subfolder. A project copied from elsewhere therefore shows the day of the copy as its creation, not the day its files were made. While the times are being read the section says "Loading…"; where the filesystem records no birth time, Created says "Not available"; when the read fails, the section says "Folder times are unavailable".
- **Git repository:** as above.
- **Automations:** as above.

A project's times are the folder's and a conversation's times are the chat's. Activity comes from the conversation's own record in OpenCode, and no folder time is read for a conversation; a project's Folder section reads nothing but the folder.

```text
ACTIVITY
First activity        3 Dec 2026, 14:02
Last activity         3 Dec 2026, 14:25

GIT REPOSITORY
Remote                origin  github.com/nemo/research
Branch                main → origin/main
                      2 ahead · 1 behind origin/main
                      As of the last fetch
Changes               3 uncommitted changes
                      2 modified · 1 new
Latest commit         Add the site table
                      a1b2c3d · 3 Dec 2026, 14:20

PRIMARY AGENT
● Idle

AUTOMATIONS · 2
● Active   Weekly summary          Every Monday at 09:00   7 Dec 2026, 09:00
○ Paused   Check the data folder   Every 30 minutes         —
```

On the Project Overview the same panel starts with the folder's times:

```text
FOLDER
Created               21 Dec 2026, 10:39
Updated               26 Dec 2026, 16:02

GIT REPOSITORY
Remote                origin  github.com/nemo/research
…
```

**Git repository.** It shows one row per remote, the one the branch tracks first: the remote's name and address, the address being a link only when it is a web address. Then the branch and its upstream branch; how far the branch is ahead of and behind the upstream as of the last fetch, since Desk never fetches; the uncommitted changes by kind, also before the first commit; and the latest commit with its short hash and time. A project root without a repository says "No Git repository"; a repository that cannot be read says "Git information is unavailable". There are no Git operations.

**Automations.** Each automation is one row that expands in place: its name, its status, when it runs and when it runs next. Only an active automation has a next run; a paused one says so, whatever due time OpenCode keeps stored. Expanded, it shows the last run and its outcome, the number of runs, what kind of action it is, its time zone, when it expires, and when it was created and last changed. It links to the conversation that created it only if that conversation appears in the project's list. Its times are shown in its own time zone, and the expanded row names that zone even when it is the browser's. What an automation sends or runs is never shown, and there are no controls: automations are managed in conversation.

The sections are read when the view opens, when a turn ends, when a file of the project changes, and every 30 seconds while the view is visible.

For connection and restart messages, see the [conversation header](#46-conversation).

## 8. Settings

Reached from the sidebar on desktop and from Home on mobile, where the entry is not shown on other pages.

Two functions only:

- **Language** — English or Simplified Chinese. Labels update when the user switches languages, and the browser remembers the choice. Conversations, project names, and filenames stay as written.
- **Session** — log out, discarding the stored session token.

Accounts and login credentials are deployment configuration, and LLM API keys are provisioned for OpenCode in deployment files; they never appear in the interface. Models, agents, skills, MCP servers, plugins, and permission policy are configured outside the interface, in the user's home configuration or a project's OpenCode overrides.
