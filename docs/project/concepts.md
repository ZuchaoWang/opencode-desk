# Concepts

Vocabulary used across the product, the UI, and the design documents. Where a UI term hides an OpenCode concept, both are given.

## 1. Organization

```mermaid
flowchart LR
    A["OpenCode Desk"]
    U["User<br/>(multiple)"]
    W["Personal Workspace<br/>(one per user)"]
    P["Native OpenCode Project<br/>(multiple per workspace)"]
    C["Conversation<br/>(multiple per project)"]
    F["Project Files &<br/>Local Git History"]
    D["One permanent default<br/>project per workspace"]

    A --> U --> W --> P
    P --> C
    P --> F
    P -.- D
```

Every user has exactly one workspace, every project sits inside exactly one workspace, every conversation inside exactly one project, and every project's files carry their own local Git history. The application enforces that chain: it serves a user only their own workspace, projects, conversations, and files, and checks ownership on every request.

That is a boundary on what the application shows, not on what the operating system allows. Agents run under a single service account in a single container, so an agent using ordinary tools can reach files outside its user's workspace. Separating what agents can read requires separate operating-system accounts or containers; the application does not promise it. See [architecture §6](../implementation/architecture.md).

## 2. Core vocabulary

| Term | Meaning | Where it appears |
|---|---|---|
| **Workspace** | The permanent directory owner for one user; contains that user's projects and nothing else. | Filesystem, backend access checks |
| **Project** | One directory in a user's workspace and one native OpenCode project. Unit of file organization and local history. | Left panel, workspace panel, `<project>` route segment |
| **Default project** | Permanent project every user starts with, for questions that belong nowhere in particular. Cannot be renamed or removed in the UI. | Left panel, first entry under the user |
| **Project page** | The overview of one project: its name, a *New chat* action, a conversation search field, and the full conversation list. | Middle content area, `/projects/:projectId` |
| **Conversation** | One OpenCode session: an ordered exchange of user messages, agent responses, tool activity, questions, and control actions. Always belongs to exactly one project. | Center panel, left panel |
| **Unsaved conversation** | The *New chat* view: a conversation interface bound to a project with no OpenCode session behind it. The first message creates the session. | Middle content area, `/projects/:projectId/new-chat` |
| **Message** | A user message or an agent response inside a conversation. User messages are plain text. | Center panel |
| **Turn** | One execution of the agent, from a delivered message to idle. A turn may span many tool calls and several messages. | Status view, tool rows |
| **Tool activity** | A condensed row for a tool call: tool name, status, duration. Arguments and output are never shown. | Center panel |
| **Steering** | What a normal send does while the agent runs: the agent takes the instruction at its next opportunity instead of waiting for the turn to end. The user does not choose it. | Composer, implicit |
| **Queued message** | A message deliberately held back until the current execution finishes, through the composer's queue action or by switching a pending message. | Composer queue action, status panel |
| **Pending message** | A message the user has sent that the agent has not taken yet. Visible, cancellable, and switchable between steering and queued. | Composer area, status panel |
| **Subagent** | A child agent session started by the primary agent to work on a part of the task. | Status view |
| **Scheduled task** | A time- or event-triggered action attached to a project or conversation. Native OpenCode term: *automation*. | Status view |
| **Question form** | A structured question the agent asks mid-turn; the turn waits for the answer. | Center panel |
| **Permission request** | A request to perform an operation that the configured policy does not allow automatically. | Center panel |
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
