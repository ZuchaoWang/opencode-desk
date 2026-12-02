# Tech stack

Languages, runtimes, and libraries, with the reason each was chosen. Nothing is installed yet; versions are pinned when the project starts building.

## 1. Runtime and language

| Choice | Version | Why |
|---|---|---|
| Node.js | 24 (Active LTS, `.nvmrc`) | One runtime for frontend tooling and the backend; current LTS. |
| TypeScript | 7 (native port) | Types across the browser and server boundary; one toolchain, no second dependency system. |
| OpenCode | Pinned V2 release | The engine. Pinned per deployment, recorded when chosen; see [architecture §7](architecture.md). |

TypeScript everywhere is a deliberate reduction: a small self-hosted application with one maintainer gains nothing from a second ecosystem, and the frontend, backend, and shared API types stay in one language.

## 2. Frontend

| Choice | Why |
|---|---|
| React + Vite | Component model suits a chat UI with panels and streams; Vite gives a fast dev loop and a static build the backend can serve. |
| Mantine | One component library for desktop and mobile: `AppShell`, `Drawer`, tabs, menus, forms, and notifications, with responsive props and a themeable visual system. One system avoids maintaining a desktop library plus a separate mobile one. The prototype defines structure and behaviour, not pixel-exact styling. |
| Redux Toolkit, RTK Query | Shared state (auth, open conversation, live events, file tree) outlives components; RTK Query gives one place for fetch, cache, and response transforms. |
| Hash routing | The build mounts under any prefix without server rewrite rules; deep links keep working. |
| pdf.js | Renders PDFs and, after conversion, Office documents, without a server-rendered viewer. |
| Markdown renderer with math and tables, raw HTML off | Agent responses are Markdown; math and tables are common in research output. Raw HTML stays disabled and the result is sanitized with an allowlist, because agent output is untrusted. |
| Biome | Lint and format in one tool; no ESLint + TypeScript API dependency. |

## 3. Backend

| Choice | Why |
|---|---|
| Fastify | Small, fast HTTP server with first-class streaming; enough for auth, proxying, SSE fan-out, and file I/O without a framework's overhead. |
| Stateless signed session tokens | No session store or table; the browser keeps the token and sends it as a bearer header. The signing key lives in process memory, so a restart invalidates every token. |
| Native `fetch` and one HTTP client | Talk to OpenCode's HTTP API and stream its events. |
| Outbound HTTP to per-user servers | One client per user's server endpoint, authenticated with that server's control password. Process lifecycle stays with the supervisor. |
| Node filesystem APIs | File operations inside `~/workspace`, with paths resolved beneath it. |
| Git CLI | Commit boundaries, invoked per project and serialized. |

No ORM, no database driver, and no queue library: the architecture has none of those components.

## 4. Document conversion

| Choice | Why |
|---|---|
| LibreOffice (headless) | Converts Word, PowerPoint, and Excel to PDF for preview; the same binary handles the three formats users actually produce. |
| Client-side rendering | PDFs via pdf.js, Markdown and tables directly; no image pipeline server-side. |

Previews are read-only by design, so a converter that produces a faithful PDF is sufficient; no round-trip editing is needed.

## 5. Container

| Choice | Why |
|---|---|
| `node:24-bookworm-slim` base | Same Node line as development; Debian packages for LibreOffice, Git, fonts, and account and ACL tools. |
| Docker Compose | One command to build and run; matches the deployment goal in [deploy.md](deploy.md). |
| supervisord (or equivalent) | One backend process as `desk` and one `opencode serve` per user, each server under its own Linux account with `HOME` and a fixed port, with restart behavior and logs. |

## 6. Testing

| Choice | Why |
|---|---|
| Playwright | End-to-end browser tests against a deterministic mock backend, plus screenshot comparison of the canonical states. |
| Mock OpenCode server | The integration surface is large and slow; tests assert against fixtures, and compatibility checks against a real pinned release stay a separate, explicit suite. |

## 7. Configuration files

| File | Purpose |
|---|---|
| `.nvmrc` | Node line for the repo. |
| `.editorconfig` | Indentation, line endings, charset for all sources. |
| `biome.json` | Lint and format rules. |
| `package.json` (when created) | Dependency versions, pinned. |
| `.gitignore` | Build output, dependencies, local test results, secrets. |

Deployment-side configuration (`config/`) and user homes (`data/`) are described in [deploy.md](deploy.md) and are not part of the repository.
