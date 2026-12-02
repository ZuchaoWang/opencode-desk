# Status

Current stage: **design and planning**. No application code, no container, no validation against a running OpenCode deployment yet.

## 1. What exists

- The product definition: [mission](mission.md), [concepts](concepts.md), [usage scenarios](usage_scenarios.md), [UI design](ui_design.md).
- The system outline: [architecture](../implementation/architecture.md), [deployment](../implementation/deploy.md), [tech stack](../implementation/tech_stack.md).
- Repository scaffolding: `.nvmrc`, `.editorconfig`, `biome.json`, `.gitignore`.

## 2. Next

Ordered; each step may change the docs that follow it.

1. **Pin an OpenCode V2 release.** Record the exact version and its OpenAPI document. Everything downstream depends on it.
2. **Validate the compatibility list** in [architecture §7](../implementation/architecture.md). Some items decide the architecture, so they come before any UI work.
3. **Draft the design mockups** for the canonical desktop and mobile states, under `frontend/design/`.
4. **Define the application API contract** between frontend and backend, once the integration surface is known.
5. **Build the backend skeleton**: login, one user, one project, create conversation, send message, stream a reply.
6. **First runnable deployment**: Dockerfile, Compose file, persistent storage, and the OpenCode process inside the container.

## 3. Decisions

Dated, project-level, with the reason. Update an entry rather than adding a contradicting one.

- **2026-12-02 — Documentation first.** Define the product and the system before writing code. The uncertain part is OpenCode V2 behavior, and the design must be validated against a real release before it is built.
- **2026-12-02 — TypeScript across frontend and backend.** One language and one toolchain for a small application with a single operator; a Python backend would add a second dependency system and a second build step for no capability this project needs.
- **2026-12-02 — One container, Docker Compose, no registry.** The stated deployment goal is a single reproducible command. The image carries the pinned OpenCode release and its dependencies; no prebuilt image is published.
- **2026-12-02 — No application database.** Conversations, messages, execution state, and scheduled tasks stay in OpenCode. Duplicating them would create two sources of truth and a synchronization problem.
- **2026-12-02 — One OpenCode server process per user.** Personal LLM credentials and per-user configuration cannot be isolated inside a single process. The cost is memory per active user, and the trade-off must be validated under concurrent use.
- **2026-12-02 — Git per project, no remote.** Local version history is cheap insurance for users who cannot operate Git. The user workspace root is not a repository.
- **2026-12-02 — Files are the only attachment channel.** Uploads go into the project directory and are referenced by relative path. This removes attachment storage, syntax, and cleanup rules.
- **2026-12-02 — Server-side configuration only.** No settings UI for models, agents, skills, MCP servers, or plugins. Keeps the interface small and OpenCode's configuration in one place.
- **2026-12-02 — Docs split per `aqr-doc-pattern`.** No single design document; architecture, deployment, stack, UI, and scenarios are separate files so each can be reviewed and updated on its own.

## 4. Open questions

- **Shared versus per-user OpenCode process.** Chosen per-user, but not validated: session listing across many processes, startup time, and memory on a small host.
- **Where steering and queueing are decided.** The interface presents one send button; whether the backend detects "agent running" itself or asks OpenCode is a design detail to settle with the API contract.
- **Preview cache invalidation** when an agent rewrites a file while it is being previewed. A changed file must always produce a fresh rendering; how staleness is detected is unsettled.
- **Behavior of an interrupted turn after a server restart.** History is durable, but whether the turn resumes, fails, or reports as interrupted must be established before the interface claims any of them. Distinct from recovery after a browser disconnect.
- **Commit boundary for long turns**: one commit at the end of the turn, or one at the end of each file-writing step.
- **PWA scope**: installability and offline shell only, or also a mobile-specific navigation model beyond the drawer.
- **Project renaming.** Native project metadata supports a display name, but session association and file references must be checked first. Deferred, as planned.
