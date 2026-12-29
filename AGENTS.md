# AGENTS.md

Instructions for coding agents working on OpenCode Desk.

## What this repository is

A self-hosted web frontend for OpenCode, aimed at nontechnical users who research, investigate, analyze data, and produce documents. The application is implemented: `frontend/` and `backend/` carry the product and its tests, `docker/` and `compose.yaml` the single-container deployment, and `docs/` with the low-fidelity mockup in `frontend/design/` the design record.

Read [README.md](README.md) and [docs/index.md](docs/index.md) first. Before changing behavior or architecture, read [docs/project/mission.md](docs/project/mission.md) and [docs/implementation/architecture.md](docs/implementation/architecture.md).

## Working principles

- **Native OpenCode only.** Use OpenCode's HTTP API. Do not parse terminal output, wrap `opencode run` subprocesses, add an ACP adapter, read OpenCode's internal database, or patch OpenCode.
- **No duplicate state.** OpenCode owns conversations and execution; the filesystem owns project files; Git owns local history. Do not add a conversation database, event log, message queue, or scheduler.
- **Secrets stay on the server.** Never return stored LLM keys to the browser, never log them, and never pass through a native OpenCode response unexamined.
- **Server-side configuration.** Model, agent, skill, MCP, permission, and account configuration is administered on the server. Do not add settings UI for them.
- **Stay minimal.** The interface shows tool name, status, and duration, and a block of the model's reasoning as one row that says it thought and for how long. Do not surface raw arguments, outputs, or debug logs.
- **Follow the UI specification for behavior.** Use the mockup to check navigation and interactions. Use Mantine's theme, components, and the planned icon library for the production UI. See [UI design](docs/project/ui_design.md#1-design-principles).
- **Document decisions.** Record project-level decisions in [docs/project/status.md](docs/project/status.md). Update the affected doc when a design or scope decision changes.

## Current stage

Implemented against the pinned OpenCode 2.6.7: the app, tests, container, and deployment checks exist, and every task and the whole branch have been reviewed. What comes next is release preparation. [docs/project/status.md](docs/project/status.md) lists the current decisions and open items.

## Repository layout

```
frontend/            # web interface: source, tests, and the design mockups in frontend/design/
backend/             # application backend: auth, adapter, files, previews, Git
scripts/             # repo-level setup, build, test, and deployment scripts
docker/              # Dockerfile and entrypoint
templates/           # example application and per-user OpenCode configuration
compose.yaml         # at the repository root
docs/                # documentation
```

The deployment keeps the checkout at `/opt/opencode-desk/app/`, with live configuration and user homes in sibling `config/` and `data/` directories. Operators run Compose from `app/`. See [Deployment](docs/implementation/deploy.md) for the mounts and permissions.

## Commands

All scripts run from the repository root and are additive-safe to re-run.

| Command | What it does |
|---|---|
| `bash scripts/setup.sh` | Install dependencies from the lockfile (`npm ci`). |
| `bash scripts/check.sh` | Lint (Biome), type-check, and unit/route tests — run before every commit. |
| `bash scripts/build.sh` | Compile `shared/` and `backend/`, build `frontend/` into `frontend/dist/`. |
| `bash scripts/lint.sh` | Biome check. |
| `bash scripts/format.sh` | Fix formatting and safe lint findings with Biome. |
| `bash scripts/typecheck.sh` | TypeScript project checks only. |
| `bash scripts/test.sh` | Vitest unit and route tests. |
| `bash scripts/e2e.sh [playwright args]` | Build, start two mock OpenCode servers plus the backend on a throwaway tree, run the Playwright end-to-end suite (desktop and mobile), tear everything down. |
| `bash scripts/e2e-visual.sh` | The same stack; capture the canonical screenshots on both viewports into `test-output/e2e-visual/` with a `manifest.json`. |
| `bash scripts/dev.sh` | The development stack: mock OpenCode server, backend, and Vite with its `/api` proxy. Everything local lives under `test-output/dev/`. |
| `bash scripts/build-contract.sh` | Compile the shared contract when its build output is missing or stale; a fresh checkout needs this before typecheck or test. |
| `bash scripts/build-native.sh` | Compile the Landlock confinement program to `backend/dist/native/desk-confine` when it is missing or stale. `scripts/build.sh`, `scripts/dev.sh`, and `scripts/test.sh` call it, so a fresh checkout has it before the tests. |
| `bash scripts/test-deploy.sh [--no-build]` | Build the image and run the packaged-deployment checks (needs `sudo -n docker`; set `BASE_IMAGE` for a registry mirror). |
| `bash scripts/hash-password.sh [password]` | Print a scrypt hash for `config.json`; without an argument the password is read without echo. |

Failed Playwright tests leave artifacts in `frontend/test-results/` (git-ignored). The runner prints with the list reporter and writes no HTML report.

## Conventions

- Node 24 (`.nvmrc`), TypeScript everywhere, Biome for lint and format (`biome.json`). A C compiler with the static C library is a build prerequisite: it compiles the confinement program. The test suite needs `python3`, which drives that program's probes.
- Files `kebab-case`; components `PascalCase`; functions and variables `camelCase`.
- Docs in English, Markdown, `-` bullets, Mermaid for diagrams. Keep each doc short enough to review in one pass.
- Commit to `dev`. Documentation-only changes may go directly to `main`.

## Tooling notes

- Skills that shape this project: `aqr-project-principle` (working standards), `aqr-doc-pattern` (doc layout and content), `aqr-code-pattern` (code and repo defaults).
- The application targets a pinned OpenCode V2 release. When the pin changes, re-check the compatibility list in [docs/implementation/architecture.md](docs/implementation/architecture.md) and update the design where behavior differs.
