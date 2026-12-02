# AGENTS.md

Instructions for coding agents working on OpenCode Desk.

## What this repository is

A self-hosted web frontend for OpenCode, aimed at nontechnical users who research, investigate, analyze data, and produce documents. The repository contains design documents and a low-fidelity UI mockup in `frontend/design/`.

Read [README.md](README.md) and [docs/index.md](docs/index.md) first. Before changing behavior or architecture, read [docs/project/mission.md](docs/project/mission.md) and [docs/implementation/architecture.md](docs/implementation/architecture.md).

## Working principles

- **Native OpenCode only.** Use OpenCode's HTTP API. Do not parse terminal output, wrap `opencode run` subprocesses, add an ACP adapter, read OpenCode's internal database, or patch OpenCode.
- **No duplicate state.** OpenCode owns conversations and execution; the filesystem owns project files; Git owns local history. Do not add a conversation database, event log, message queue, or scheduler.
- **Secrets stay on the server.** Never return stored LLM keys to the browser, never log them, and never pass through a native OpenCode response unexamined.
- **Server-side configuration.** Model, agent, skill, MCP, permission, and account configuration is administered on the server. Do not add settings UI for them.
- **Stay minimal.** The interface shows tool name, status, and duration. Do not surface raw arguments, outputs, reasoning traces, or debug logs.
- **Follow the UI specification for behavior.** Use the mockup to check navigation and interactions. Use Mantine's theme, components, and the planned icon library for the production UI. See [UI design](docs/project/ui_design.md#1-design-principles).
- **Document decisions.** Record project-level decisions in [docs/project/status.md](docs/project/status.md). Update the affected doc when a design or scope decision changes.

## Current stage

Documentation only. Do not create application code until the architecture and integration points are agreed. [docs/project/status.md](docs/project/status.md) lists what comes next.

## Planned repository layout

`docs/` and `frontend/design/` exist. Follow this layout when implementation starts:

```
frontend/            # web interface: source, design mockups, tests
backend/             # application backend: auth, adapter, files, previews, Git
scripts/             # repo-level setup and build scripts
docker/              # Dockerfile and entrypoint
templates/           # example application and per-user OpenCode configuration
compose.yaml         # at the repository root
docs/                # documentation (this repo's current content)
```

The planned deployment keeps the checkout at `/opt/opencode-desk/app/`, with live configuration and user homes in sibling `config/` and `data/` directories. Operators will run Compose from `app/`. See [Deployment](docs/implementation/deploy.md) for the mounts and permissions.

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
