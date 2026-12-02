# OpenCode Desk

**Powerful AI agents. Simple interactions.**

A lightweight, self-hosted web interface for [OpenCode](https://opencode.ai/), built for nontechnical users doing research, investigation, data analysis, and document production.

OpenCode Desk leaves agent execution, conversation state, tools, skills, MCP servers, subagents, and scheduled tasks to OpenCode, and replaces its developer-oriented interfaces with a familiar chat experience: projects and conversations on the left, the conversation in the middle, project files and documents on the right. It works in a desktop or mobile browser and deploys with Docker Compose.

The project is in **design and planning**. There is no runnable code yet.

## Motivation

OpenCode is a capable agent engine, but its terminal interface and its native web interface assume terminal habits, filesystem knowledge, and developer concepts. Researchers, analysts, students, and office professionals who simply want to delegate a task and review the result face an unnecessary barrier.

Integrating OpenCode into an existing chat platform together with an external execution service is an alternative, but each added layer brings its own configuration and failure modes. The result is unreliable in practice — model discovery commonly fails — and conversation and execution state get duplicated along the way.

OpenCode Desk takes the direct route: a purpose-built web application on top of OpenCode's native V2 HTTP API. No terminal parsing, no `opencode run` wrappers, no protocol adapter, no separate conversation database, and no modifications to OpenCode itself.

## Goals

- A simple, ChatGPT-like interface for asking, correcting, and reviewing agent work.
- Full native agent interaction: questions, messages sent mid-run, interrupts, subagents, and scheduled tasks.
- Projects that map directly to OpenCode projects and plain directories on disk.
- Files exchanged through the project directory, with document previews for PDF, Office, Markdown, tables, and images.
- Background execution that survives a closed browser, with state recovered from OpenCode's own records.
- Multiple predefined users, each with their own workspace and LLM API keys.
- Automatic local Git history per project, invisible to the user.
- A reproducible single-container deployment with persistent host storage.

OpenCode Desk is designed for *using* OpenCode, not configuring it. Configuration and account administration stay on the server.

## Non-goals

No model or agent selectors, no browser IDE, no terminal, no file editor, no chat attachments, no public registration, no separate database, no task scheduler, no remote Git management, and no enterprise-grade multi-tenant isolation.

## Deployment

The planned deployment is a Dockerfile plus a Docker Compose configuration. The image will contain the frontend, the backend, a pinned OpenCode V2 release, a process supervisor, Git, and document conversion dependencies. Each predefined user gets a locked Linux account, a home with private configuration and credentials, and one persistent OpenCode server. Each home is bind-mounted whole, so configuration, credentials, database, workspace, and Git history persist together; the backend runs as `desk`, reaches the servers on loopback, and can reach only each workspace. All persistent data lives in host-mounted directories.

Neither the Dockerfile nor the Compose file exists yet; this is the target for the first release. Once they do, run from the repository root:

```bash
docker compose up -d --build
```

No prebuilt application image or registry is required; the build uses the base image and system packages from public sources. There is no external database and no companion service.

The [deployment specification](docs/implementation/deploy.md) covers the persistent directory layout, ports, adding and changing user accounts, configuring providers and the default model, setting a user's API keys, installing skills, MCP servers, and plugins, HTTPS through a reverse proxy, and backup, restore, upgrade, and rollback. Configuration stays server-side, including each user's provider keys; the web interface has no configuration or key management.

## Documentation

Start at [docs/index.md](docs/index.md) for the documentation map. Coding agents have their own instructions in [AGENTS.md](AGENTS.md).

## Status

Design and planning. Compatibility with OpenCode V2 has not been validated yet; see [status](docs/project/status.md) for decisions and next steps.
