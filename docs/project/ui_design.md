# UI design

Pages, navigation, and the behavior a user sees. This is the interface specification; the working reference is the prototype in [`frontend/design/`](../../frontend/design/index.html) (HTML, CSS, and JS in separate files).

## 1. Design principles

- A ChatGPT-like interface for nontechnical users doing research, investigation, data analysis, and document production.
- Clean, minimal, consistent interactions.
- Full native OpenCode agent control without exposing unnecessary technical detail.
- Project-oriented navigation and file management.
- Responsive layouts for desktop and mobile browsers.
- One primary entry point for each action.
- URL-driven navigation: the active project, conversation, and page are determined by the current route.

## 2. Desktop layout

Three panels when a conversation is active:

| Panel | Purpose |
|---|---|
| Left | Project and conversation navigation |
| Middle | Conversation and message input |
| Right | Project files, previews, and conversation status |

The left panel stays available throughout the application. The middle and right panels are replaced by a single content area for home, the project overview, project creation, and settings.

Side panels are collapsible and resizable.

## 3. Sidebar

The sidebar contains:

- The application name, linking to the home page.
- A **New Project** button.
- Every project belonging to the authenticated user.
- Expandable conversation lists under each project.
- A **Settings** button at the bottom.

Each expanded project shows at most **five** recent conversations. If more exist, a **Show more** entry opens the project overview.

Clicking a project name opens its overview. Clicking a conversation opens it.

There is no global New Chat button, no per-project creation shortcut in the sidebar, and no user profile.

## 4. Pages and routes

| Page | Route | Main content |
|---|---|---|
| Login | `/login` | Username and password |
| Home | `/` | Welcome message |
| New Project | `/new-project` | Project name input |
| Project | `/projects/:projectId` | New Chat button and conversation list |
| New Chat | `/projects/:projectId/new-chat` | Unsaved conversation interface |
| Conversation | `/projects/:projectId/chats/:chatId` | Conversation and workspace |
| Settings | `/settings` | Language selection and logout |

Browser Back, Forward, refresh, and direct URL entry all work.

### 4.1 Home

No project or conversation is selected. Every project remains available in the sidebar. The content area shows:

> Select or create a project to continue.

### 4.2 New Project

Reached only from the New Project button in the sidebar. The user enters a name. The backend creates the directory and initializes a local Git repository. On success the app navigates to the project overview.

No conversation is created automatically.

### 4.3 Project

The overview replaces the middle and right panels with one content area: project name, a **New Chat** button, a conversation search field, and the full conversation list.

There is no composer and no chat welcome prompt here. The default project cannot be renamed or deleted.

### 4.4 New Chat

Reached only from the New Chat button on a project page. It shows an empty conversation interface bound to that project, with the file browser immediately available.

No OpenCode session exists until the first message is submitted. After that submission the app creates the session and navigates to its conversation URL. Leaving an unsaved conversation creates nothing.

## 5. Conversation interface

Resembles a chat application: user messages, streaming assistant responses, Markdown, interactive questions, and lightweight tool activity.

The composer accepts **plain text only**. No attachments, images, voice input, model selector, or agent selector.

### 5.1 Tool activity

A tool call shows only the name, status, and elapsed time.

```text
✓ Web search        3.2s
✓ Read file         0.8s
◌ Shell             Running · 8s
```

Arguments, raw output, reasoning, and debug logs are never shown.

### 5.2 Agent control

| Control | Interaction |
|---|---|
| Send | Start or continue a conversation |
| Steer | Applied automatically when sending while the primary agent runs |
| Stop | Interrupt active execution |
| Queue | Secondary action that delivers a message after the current execution |
| Pending messages | Inspect, cancel, or change delivery mode |
| Interactive questions | Render native OpenCode question forms |
| Permissions | Approve or reject requested operations |
| Retry | Recover from failed execution |
| Compaction | In the conversation menu |

Controls appear contextually. A user does not need to understand the difference between a normal message and steering; the queue action is the only explicit choice.

## 6. Right panel

Two tabs: **Files** and **Status**.

### 6.1 Files

The browser follows the open conversation's project directory.

| Operation | Supported |
|---|---|
| Browse files and directories | Yes |
| Upload files and images | Yes |
| Download files | Yes |
| Create directories | Yes |
| Rename and delete | Yes |
| Replace existing files | Yes |
| Copy relative path to clipboard | Yes |
| Read-only preview | Yes |
| File editing | No |
| Manual Git operations | No |

Previews cover PDF, Word, PowerPoint, Excel, Markdown, images, CSV, and plain text.

Files are referenced by copying their project-relative path and pasting it into a message. Configuration files, credentials, and Git metadata are hidden.

### 6.2 Status

An overall view of the current conversation:

- Conversation status: connected.
- Primary agent: state and elapsed time.
- Subagents: description, state, duration.
- Scheduled tasks: schedule, next run, state.
- Pending messages.
- Pending questions, permission requests, execution errors, and retry information when applicable.

Connection health is independent of execution status. Everything shown must be recoverable after a disconnect or a refresh.

## 7. Mobile layout

Same pages and interaction logic, single-panel presentation:

| Component | Mobile presentation |
|---|---|
| Sidebar | Navigation drawer |
| Home | Welcome page |
| Project | Full-screen conversation list |
| New Project | Full-screen form |
| Conversation | Full-screen chat |
| Files | Dedicated view |
| Status | Dedicated view |
| Preview | Full-screen |
| Settings | Full-screen page |

While a conversation is open, bottom navigation switches between Chat, Files, and Status.

Upload and download use the browser's standard mechanisms on both platforms. PWA support allows launching from a mobile home screen. No native app is required.

## 8. Settings

Two functions only:

- **Language** — interface language, persisted. Switching changes interface labels; it does not translate existing conversations, project names, or file names.
- **Session** — log out.

Accounts, login credentials, LLM API keys, models, agents, skills, MCP servers, and plugins are all configured server-side.

## 9. Navigation overview

```mermaid
flowchart LR
  login["Login"] --> home["Home"]
  home --> newProject["New Project"]
  home --> project["Project Overview"]
  newProject --> project
  project --> newChat["New Chat"]
  project --> conversation["Conversation"]
  newChat -->|first message| conversation
  conversation --> workspace["Files and Preview"]
  conversation --> status["Conversation Status"]
  logout["Logout"] --- login
  settings["Settings"] --- logout
```

## 10. Excluded features

| Category | Excluded |
|---|---|
| Accounts | Registration, password reset, profiles, avatars |
| Configuration | Model selection, API key management, agent settings |
| Extensions | Skills, MCP and plugin management |
| Chat | Attachments, voice input, audio controls |
| Files | In-browser editing, collaborative editing |
| Development | Terminal emulator, IDE, debugging interface |
| Git | Manual commits, remote repositories, push and pull |

## 11. Implementation notes

- The frontend is a thin presentation layer over the OpenCode V2 API. History and execution state come from OpenCode; HTTP and SSE carry them.
- Agent execution continues independently of browser connectivity.
- Project files live directly in the filesystem with automatic local Git history. No additional conversation database is designed in.
- The routes in §4 are client-side; the build resolves them under a hash prefix (`/#/projects/…`) so the app mounts under any path without server rewrites. The prototype does the same.
- The prototype is the visual reference, not the application: it uses seeded data, a local store, and demo-only actions, and it does not implement panel resizing or real execution.
- Native API compatibility and full state recovery still require validation against the pinned OpenCode release.

**Guiding principle: full agent interaction with minimal interface complexity.** The application is for using OpenCode, not configuring it.
