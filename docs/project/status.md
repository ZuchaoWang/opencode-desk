# Status

Current stage: **design and planning**. No application code, no container, no validation against a running OpenCode deployment yet.

## 1. What exists

- The product definition: [mission](mission.md), [concepts](concepts.md), [usage scenarios](usage_scenarios.md), [UI design](ui_design.md).
- The system outline: [architecture](../implementation/architecture.md), [deployment](../implementation/deploy.md), [tech stack](../implementation/tech_stack.md).
- Repository scaffolding: `.nvmrc`, `.editorconfig`, `biome.json`, `.gitignore`.
- A UI prototype at `frontend/design/` (HTML, CSS, and JS in separate files) covering the canonical pages and states: home, project overview, conversation, new chat, files, status, file preview, settings, and the mobile views.

## 2. Next

Ordered; each step may change the docs that follow it.

1. **Pin an OpenCode V2 release.** Record the exact version and its OpenAPI document. Everything downstream depends on it.
2. **Validate the compatibility list** in [architecture §7](../implementation/architecture.md). Some items decide the architecture, so they come before any UI work.
3. **Review the UI prototype** in `frontend/design/` against the design specification, then keep it as the visual reference for implementation.
4. **Define the application API contract** between frontend and backend, once the integration surface is known.
5. **Build the backend skeleton**: login, one user, one project, create conversation, send message, stream a reply.
6. **First runnable deployment**: Dockerfile, Compose file, persistent storage, and the OpenCode process inside the container.

## 3. Decisions

Dated, project-level, with the reason. Update an entry rather than adding a contradicting one.

- **2026-12-02 — Documentation first.** Define the product and the system before writing code. The uncertain part is OpenCode V2 behavior, and the design must be validated against a real release before it is built.
- **2026-12-02 — TypeScript across frontend and backend.** One language and one toolchain for a small application with a single operator; a Python backend would add a second dependency system and a second build step for no capability this project needs.
- **2026-12-02 — One container, Docker Compose, no registry.** The stated deployment goal is a single reproducible command. The image carries the pinned OpenCode release and its dependencies; no prebuilt image is published.
- **2026-12-02 — No application database.** Conversations, messages, execution state, and scheduled tasks stay in OpenCode. Duplicating them would create two sources of truth and a synchronization problem.
- **2026-12-02 — One OpenCode server process per user.** Personal LLM credentials and per-user configuration cannot be isolated inside a single process. The cost is memory per active user; startup time, memory, and session listing across processes are checked in the compatibility list ([architecture §7](../implementation/architecture.md)).
- **2026-12-02 — Git per project, no remote.** Local version history is cheap insurance for users who cannot operate Git. The user workspace root is not a repository.
- **2026-12-02 — Files are the only attachment channel.** Uploads go into the project directory and are referenced by relative path. This removes attachment storage, syntax, and cleanup rules.
- **2026-12-02 — Server-side configuration only.** No settings UI for models, agents, skills, MCP servers, plugins, or personal API keys. Users do not manage their own credentials; the administrator does. Keeps the interface small and OpenCode's configuration out of it. The backend's own files hold accounts and deployment settings; it writes no OpenCode configuration. OpenCode configuration is files: a root-owned managed policy in `/etc/opencode` with permissions, hard-deny policies, the provider, MCP, and plugin allowlists, and the definition of every allowed provider, MCP server, and plugin; and a per-user `.opencode/` at the workspace root with the default model, agents, commands, and skills. MCP and plugin definitions stay managed rather than in the workspace, because an allowlist matches a name or path and would not stop a workspace entry from repointing an allowed name at another command or endpoint. V2 has no configuration write API for these settings. OpenCode reloads workspace configuration changes live; the managed file is installed at startup, so a change to its host copy needs a container restart.
- **2026-12-02 — Docs split per `aqr-doc-pattern`.** No single design document; architecture, deployment, stack, UI, and scenarios are separate files so each can be reviewed and updated on its own.
- **2026-12-02 — Mantine is the UI component library.** One system covers desktop and mobile through `AppShell`, `Drawer`, tabs, menus, and forms, so the frontend does not need Ant Design plus `antd-mobile` or hand-built accessible primitives. The prototype is a behavioural reference, not a pixel target: the implementation keeps the pages, routes, and interactions described in the UI design while using Mantine's layout and theme for a professional appearance.
- **2026-12-02 — Send, Stop, and question answers are the only user controls.** A send goes to OpenCode with its steer delivery mode: applied at the next opportunity during a running turn, or starting a turn when idle. Steering, queueing, and context compaction are runtime behavior; the interface neither names nor exposes them. Pending messages and automatic retries are visible in Status but cannot be cancelled, reordered, or started by hand. The backend does not infer "running" from timers or browser connections, because that would be a second, less accurate copy of state OpenCode already holds. Confirm delivery and retry reporting on the pinned release.
- **2026-12-02 — Permissions are predefined and workspace-bounded.** The deployment configures the agent to work freely inside the project workspace and to deny operations outside it. Users never approve or reject an operation. Enforcing this at the tool boundary, including shell commands and symlinks, is a compatibility check; the operating-system isolation limit between users is separate and described in architecture §6.
- **2026-12-02 — Preview freshness follows the source file.** A preview is regenerated when the file's modification time or size differs from what was recorded at conversion, and an open preview refreshes after a file-change event. No time-to-live and no background scanner: project files change only when a user or an agent writes them, and both are known events.
- **2026-12-02 — One commit per turn, not per step.** A turn commits once when it ends; explicit file operations commit on their own. Intermediate steps are churn, an agent may rewrite the same file several times in one turn, and the restore point a user wants is "the state when the agent stopped".
- **2026-12-02 — A restart never resumes silently.** After a restart the interface re-reads the session and reports the outcome OpenCode recorded. If the turn did not finish, the interface says so and shows any runtime retry; it never claims or attempts resumption. Whether OpenCode can resume an interrupted turn is unvalidated, and a UI that guesses either way misleads.
- **2026-12-02 — The project folder is the project; neither is renamed.** A project is a directory directly under the user's workspace and its directory name is the name shown in the interface. The application never renames the project or its directory; files and subdirectories inside it can still be renamed, but the project root cannot. OpenCode 2.4.3 exposes `PATCH /api/project/{id}` for `name` and `canonical`, and `POST /api/session/{id}/move`. A tested directory rename plus canonical update left the session at its old `location.directory`, so it no longer appeared under the new path. Moving the session fixed that, but assigned it to a new project ID and left the old project record listing the same canonical path; no project delete is exposed. A safe rename needs a migration for root and child sessions plus cleanup of the stale record, so it stays out of the initial release.
- **2026-12-02 — Projects are the navigation unit.** The sidebar has one New Project action and lists conversations per project; a conversation starts from its project page or from the New Chat view. A global New chat would force a project picker on every start, and the project is what determines the working directory. Five conversations stay visible per project, with Show more opening the overview.
- **2026-12-02 — New chat creates no session until the first message.** An abandoned New chat view leaves nothing behind. Empty sessions in the list are noise the user cannot explain.
- **2026-12-02 — Settings holds language and logout only.** The language choice is stored in the browser and applies to interface labels; logging out discards the session token. Everything else is configured outside the interface, in deployment files or the workspace's OpenCode configuration, so a settings page with more would duplicate that configuration or promise control the deployment does not grant.
- **2026-12-02 — The browser stores the session token in localStorage.** The backend issues a signed token with an expiry; the browser sends it as a bearer header, and there is no server-side session store. The signing key is generated at startup, so a restart signs everyone out. To keep the token away from page scripts, agent output is rendered as Markdown with raw HTML disabled, an allowlist sanitizer, and restricted link and image schemes, under a Content Security Policy. Any XSS that still runs can read the token; the sanitizer and the policy are required controls, not optional hardening.
- **2026-12-02 — Language switching affects labels only.** Conversations, project names, and file names are user content and stay as written. Translating them would misrepresent what the agent sees on disk.
- **2026-12-02 — PWA is installable, app shell only.** The app installs to a home screen and loads its shell from cache; there is no offline data and no offline execution, and mobile navigation stays the drawer plus full-view pattern from the UI design. Execution is server-side, and cached conversations would duplicate state.

## 4. Open questions

None open at the design level: every question this document carried is now a decision above. What remains is empirical, and belongs to the compatibility list in [architecture §7](../implementation/architecture.md), starting with the pinned OpenCode release.

If a check contradicts a decision, amend that entry and note what changed. A question only reopens when a check fails, not because it feels uncertain.
