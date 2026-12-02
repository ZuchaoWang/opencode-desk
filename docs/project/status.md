# Status

Current stage: **design and planning**. The design and static UI prototype exist. The planned deployment has yet to be built or tested end to end.

## 1. What exists

- The product definition: [mission](mission.md), [concepts](concepts.md), [usage scenarios](usage_scenarios.md), [UI design](ui_design.md).
- The system outline: [architecture](../implementation/architecture.md), [deployment](../implementation/deploy.md), [tech stack](../implementation/tech_stack.md).
- Repository scaffolding: `.nvmrc`, `.editorconfig`, `biome.json`, `.gitignore`.
- A [static UI prototype](../../frontend/design/index.html) showing the main desktop and mobile flows. The UI specification also covers states the prototype does not simulate.
- A two-server probe of OpenCode 2.4.3: native projects, sessions, streaming, Stop, questions, permissions, and recovery. Results are in the [native integration checks](../implementation/architecture.md#71-native-integration).

## 2. Next

Ordered; each step may change the docs that follow it.

1. **Confirm the OpenCode V2 release.** 2.4.3 was probed on 2026-12-02 (results in the [native integration checks](../implementation/architecture.md#71-native-integration)). Record its OpenAPI document and finish the remaining checks before pinning it.
2. **Run the remaining [native integration checks](../implementation/architecture.md#71-native-integration)** on the disposable two-server setup: retries, credential loading and reload, configuration precedence, and permission behavior for shell commands and symlinks. Record the release the Desk API contract will target.
3. **Define the application API contract** around the behavior verified on that release.
4. **Build the first end-to-end flow:** sign in, open a project, start a conversation, and stream a reply. Use the UI specification and prototype as the reference for interaction.
5. **Build the first runnable deployment:** package the application, run the [packaged deployment checks](../implementation/architecture.md#72-packaged-deployment), and verify upgrades through Docker Compose.

## 3. Decisions

Dated, project-level, with the reason. Update an entry rather than adding a contradicting one.

- **2026-12-02 — Documentation first.** Define the product and the system before writing code. The uncertain part is OpenCode V2 behavior, and the design must be validated against a real release before it is built.
- **2026-12-02 — TypeScript across frontend and backend.** One language and one toolchain for a small application with a single operator; a Python backend would add a second dependency system and a second build step for no capability this project needs.
- **2026-12-02 — One container, Docker Compose, no registry.** The stated deployment goal is a single reproducible command. The image carries the pinned OpenCode release and its dependencies; no prebuilt image is published.
- **2026-12-02 — No application database.** Conversations, messages, execution state, and scheduled tasks stay in OpenCode. Duplicating them would create two sources of truth and a synchronization problem.
- **2026-12-02 — One Linux account and one persistent OpenCode server per user.** Separate Linux accounts protect each user's configuration, credentials, and native database. The supervisor starts the servers at container startup, so each uses memory even when idle. `desk` runs the backend.
- **2026-12-02 — Git per project, no remote.** Local version history is cheap insurance for users who cannot operate Git. The user workspace root is not a repository.
- **2026-12-02 — Limit Git and document conversion to the current project.** These processes handle project-controlled input, so they get access only to the project they are processing and any temporary files they need. See the [security boundary](../implementation/architecture.md#6-security-boundary).
- **2026-12-02 — Files are the only attachment channel.** Uploads go into the project directory and are referenced by relative path. This removes attachment storage, syntax, and cleanup rules.
- **2026-12-02 — Separate application and OpenCode configuration.** The backend reads the application configuration; each OpenCode server reads its own configuration and provider credentials. The administrator configures models, agents, skills, MCP servers, plugins, and permissions outside the web interface. There is no shared `/etc/opencode` policy in the initial release. See [Deployment](../implementation/deploy.md#3-configuration-and-administration).
- **2026-12-02 — One bind mount per user, the whole home.** OpenCode configuration, credentials, history, workspace, and Git history are backed up and restored together. A [per-user workspace group](../implementation/deploy.md#22-filesystem-permissions) gives the owner and `desk` access to the project files while keeping private files inaccessible to the backend and other users.
- **2026-12-02 — Stable internal account IDs.** Set an explicit `id` in the application configuration. Derive the Linux account, workspace group, and paths from it so changing `username` leaves files and ownership intact. Keep each account's UID and workspace GID stable and reserve retired identifiers.
- **2026-12-02 — Three host directories, container-local runtime data.** The host holds only `app/`, `config/`, and `data/`. Server control passwords are generated at each container start and passed through process environments; previews go to `/tmp/opencode-desk/previews/user-<id>/`; logs go to stdout and stderr. See [Deployment](../implementation/deploy.md#12-starting-and-stopping) for process restart behavior.
- **2026-12-02 — Docs split per `aqr-doc-pattern`.** No single design document; architecture, deployment, stack, UI, and scenarios are separate files so each can be reviewed and updated on its own.
- **2026-12-02 — Mantine is the UI component library.** It supplies shared components for desktop and mobile. The prototype illustrates interactions; the UI specification defines the behavior to implement.
- **2026-12-02 — Send, Stop, and question answers are the only user controls.** A send goes to OpenCode with its steer delivery mode: applied at the next opportunity during a running turn, or starting a turn when idle. Steering, queueing, and context compaction are runtime behavior; the interface neither names nor exposes them. Pending messages and automatic retries are visible in Status but cannot be cancelled, reordered, or started by hand. The backend does not infer "running" from timers or browser connections, because that would be a second, less accurate copy of state OpenCode already holds. Confirm delivery and retry reporting on the pinned release.
- **2026-12-02 — No permission prompts in the browser.** The administrator seeds rules intended to allow tool use within the current project and deny it outside the project. Verify enforcement on the chosen release. [Architecture](../implementation/architecture.md#6-security-boundary) explains how editable OpenCode rules differ from Linux access controls.
- **2026-12-02 — Preview freshness follows the source file.** Check modification time and size on request. Refresh an open preview when a file-change event arrives.
- **2026-12-02 — Git snapshots record project state.** File operations and completed or interrupted turns can trigger a snapshot. Concurrent writes can appear in the same commit, and catch-up after an event gap records the current state. See [Files and versioning](../implementation/architecture.md#43-files-and-versioning).
- **2026-12-02 — Desk does not resend a prompt after a restart.** Desk shows the outcome OpenCode reports. Whether OpenCode can resume an interrupted turn remains a [native integration check](../implementation/architecture.md#71-native-integration).
- **2026-12-02 — The project folder is the project; neither is renamed.** A project is a directory directly under the user's workspace and its directory name is the name shown in the interface. The application never renames the project or its directory; files and subdirectories inside it can still be renamed, but the project root cannot. OpenCode 2.4.3 exposes `PATCH /api/project/{id}` for `name` and `canonical`, and `POST /api/session/{id}/move`. A tested directory rename plus canonical update left the session at its old `location.directory`, so it no longer appeared under the new path. Moving the session fixed that, but assigned it to a new project ID and left the old project record listing the same canonical path; no project delete is exposed. A safe rename needs a migration for root and child sessions plus cleanup of the stale record, so it stays out of the initial release.
- **2026-12-02 — Projects are the navigation unit.** The sidebar has one New Project action and lists conversations per project; a conversation starts from its project page or from the New Chat view. A global New chat would force a project picker on every start, and the project is what determines the working directory. Five conversations stay visible per project, with Show more opening the overview.
- **2026-12-02 — New Chat creates no session before the first Send.** Leaving without sending creates no conversation. Files saved from New Chat stay in the project.
- **2026-12-02 — Settings holds language and logout only.** The language choice is stored in the browser and applies to interface labels; logging out discards the session token. Everything else is configured outside the interface, in deployment files, the user's home configuration, or a project's OpenCode overrides, so a settings page with more would duplicate that configuration or promise control the deployment does not grant.
- **2026-12-02 — The browser stores the session token in localStorage.** The backend issues a signed token with a fixed 24-hour lifetime; the browser sends it as a bearer header, and there is no server-side session store. The signing key is generated at startup, so a restart signs everyone out. To keep the token away from page scripts, agent output is rendered as Markdown with raw HTML disabled, an allowlist sanitizer, and restricted link and image schemes, under a Content Security Policy. Any XSS that still runs can read the token; the sanitizer and the policy are required controls, not optional hardening.
- **2026-12-02 — Language switching affects labels only.** Conversations, project names, and file names are user content and stay as written. Translating them would misrepresent what the agent sees on disk.
- **2026-12-02 — PWA is installable, app shell only.** The app installs to a home screen and loads its shell from cache; there is no offline data and no offline execution, and mobile navigation stays the drawer plus full-view pattern from the UI design. Execution is server-side, and cached conversations would duplicate state.

## 4. Open questions

The [compatibility checks](../implementation/architecture.md#7-compatibility-to-validate) track what remains to be verified. The project-rename experiment above used OpenCode 2.4.3; it did not establish the deployment's release pin.

The application API contract still needs to settle how project and conversation IDs map to native records and the limits and validation for project names and uploads. Conversation titles come from OpenCode, which generates one from the first message; the UI does not offer renaming.
