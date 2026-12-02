# OpenCode Desk

**Powerful AI agents. Simple interactions.**

A lightweight, self-hosted web interface for [OpenCode](https://opencode.ai/), built for nontechnical users doing research, investigation, data analysis, and document production.

OpenCode Desk leaves agent execution, conversation state, tools, skills, MCP servers, subagents, and scheduled tasks to OpenCode, and replaces its developer-oriented interfaces with a familiar chat experience: projects and conversations on the left, the conversation in the middle, project files and documents on the right. It works in a desktop or mobile browser and deploys with Docker Compose.

The project is in **design and planning**. There is no runnable code yet.

## Motivation

OpenCode is a capable agent engine, but its terminal interface and its native web interface assume terminal habits, filesystem knowledge, and developer concepts. Researchers, analysts, students, and office professionals who simply want to delegate a task and review the result face an unnecessary barrier.

Integrating OpenCode into an existing chat platform together with an external execution service is an alternative, but it adds services and communication layers, duplicates conversation and execution state, complicates model configuration, and risks drifting from native OpenCode behavior.

OpenCode Desk takes the direct route: a purpose-built web application on top of OpenCode's native V2 HTTP API. No terminal parsing, no `opencode run` wrappers, no protocol adapter, no separate conversation database, and no modifications to OpenCode itself.

## Goals

- A simple, ChatGPT-like interface for asking, steering, and reviewing agent work.
- Full native agent interaction: questions, permission requests, queued and steering messages, interrupts, subagents, and scheduled tasks.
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

The planned deployment is a Dockerfile plus a Docker Compose configuration. The image will contain the frontend, the backend, a pinned OpenCode V2 release, Git, and document conversion dependencies. All persistent data lives in host-mounted directories.

Neither the Dockerfile nor the Compose file exists yet; this is the target for the first release. Once they do, run from the repository root:

```bash
docker compose up -d --build
```

No prebuilt application image or registry is required; the build uses the base image and system packages from public sources. There is no external database and no companion service.

The [deployment specification](docs/implementation/deploy.md) covers the persistent directory layout, ports, adding and changing user accounts, configuring providers and the default model, setting a user's API keys, installing skills, MCP servers, and plugins, HTTPS through a reverse proxy, and backup, restore, upgrade, and rollback. Configuration stays server-side; the web interface only manages a user's own API keys.

## Documentation

| Document | Contents |
|---|---|
| [docs/index.md](docs/index.md) | Documentation map |
| [docs/project/mission.md](docs/project/mission.md) | Problem, audience, approach, scope |
| [docs/project/status.md](docs/project/status.md) | Current stage, decisions, next steps |
| [docs/project/usage_scenarios.md](docs/project/usage_scenarios.md) | Situations the product must handle |
| [docs/project/concepts.md](docs/project/concepts.md) | Vocabulary used across UI and design |
| [docs/project/ui_design.md](docs/project/ui_design.md) | Pages, routes, interaction |
| [docs/implementation/architecture.md](docs/implementation/architecture.md) | System components and state ownership |
| [docs/implementation/tech_stack.md](docs/implementation/tech_stack.md) | Languages, frameworks, toolchain |
| [docs/implementation/deploy.md](docs/implementation/deploy.md) | Container, storage, configuration, operations |
| [AGENTS.md](AGENTS.md) | Instructions for coding agents |

## Status

Design and planning. Compatibility with OpenCode V2 has not been validated yet; see [status](docs/project/status.md) for open questions and next steps.
