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

The agent's permission policy is part of that boundary: it allows operations inside the project workspace and denies them outside it, so the interface never asks a user to approve an operation. Users are separated by Linux accounts and per-workspace groups, so a policy bypass reaches only that user's own account, not another user's private files or workspace. Inside an account the policy is not an operating-system sandbox. See [architecture §6](../implementation/architecture.md).

## 2. Core vocabulary

| Term | Meaning | Where it appears |
|---|---|---|
| **Login name** | The public name a user signs in with. Mapped in the deployment configuration to an internal account and never used in a path, so it can be an email or display name. | Login page, deployment configuration |
| **Linux account** | An unprivileged container account. `desk` runs the backend; one account per user, named `user-<id>`, runs that user's OpenCode server. No password, no login shell, no sudo; invisible in the interface. | Container, process supervision |
| **User home** | The account's home, bind-mounted whole: OpenCode configuration, credentials, state, database, and workspace. Traverse-only to the backend; private directories are readable only by that account. | Filesystem |
| **Workspace** | `~/workspace` in the user's home, holding their projects. Each has its own group, whose members are `desk` and the owning user, plus ACLs. Holds no configuration or credentials. | Filesystem, backend access checks |
| **OpenCode configuration** | Files that set permissions, models, agents, commands, skills, providers, MCP servers, plugins, and limits for a user. They live in `~/.config/opencode` in the user's home, with optional project `.opencode/` overrides. The operator seeds them; the user may change them. OpenCode reads them; the backend never does. Not part of the interface. | Filesystem, server configuration |
| **Credential store** | The user's native OpenCode auth store in their home, or a file their configuration references. Read by that user's OpenCode server at startup; the backend never reads it. | User home |
| **Project** | One directory directly under the user's workspace, and one native OpenCode project. Its directory name is the project name, and the application never renames it. Unit of file organization and local history. | Left panel, workspace panel, `<project>` route segment |
| **Default project** | Permanent project every user starts with, for questions that belong nowhere in particular. Like every project, it cannot be renamed, and it cannot be removed. | Left panel, first entry under the user |
| **Project page** | The overview of one project: its name, a *New chat* action, a conversation search field, and the full conversation list. | Middle content area, `/projects/:projectId` |
| **Conversation** | One OpenCode session: an ordered exchange of user messages, agent responses, tool activity, questions, and control actions. Always belongs to exactly one project. | Center panel, left panel |
| **Unsaved conversation** | The *New chat* view: a conversation interface bound to a project with no OpenCode session behind it. The first message creates the session. | Middle content area, `/projects/:projectId/new-chat` |
| **Message** | A user message or an agent response inside a conversation. User messages are plain text. | Center panel |
| **Turn** | One execution of the agent, from a delivered message to idle. A turn may span many tool calls and several messages. | Status view, tool rows |
| **Tool activity** | A condensed row for a tool call: tool name, status, duration. Arguments and output are never shown. | Center panel |
| **Steering** | What a normal send does while the agent runs: the agent takes the instruction at its next opportunity instead of waiting for the turn to end. It is runtime behavior, never a user choice. | Composer, implicit |
| **Pending message** | A message the user has sent that the agent has not taken yet. Visible in Status, but not cancellable or reorderable. | Status panel |
| **Automatic retry** | The runtime repeating a failed step without user action. Shown as status, including the attempt when reported. | Status panel |
| **Subagent** | A child agent session started by the primary agent to work on a part of the task. | Status view |
| **Scheduled task** | A time- or event-triggered action attached to a project or conversation. Native OpenCode term: *automation*. | Status view |
| **Question form** | A structured question the agent asks mid-turn; the turn waits for the answer. | Center panel |
| **Permission policy** | Rules that allow the agent to operate inside the project workspace and deny operations outside it, carried in the user's OpenCode configuration. Users never approve or reject. | `~/.config/opencode` |
| **Connection health** | Whether the browser currently receives live updates. Independent of execution state. | Status view, an indicator |
| **Preview** | A read-only rendering of a project file produced for the browser and cached on the server. | Workspace panel |
| **Local version history** | The per-project Git repository and its commits. Users do not manage it. | Filesystem, invisible in the UI |

## 3. Terms that differ from OpenCode

- **Conversation vs session.** The UI says *conversation*; OpenCode says *session*. One conversation is one session. The UI never exposes session IDs.
- **Project vs location.** OpenCode binds a session to a location, which is a directory and resolves to a project. The UI's *project* is that directory; the user does not see locations.
- **Scheduled task vs automation.** The UI says *scheduled task*; the API calls it an automation.
- **Agent vs assistant message.** The UI says *agent* for the running entity and *assistant response* for what it writes. There is no agent picker.
- **Status vs execution state.** "Running" is an execution fact from OpenCode. "Connected" is a transport fact about this browser. The two must never be conflated in the interface.
- **Workspace panel vs user workspace.** The *workspace panel* is the right-hand panel that shows the open conversation's project files. The *user workspace* is the root directory holding all of one user's projects. Documents say "workspace panel" when they mean the UI.

## 4. What "project-oriented" means

- A conversation always belongs to a project, so files always have a home.
- The workspace panel follows the conversation's project without an extra selection step.
- Creating a conversation from inside a project does not ask for a project again.
- Deleting a conversation leaves project files alone.
- Two users may both have a project called `analysis`; they are unrelated directories.

## 5. What the product does not expose

No model or agent selection, session management, locations, tool arguments or output, skills, MCP servers, permission rules, configuration files, Git operations, or provider credentials. These exist in the system but are not part of the interface vocabulary, and users do not manage their keys through it.
