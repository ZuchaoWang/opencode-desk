# UI design

Pages, navigation, and the behavior a user sees. This is the interface specification; the working reference for structure and behavior is the prototype in [`frontend/design/`](../../frontend/design/index.html) (HTML, CSS, and JS in separate files). The implementation uses Mantine, so the visual result may differ from the prototype while preserving the pages, routes, and interactions described here.

## 1. Design principles

- A ChatGPT-like interface for nontechnical users doing research, investigation, data analysis, and document production.
- Clean, minimal, consistent interactions.
- Full native OpenCode agent capability without exposing unnecessary technical detail.
- Project-oriented navigation and file management.
- Responsive layouts for desktop and mobile browsers.
- One primary entry point for each action.
- URL-driven navigation: the active project, conversation, and page are determined by the current route.
- The agent works inside the project workspace; the deployment policy denies operations outside it, within the limit described in §6.5.
- Logical parity with the prototype, not pixel-level imitation: the same pages, routes, states, and interactions, presented with the component library's professional defaults and the project theme.

## 2. Layout

### 2.1 Desktop

Three panels when a conversation is active:

| Panel | Purpose |
|---|---|
| Left | Project and conversation navigation |
| Middle | Conversation and message input |
| Right | Project files, previews, and conversation status |

The left panel stays available throughout the application. The middle and right panels are replaced by a single content area for home, the project overview, project creation, and settings.

The Files and Status routes select the right panel; on a narrow screen the same routes open as full-screen views. Side panels are collapsible and resizable.

### 2.2 Mobile

The same pages and interaction logic, presented one panel at a time:

| Area | Presentation |
|---|---|
| Sidebar | Navigation drawer, closed by tapping outside it, pressing Escape, or choosing a destination |
| Home | Welcome page |
| Project overview | Full-screen conversation list |
| New project | Full-screen form |
| New chat | Full-screen chat |
| Conversation | Full-screen chat |
| Files | Full-screen view |
| Status | Full-screen view |
| Preview | Full-screen |
| Settings | Full-screen page, reached from the home page's drawer |

While a conversation or an unsaved New Chat is open, bottom navigation switches between Chat, Files, and Status. Before the first message creates a session, Files, Status, and preview open in place without changing the URL; Chat returns to the unsaved conversation. Upload and download use the browser's standard mechanisms. PWA support allows launching from a mobile home screen; no native app is required.

## 3. Navigation

### 3.1 Routes

| Page | Route | Main content |
|---|---|---|
| Login | `/login` | Username and password |
| Home | `/` | Welcome message |
| New Project | `/new-project` | Project name input |
| Project | `/projects/:projectId` | New Chat button and conversation list |
| New Chat | `/projects/:projectId/new-chat` | Unsaved conversation interface |
| Conversation | `/projects/:projectId/chats/:chatId` | Conversation, with the workspace panel on desktop |
| Files | `/projects/:projectId/chats/:chatId/files` | File browser; desktop panel, mobile full view |
| Status | `/projects/:projectId/chats/:chatId/status` | Execution status; desktop panel, mobile full view |
| File preview | `/projects/:projectId/chats/:chatId/files/:path` | One file, read-only; desktop workspace area, mobile full screen |
| Settings | `/settings` | Language selection and logout |

`:path` is a project-relative file path and may contain slashes.

Browser Back, Forward, refresh, and direct URL entry all work. Routes are client-side and resolved under a hash prefix (`/#/projects/…`), so the app mounts under any URL prefix without server rewrite rules.

A signed-out request for a protected page goes to Login first; after signing in, the app always opens Home, so the original destination is not resumed. Unknown or inaccessible project, conversation, and file IDs return to Home. The Files, Status, and File preview routes exist once a session exists; an unsaved New Chat shows the same views without a route (§4.5).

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
  home --> settings["Settings"]
  settings --> logout["Logout"]
```

On desktop, Settings is available from the sidebar on every page. On mobile, the Settings entry exists only while Home is open; the diagram shows that path. The Login → Home edge is the sign-in path.

## 4. Pages

### 4.1 Login

The only unauthenticated page. The user enters a username and password configured on the server. There is no registration, password reset, or profile. After login the app opens Home. The backend issues a session token; the browser stores it and sends it with every request.

### 4.2 Home

No project or conversation is selected. Every project remains available in the sidebar. The content area shows:

> Select or create a project to continue.

### 4.3 New Project

The primary entry is the New Project button in the sidebar; the URL is also valid directly once signed in. The user enters a name. The backend creates `<workspace>/<name>/` as a direct child of the user's workspace, initializes a local Git repository there, and navigates to the project overview.

No conversation is created automatically.

### 4.4 Project Overview

The overview replaces the middle and right panels with one content area: project name, a **New Chat** button, a conversation search field, and the full conversation list.

There is no composer and no chat welcome prompt here. Projects cannot be renamed in the initial release: the name is the folder name. Deletion is not offered, and the default project is permanent.

### 4.5 New Chat

The primary entry is the New Chat button on a project page; the URL is also valid directly once signed in. It shows an empty conversation interface bound to that project, with the file browser immediately available.

Before the first message, Files, Status, and File preview open as views inside this page on mobile and in the workspace panel on desktop. They change no URL and create no session; Chat returns to the unsaved conversation.

No OpenCode session exists until the first message is submitted. After that submission the app creates the session and navigates to its conversation URL. Leaving an unsaved conversation creates nothing.

### 4.6 Conversation

The chat itself: the message transcript, tool rows, question forms, and the composer. On desktop the Files or Status panel sits beside it; on mobile it fills the screen and the bottom navigation opens Files and Status as separate views.

Send starts a turn or joins a running one. Stop interrupts. Nothing else on this page controls execution.

### 4.7 Files

A project-relative file browser for the open conversation's project. On desktop it is the workspace panel beside the conversation; on mobile it is a full-screen view reached from the bottom navigation.

In an unsaved New Chat the browser is shown in place and has no route of its own; the chat-scoped route starts once the session exists. The operations, preview rules, and path reference are in §7.1.

### 4.8 Status

The execution view for the open conversation: connection, agent state, subagents, scheduled tasks, pending messages, retries, and questions. On desktop it is the workspace panel beside the conversation; on mobile it is a full-screen view.

The contents are in §7.2.

### 4.9 File preview

A read-only rendering of one file, opened from the file browser. On desktop it occupies the workspace area; on mobile it is a full-screen page with a back action to Files. The download action always returns the original file.

In an unsaved New Chat, preview opens inside the Files view rather than at a route of its own; the route applies once the session exists. Supported formats are listed in §7.1.

## 5. Sidebar

The sidebar contains:

- The application name, linking to the home page.
- A **New Project** button.
- Every project belonging to the authenticated user.
- Expandable conversation lists under each project.
- A **Settings** button at the bottom. On desktop the sidebar is present on every page; on mobile the Settings entry appears only while the home page is open.

Each expanded project shows at most **five** recent conversations. If more exist, a **Show more** entry opens the project overview.

Clicking a project name opens its overview. Clicking a conversation opens it.

There is no global New Chat button, no per-project creation shortcut in the sidebar, no rename action, and no user profile.

## 6. Conversation

Resembles a chat application: user messages, streaming assistant responses, Markdown, and lightweight tool activity. The composer accepts **plain text only**. No attachments, images, voice input, model selector, or agent selector.

### 6.1 Messages

User messages and agent responses form one transcript. Responses stream in place, render Markdown, and survive a refresh or reconnect. A message that has not been delivered yet is not shown as an ordinary response; it appears in Status as pending.

### 6.2 Tool activity

A tool call shows only the name, status, and elapsed time.

```text
✓ Web search        3.2s
✓ Read file         0.8s
◌ Shell             Running · 8s
```

Arguments, raw output, reasoning, and debug logs are never shown.

### 6.3 Controls

The user has three interactions:

| Control | Interaction |
|---|---|
| Send | Start or continue a conversation |
| Stop | Interrupt active execution |
| Interactive questions | Answer a native question form, which lets the turn continue |

Sending while the agent is running is applied at its next opportunity. The interface does not name this behavior, offer a delivery-mode choice, or provide a queue action.

Steering, queueing, and context compaction are handled by the agent runtime. They never appear as buttons, menu items, or settings.

### 6.4 Pending messages and retries

Status shows messages the agent has not taken yet and retries that are in progress, including the attempt count when the runtime reports one. These are status indicators, not actions: pending messages cannot be cancelled or reordered, and retries cannot be started by hand.

If a turn fails and is not retried, the transcript reports the failure. The user can send the instruction again; there is no Retry button.

### 6.5 Questions and permissions

Question forms come from the agent and are rendered natively; the turn waits for the answer.

Permissions are predefined by the deployment. Inside the project workspace the agent may read, write, and run tools without asking. Outside it, operations that OpenCode's tool policy checks are denied. This is a deployment policy, not an operating-system sandbox inside the user's own account; users are separated from one another by Linux accounts. [architecture §6](../implementation/architecture.md) states the limit. Users never approve or reject an operation and are never shown a permission prompt. Permission policy is server-side configuration, not part of the interface.

## 7. Workspace Panel

Two tabs: **Files** and **Status**. On desktop the panel sits beside the conversation; on mobile each tab is a full-screen page at the routes in §3.1, or opens in place inside an unsaved New Chat (§4.5).

### 7.1 Files

The browser follows the open conversation's project directory.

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

Previews cover PDF, Word, PowerPoint, Excel, Markdown, images, CSV, and plain text.

Files are referenced by copying their project-relative path and pasting it into a message. Configuration files, credentials, and Git metadata are hidden.

### 7.2 Status

An overall view of the current conversation:

- Connection state.
- Primary agent: state and elapsed time.
- Subagents: description, state, duration.
- Scheduled tasks: schedule, next run, state.
- Pending messages.
- Retries in progress.
- Pending questions and execution errors when applicable.

Connection health is independent of execution status. Everything shown must be recoverable after a disconnect or a refresh.

## 8. Settings

Reached from the sidebar on desktop and from the home page's drawer on mobile, where the entry is not shown on other pages.

Two functions only:

- **Language** — interface language, stored in the browser and applied on load. Switching changes interface labels; it does not translate existing conversations, project names, or file names.
- **Session** — log out, discarding the stored session token.

Accounts and login credentials are deployment configuration, and LLM API keys are provisioned for OpenCode in deployment files; they never appear in the interface. Models, agents, skills, MCP servers, plugins, and permission policy are configured outside the interface, in the managed OpenCode policy, the user's home configuration, or a project's OpenCode overrides.
