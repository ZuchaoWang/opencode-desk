# Mission

OpenCode Desk makes OpenCode usable by people who do not work in a terminal: researchers, analysts, students, and office professionals who want an AI agent to carry out a task and hand back a result.

## 1. Problem

OpenCode can run tools, work with files, and continue conversations across sessions. Its terminal and web interfaces are designed for developers. The people Desk serves need a browser workflow centered on asking a question, supplying files, and reviewing the result.

A general-purpose chat platform plus an execution service can provide a familiar chat screen. That setup adds services to maintain, can duplicate conversation state, and makes failures such as model discovery harder to diagnose.

## 2. Approach

OpenCode Desk uses OpenCode's native HTTP API for execution and conversation history. It provides project navigation, file management, document previews, and a chat interface for desktop and mobile browsers. Users install nothing locally. Administrators configure OpenCode on the server.

## 3. Audience

- **Primary users** — researchers, analysts, students, and office professionals who work mainly with documents and data.
- **Administrators** — technical owners who deploy the container, provision accounts, and configure OpenCode.

The initial release targets private deployments serving a small number of trusted users.

## 4. Scope

In scope:

- Browser-based conversations with Send, Stop, and question forms, plus status for agent work, subagents, and scheduled tasks.
- Projects mapped to OpenCode projects and directories on disk.
- Project file management and read-only document previews.
- Automatic per-project local Git history.
- Multiple predefined accounts with independent workspaces and administrator-provisioned provider credentials.
- Background execution with state recovery after disconnection.
- A single-container Docker Compose deployment.

Out of scope:

- Replacing, forking, or patching OpenCode's agent engine.
- A browser IDE, terminal emulator, or document editor.
- Chat attachments.
- An independent conversation database, task scheduler, or execution service.
- Model, agent, skill, MCP, or plugin management from the web interface.
- Public registration, profiles, or account self-service.
- Git remotes or repository management in the browser.
- Shared document editing.
- Enterprise-grade multi-tenant execution isolation.

## 5. Success

An administrator can clone the repository, configure the deployment, and start it with Docker Compose. They provision accounts, configure OpenCode and its providers, and hand users a URL.

A user can log in, create a project, upload material, ask an agent to work on it, answer the agent's questions, follow or interrupt a long task, close the browser, come back later, preview the generated document, and download it — from a desktop or a phone, without a terminal.

Rebuilding or upgrading the container preserves configuration, credentials, conversations, project files, and local history.
