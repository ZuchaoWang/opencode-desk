# OpenCode Desk

A self-hosted web interface for [OpenCode](https://opencode.ai/), built for people who work with documents and data and do not use a terminal. Users organize conversations by project, ask an agent to do work, and review the resulting files in a desktop or mobile browser.

The application is implemented: frontend, backend, mock OpenCode server, end-to-end suite, container image, and deployment checks. The [low-fidelity UI mockup](frontend/design/index.html) still demonstrates the main desktop and mobile flows the interface follows; Mantine provides the visual design; see the [UI specification](docs/project/ui_design.md).

## Run it

```sh
git clone <this repository>
cd opencode-desk
docker compose up -d --build
```

Building from source needs Node 24 and a C compiler with the static C library. `bash scripts/build-native.sh` compiles the Landlock confinement program that every Git command and every document conversion runs through; the build stops with a message naming the missing compiler. The test suite also needs `python3`, which drives the confinement program's probes. The image also carries the research runtime the agent skills call — a pinned Python environment, document and OCR tools, a system Chromium with the browser CLIs' browsers baked in, and the npm globals for documents and search — so users install nothing (see [deployment §3.1](docs/implementation/deploy.md#31-the-research-runtime)).

Before the first start, prepare the host side: copy [`templates/config.json`](templates/config.json) into `config/`, which lives beside the checkout (`compose.yaml` mounts `../config`), set the users and password hashes, create each user's `data/` home with the right owners, and add one bind mount per user to `compose.yaml`. The exact commands are in [templates/README.md](templates/README.md) and the [deployment guide](docs/implementation/deploy.md). Build the image on the target host (or a host with the same CPU features); the OpenCode binary is selected at build time. See [status](docs/project/status.md) for what is verified and what is still open.

## Why

OpenCode is a capable agent engine, but its terminal interface and its native web interface assume terminal habits, filesystem knowledge, and developer concepts. Researchers, analysts, students, and office professionals who simply want to delegate a task and review the result face an unnecessary barrier.

OpenCode Desk uses OpenCode's native V2 HTTP API. OpenCode owns execution and conversation history; Desk adds browser access, project navigation, and file management.

## Goals

- A simple, ChatGPT-like interface for asking, correcting, and reviewing agent work.
- Send messages during a turn, stop it, answer questions, and see the status of the agent, its subagents, the project's Git repository, and its automations.
- Projects that map directly to OpenCode projects and plain directories on disk.
- Files exchanged through the project directory, with previews for PDF, Office, Markdown, tables, images, and video and audio.
- Background execution that survives a closed browser, with state recovered from OpenCode's own records.
- Multiple predefined users, each with a separate workspace and administrator-provisioned provider credentials.
- Automatic local Git history per project, with its state shown read-only in Status.
- A reproducible single-container deployment with persistent host storage.

OpenCode Desk is designed for *using* OpenCode, not configuring it. Configuration and account administration stay on the server.

## Non-goals

No model or agent selectors, no browser IDE, no terminal, no file editor, no chat attachments, no public registration, no separate database, no task scheduler, no remote Git management, and no enterprise-grade multi-tenant isolation.

## Deployment

The [deployment specification](docs/implementation/deploy.md) describes one Docker Compose container with a backend and one OpenCode server per predefined user. Each user has a separate Linux account and a bind-mounted home for OpenCode configuration, credentials, conversations, project files, and Git history. Administrators manage accounts and configuration on the server.

## Documentation

Start at [docs/index.md](docs/index.md) for the documentation map. Coding agents have their own instructions in [AGENTS.md](AGENTS.md).

## Status

Implemented against the pinned OpenCode 2.4.3. The remaining checks and open questions are tracked in [status](docs/project/status.md).
