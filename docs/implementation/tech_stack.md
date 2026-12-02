# Tech stack

Planned application dependencies. Node's major version is recorded in `.nvmrc`. Record exact dependency versions when the application is scaffolded and the OpenCode pin after compatibility testing.

## 1. Runtime and language

| Choice | Version | Why |
|---|---|---|
| Node.js | 24 (`.nvmrc`) | One runtime for frontend tooling and the backend. |
| TypeScript | 7 (native port) | Types across the browser and server boundary; one toolchain, no second dependency system. |
| OpenCode | V2, exact release pending | Agent engine; see [compatibility checks](architecture.md#7-compatibility-to-validate). |

TypeScript everywhere is a deliberate reduction: a small self-hosted application with one maintainer gains nothing from a second ecosystem, and the frontend, backend, and shared API types stay in one language.

## 2. Frontend

| Choice | Why |
|---|---|
| React + Vite | Component model suits a chat UI with panels and streams; Vite gives a fast dev loop and a static build the backend can serve. |
| Mantine | Shared components and theme for the desktop shell, mobile navigation, tabs, menus, and forms. Start with Mantine's defaults and make any shared styling adjustments in one theme. |
| Tabler Icons (`@tabler/icons-react`) | A consistent icon set listed in Mantine's icon guide. |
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
| Native `fetch` | Send authenticated requests to the user's OpenCode server and read its event stream. |
| Node filesystem APIs | Resolve and perform file operations within the authenticated user's project directory. |
| Git CLI | Commit boundaries, invoked per project and serialized. |

No ORM, no database driver, and no queue library: the architecture has none of those components.

## 4. Document conversion

| Choice | Why |
|---|---|
| LibreOffice (headless) | Converts Word, PowerPoint, and Excel to PDF for preview; the same binary handles the three formats users actually produce. |
| Client-side rendering | pdf.js for PDFs, including converted Office files. The browser also renders Markdown, images, CSV tables, and plain text directly. |

Previews are read-only by design, so a converter that produces a faithful PDF is sufficient; no round-trip editing is needed.

## 5. Container

| Choice | Why |
|---|---|
| `node:24-bookworm-slim` base | Same Node line as development; Debian packages for LibreOffice, Git, fonts, and account and ACL tools. The [base image](https://github.com/nodejs/docker-node/blob/main/24/bookworm-slim/Dockerfile) already assigns `1000:1000` to `node`. Repurpose that account and group as `desk` during the image build and disable interactive login. |
| Docker Compose | One command to build and run; matches the deployment goal in [deploy.md](deploy.md). |
| supervisord (or equivalent) | One backend process as `desk` and one `opencode serve` per user, each server under its own Linux account with `HOME` and a fixed port, with bounded restarts and logs. |

## 6. Testing

| Choice | Why |
|---|---|
| Playwright | End-to-end browser tests against a deterministic mock backend. Test the flows in the UI specification and compare screenshots against baselines from the implemented app. |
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
