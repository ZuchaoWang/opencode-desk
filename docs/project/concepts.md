# Concepts

Vocabulary used across the product, the UI, and the design documents. Where a UI term hides an OpenCode concept, both are given.

## 1. Organization

```mermaid
flowchart LR
    A["OpenCode Desk"]
    U["User<br/>(multiple)"]
    L["Linux account<br/>(one per user)"]
    H["User Home<br/>config · keys · database"]
    S["OpenCode server<br/>(one per user)"]
    W["Personal Workspace<br/>(one per user)"]
    P["Native OpenCode Project<br/>(multiple per workspace)"]
    C["Conversation<br/>(multiple per project)"]
    F["Project Files &<br/>Local Git History"]
    D["One permanent default<br/>project per workspace"]

    A --> U --> L
    L --> H
    L --> S
    H --> W
    S -.- H
    W --> P
    P --> C
    P --> F
    P -.- D
```

Every user has exactly one Linux account, which owns their home and workspace and runs their OpenCode server; configuration and credentials in the home stay private. Every project sits inside exactly one workspace, every conversation inside exactly one project, and every project's files carry their own local Git history. The application enforces that chain: it serves a user only their own workspace, projects, conversations, and files, and checks ownership on every request.

Linux accounts and per-workspace groups separate users' files. Within a user's account, the seeded permission rules allow reads across that user's workspace and writes only inside the current project. The browser has no permission prompts. Shell commands and symlinks can still cross that boundary. Each account may also use `sudo` inside the container to install software, which reaches everything in the container — see [Deployment §3.2](../implementation/deploy.md#32-software-the-users-install) and the [security boundary](../implementation/architecture.md#6-security-boundary).

## 2. Core vocabulary

| Term | Meaning | Where it appears |
|---|---|---|
| **Login name** | The name a user signs in with. The application maps it to a stable internal ID, so a login name can be an email address without becoming part of a filesystem path. | Login page, deployment configuration |
| **Linux account** | An unprivileged container account. `desk` runs the backend; one account per user, named `user-<id>`, runs that user's OpenCode server. No password, no login shell; may use `sudo` inside the container to install software; invisible in the interface. | Container, process supervision |
| **User home** | The account's home, bind-mounted whole: OpenCode configuration, credentials, state, database, and workspace. Traverse-only to the backend; private directories are readable only by that account. | Filesystem |
| **Workspace** | `~/workspace/` in the user's home. It contains project directories and is shared with `desk` for file management. | Filesystem, backend access checks |
| **OpenCode configuration** | Administrator-seeded settings for permissions, models, agents, commands, skills, providers, MCP servers, and plugins. OpenCode reads the home configuration and any project overrides. | `~/.config/opencode/` and project configuration |
| **Credential store** | The native OpenCode auth store, or a private file referenced from configuration. OpenCode reads it; `desk` does not. | User home |
| **Project** | One directory directly under the user's workspace, mapped to an OpenCode project. The directory name is the project name. | Sidebar, `:projectId` route segment |
| **Default project** | The permanent `default` project provisioned for each user. | Sidebar |
| **Project Overview** | The page with a project's name, **New Chat** action, conversation search, conversation list, and the project's Files and Status panel. | `/projects/:projectId` |
| **Conversation** | One OpenCode session: an ordered exchange of user messages, agent responses, tool activity, questions, and control actions. Always belongs to exactly one project. | Center panel, left panel |
| **Unsaved conversation** | The **New Chat** view before the first message creates an OpenCode session. It already belongs to a project. | `/projects/:projectId/new-chat` |
| **Message** | A user message or an agent response inside a conversation. User messages are plain text. | Center panel |
| **Turn** | One execution of the agent, from a delivered message to idle. A turn may span many tool calls and several messages. | Status view, tool rows, thinking line |
| **Tool activity** | A condensed row for a tool call: tool name, status, duration. Arguments and output are never shown. | Center panel |
| **Thinking line** | The line at the end of the transcript while a turn runs and nothing else reports its progress: the word *Thinking* and the time since the last visible change. | Center panel |
| **Reasoning block** | What the interface shows of one block of the model's reasoning: its duration and its first hundred words, with a link to the whole text. Plain text, never rendered. | Center panel |
| **Steering** | What a normal send does while the agent runs: the agent takes the instruction at its next opportunity instead of waiting for the turn to end. It is runtime behavior, never a user choice. | Composer, implicit |
| **Pending message** | A message the user has sent while the agent is running that the agent has not taken yet. It shows at the end of the transcript in a dimmed user bubble and leaves when the delivered message joins the transcript. It cannot be cancelled or reordered. | Center panel, OpenCode inbox |
| **Automatic retry** | The runtime repeating a failed step without user action. Not shown in the interface. | OpenCode runtime |
| **Subagent** | A child agent session started by the primary agent to work on a part of the task. | Status view |
| **Scheduled task** | An OpenCode automation triggered by time or an event. Desk uses task completion for Git snapshots and lists the project's automations, read-only, in the Status view: what an automation sends or runs is never shown, and there are no controls. | Status view, OpenCode runtime |
| **Question form** | A structured question the agent asks mid-turn; the turn waits for the answer. | Center panel |
| **Permission policy** | Seeded rules that allow reads and tool execution across the user's workspace, including other projects, and writes only inside the current project. Shell commands and symlinks can cross the boundary. | OpenCode configuration |
| **Connection state** | Whether the browser receives live updates from Desk. Desk can separately report that the user's OpenCode server is unavailable. Neither state tells whether a turn ended. | Conversation header |
| **Preview** | A read-only view of a project file, opened from the file browser in the Files panel. Until a file is opened the file browser has the panel to itself, and fills it from 768 px wide and 560 px high. With a file open, the two share the panel in a window at least 768 px wide and 560 px high, each taking half; in a narrower or shorter window, a phone in any orientation or a laptop window cut short, the preview has the panel to itself and **Back** returns to the file browser ([UI design](ui_design.md#47-files)). Plain-text files — including dotfiles, extensionless names, and unknown extensions whose bytes are valid UTF-8 without a NUL byte — render as text; known binary formats show no preview; a CSV or TSV starts as a table with a **View as text** toggle. The backend caches converted Office previews; the browser renders the result. Video and audio play in the browser's own player, and a file the browser cannot decode shows a sentence instead. | Files panel |
| **Local version history** | The per-project Git repository and its commits. Users do not manage it; the Status view shows the repository's branch, remote and uncommitted changes, read-only. | Filesystem, Status view |

## 3. Terms that differ from OpenCode

- **Conversation vs session.** The UI says *conversation*; OpenCode says *session*. One conversation is one session. Navigation uses an identifier in the URL; users select conversations by title.
- **Project vs location.** OpenCode binds a session to a location, which is a directory and resolves to a project. The UI's *project* is that directory; the user does not see locations.
- **Agent vs assistant message.** The UI says *agent* for the running entity and *assistant response* for what it writes. There is no agent picker.
- **Status vs execution state.** "Running" is an execution fact from OpenCode. "Connected" is a transport fact about this browser. The two must never be conflated in the interface.
- **Files panel vs user workspace.** The *Files panel* is the right-hand panel that shows the open page's project files: a conversation's, New Chat's, or the Project Overview's. The *user workspace* is the root directory holding all of one user's projects. Documents say "Files panel" when they mean the UI.

## 4. What "project-oriented" means

- A conversation always belongs to a project, so files always have a home.
- The Files panel follows the open page's project without an extra selection step: a conversation's, New Chat's, or the Project Overview's.
- Creating a conversation from inside a project does not ask for a project again.
- Two users may both have a project called `analysis`; they are unrelated directories.

## 5. What the product does not expose

No model or agent selection, session management, locations, tool arguments or output, skills, MCP servers, permission rules, configuration files, Git operations, automation prompts or commands, or provider credentials. These exist in the system but are not part of the interface vocabulary, and users do not manage their keys through it.
