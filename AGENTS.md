# AGENTS.md

Instructions for coding agents working on OpenCode Desk.

## What this repository is

A self-hosted web frontend for OpenCode, aimed at nontechnical users who research, investigate, analyze data, and produce documents. The project is in design and planning: the documentation is the deliverable, and there is no application code yet.

Read [README.md](README.md) and [docs/index.md](docs/index.md) first. Before changing behavior or architecture, read [docs/project/mission.md](docs/project/mission.md) and [docs/implementation/architecture.md](docs/implementation/architecture.md).

## Working principles

- **Native OpenCode only.** Use OpenCode's HTTP API. Do not parse terminal output, wrap `opencode run` subprocesses, add an ACP adapter, read OpenCode's internal database, or patch OpenCode.
- **No duplicate state.** OpenCode owns conversations and execution; the filesystem owns project files; Git owns local history. Do not add a conversation database, event log, message queue, or scheduler.
- **Secrets stay on the server.** Never return stored LLM keys to the browser, never log them, and never pass through a native OpenCode response unexamined.
- **Server-side configuration.** Model, agent, skill, MCP, permission, and account configuration is administered on the server. Do not add settings UI for them.
- **Stay minimal.** The interface shows tool name, status, and duration. Do not surface raw arguments, outputs, reasoning traces, or debug logs.
- **Document decisions.** Record project-level decisions in [docs/project/status.md](docs/project/status.md). Update the affected doc when a design or scope decision changes.

## Current stage

Documentation only. Do not create application code until the architecture and integration points are agreed. [docs/project/status.md](docs/project/status.md) lists what comes next.

## Planned repository layout

Not yet created. Documents describe this layout; follow it when implementation starts.

```
frontend/            # web interface: source, design mockups, tests
backend/             # application backend: auth, adapter, files, previews, Git
scripts/             # repo-level setup and build scripts
docker/              # Dockerfile and entrypoint
templates/           # example app, users, and OpenCode configuration
compose.yaml         # at the repository root
docs/                # documentation (this repo's current content)
```

`docker compose up -d --build` runs from the repository root, where `compose.yaml` sits. Live data does not live in the checkout: `config/` and `data/` are deployment paths outside the repository and are ignored by Git. The host holds only `app/`, `config/`, and `data/`; server passwords, previews, and logs stay container-local. The `templates/` directory holds the examples an operator copies there.

## Commands

None yet. When code exists, document install, dev, build, test, lint, and format commands here, and add scripts to `scripts/` rather than long command lines.

## Conventions

- Node 24 (`.nvmrc`), TypeScript everywhere, Biome for lint and format (`biome.json`).
- Files `kebab-case`; components `PascalCase`; functions and variables `camelCase`.
- Docs in English, Markdown, `-` bullets, Mermaid for diagrams. Keep each doc short enough to review in one pass.
- Commit to `dev`. Documentation-only changes may go directly to `main`.

## Tooling notes

- Skills that shape this project: `aqr-project-principle` (working standards), `aqr-doc-pattern` (doc layout and content), `aqr-code-pattern` (code and repo defaults).
- The application targets a pinned OpenCode V2 release. When the pin changes, re-check the compatibility list in [docs/implementation/architecture.md](docs/implementation/architecture.md) and update the design where behavior differs.
