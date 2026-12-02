# OpenCode Desk

A planned self-hosted web interface for [OpenCode](https://opencode.ai/), built for people who work with documents and data and do not use a terminal. Users organize conversations by project, ask an agent to do work, and review the resulting files in a desktop or mobile browser.

The project is in **design and planning**. The [low-fidelity UI mockup](frontend/design/index.html) demonstrates the main desktop and mobile flows. The planned app will follow those flows and use Mantine for its visual design; see the [UI specification](docs/project/ui_design.md). The application and deployment scripts have yet to be built.

## Motivation

OpenCode is a capable agent engine, but its terminal interface and its native web interface assume terminal habits, filesystem knowledge, and developer concepts. Researchers, analysts, students, and office professionals who simply want to delegate a task and review the result face an unnecessary barrier.

OpenCode Desk uses OpenCode's native V2 HTTP API. OpenCode owns execution and conversation history; Desk adds browser access, project navigation, and file management.

## Goals

- A simple, ChatGPT-like interface for asking, correcting, and reviewing agent work.
- Send messages during a turn, stop it, answer questions, and see the status of the agent and its subagents.
- Projects that map directly to OpenCode projects and plain directories on disk.
- Files exchanged through the project directory, with document previews for PDF, Office, Markdown, tables, and images.
- Background execution that survives a closed browser, with state recovered from OpenCode's own records.
- Multiple predefined users, each with a separate workspace and administrator-provisioned provider credentials.
- Automatic local Git history per project, invisible to the user.
- A reproducible single-container deployment with persistent host storage.

OpenCode Desk is designed for *using* OpenCode, not configuring it. Configuration and account administration stay on the server.

## Non-goals

No model or agent selectors, no browser IDE, no terminal, no file editor, no chat attachments, no public registration, no separate database, no task scheduler, no remote Git management, and no enterprise-grade multi-tenant isolation.

## Deployment

The [deployment specification](docs/implementation/deploy.md) describes one Docker Compose container with a backend and one OpenCode server per predefined user. Each user has a separate Linux account and a bind-mounted home for OpenCode configuration, credentials, conversations, project files, and Git history. Administrators manage accounts and configuration on the server.

## Documentation

Start at [docs/index.md](docs/index.md) for the documentation map. Coding agents have their own instructions in [AGENTS.md](AGENTS.md).

## Status

A release pin and full OpenCode compatibility check are still pending. See [status](docs/project/status.md) for decisions and next steps.
