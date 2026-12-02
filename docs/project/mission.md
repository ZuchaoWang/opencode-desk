# Mission

OpenCode Desk makes OpenCode usable by people who do not work in a terminal: researchers, analysts, students, and office professionals who want an AI agent to carry out a task and hand back a result.

## 1. Problem

OpenCode is a powerful agent engine with native support for LLM providers, tool execution, skills, MCP servers, subagents, scheduled tasks, and persistent conversations. Although built for software development, its capabilities suit general-purpose research, investigation, data analysis, and document production just as well. Its interfaces do not.

### 1.1 OpenCode TUI

The terminal interface provides a rich, interactive agent experience, but assumes familiarity with terminal environments, command-line tools, filesystem navigation, and technical configuration. It is also awkward to use from a phone.

For the intended audience, that assumption is the barrier. They want to delegate a task and review the result, not to learn a terminal.

### 1.2 OpenCode native web interface

OpenCode already offers a browser interface, but it remains developer-oriented:

- **Conversation experience** — no simple, familiar chat flow.
- **Project management** — creating and organizing project directories in the browser is not straightforward.
- **File management** — uploading, downloading, replacing, and organizing arbitrary files is not a first-class workflow.
- **Document preview** — limited support for the Word, PowerPoint, Excel, and PDF material that research work produces.
- **Interface complexity** — model selection, agent selection, developer tools, detailed execution views, and many settings get in the way.
- **Multi-user deployment** — independent workspaces, projects, conversations, and personal LLM credentials need deployment and access-control mechanisms of their own.

### 1.3 Integration with existing chat platforms

Another route is to pair OpenCode with a general-purpose chat platform such as Open WebUI and an external execution service such as Open Terminal. It gives a more familiar conversation and better file handling.

The problem is that it does not work reliably, and the cause is complexity. Each added layer — chat platform, terminal bridge, protocol adapter, execution service — brings its own configuration, its own cache, and its own failure modes, and a failure in one surfaces in the interface as something else. Model discovery is the usual casualty: the chat platform must ask the execution side which models exist, across several hops and a cache, and when that probe is slow, times out, or caches a failed answer, the list comes back empty or the next message is refused as unavailable. The user experiences a broken chat and has no way to tell what is wrong.

The other costs follow from the same stack:

- Multiple services and communication layers to deploy and keep alive.
- Redundant conversation and execution state.
- Configuration that has to agree in several places at once.
- Inconvenient project and workspace mapping.
- Behavior that can diverge from native OpenCode.
- More deployment and maintenance work.

## 2. Approach

OpenCode Desk is a lightweight, purpose-built web application on top of OpenCode's native server API. It combines:

- The simplicity of a ChatGPT-like interface.
- The full interactive capability of the OpenCode TUI.
- Intuitive project and conversation organization.
- Convenient file management and document previews.
- Persistent background execution and reliable state recovery.
- Multi-user support with independent workspaces.
- Responsive access from desktop, tablet, and phone.
- Simple, reproducible self-hosting.

Users reach the application through a standard browser, install nothing locally, and never see a terminal or the agent infrastructure. All technical configuration happens server-side.

**OpenCode Desk is designed for using OpenCode, not configuring it.** It is not another coding environment, agent framework, or general-purpose LLM platform.

## 3. Audience

- **Primary users** — researchers, analysts, and office professionals with no terminal experience, working mainly with documents and data.
- **Administrators** — technical owners who deploy the container, provision accounts, and configure OpenCode.

The initial release targets private deployments serving a small number of trusted users.

## 4. Scope

In scope:

- Browser-based conversations with the full set of native agent interactions.
- Projects mapped to OpenCode projects and directories on disk.
- Project file management and read-only document previews.
- Automatic per-project local Git history.
- Multi-user accounts with independent workspaces and personal LLM API keys.
- Background execution with state recovery after disconnection.
- A single-container Docker Compose deployment.

Out of scope:

- Replacing, forking, or patching OpenCode's agent engine.
- A browser IDE, terminal emulator, or document editor.
- Chat attachments.
- An independent conversation database, task scheduler, or execution service.
- Model, agent, skill, MCP, or plugin management from the web interface.
- Public registration, profiles, or account self-service.
- Remote Git remotes or repository management.
- Shared document editing.
- Enterprise-grade multi-tenant execution isolation.

## 5. Success

An administrator can clone the repository, configure the deployment, and start it with Docker Compose. They provision accounts, configure OpenCode and its providers, and hand users a URL.

A user can log in, create a project, upload material, ask an agent to work on it, answer the agent's questions, follow or interrupt a long task, close the browser, come back later, preview the generated document, and download it — from a desktop or a phone, without a terminal.

Rebuilding or upgrading the container preserves configuration, credentials, conversations, project files, and local history.
