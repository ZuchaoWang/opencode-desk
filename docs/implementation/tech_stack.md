# Tech stack

The versions below are the ones the lockfile pins today; the lockfile is the source of truth. The OpenCode pin is `@opencode/cli@2.6.7` (the Dockerfile installs it; the compatibility facts are in [architecture §7.1](architecture.md#71-native-integration)).

## 1. Runtime and language

| Choice | Version | Why |
|---|---|---|
| Node.js | 24 (`.nvmrc`) | One runtime for frontend tooling and the backend. |
| TypeScript | 7.0.2 (native port) | Types across the browser and server boundary; one toolchain, no second dependency system. |
| OpenCode | `@opencode/cli@2.6.7` (pinned) | Agent engine; see [compatibility checks](architecture.md#7-compatibility-to-validate). |

TypeScript everywhere is a deliberate reduction: a small self-hosted application with one maintainer gains nothing from a second ecosystem, and the frontend, backend, and shared API types stay in one language.

## 2. Frontend

| Choice | Version | Why |
|---|---|---|
| React + Vite | react 19.3.1, vite 8.4.1 | Component model suits a chat UI with panels and streams; Vite gives a fast dev loop and a static build the backend can serve. |
| Mantine | 9.8.3 (+ hooks 9.8.3) | Shared components and theme for the desktop shell, mobile navigation, tabs, menus, and forms. Start with Mantine's defaults and make any shared styling adjustments in one theme. |
| Tabler Icons (`@tabler/icons-react`) | 3.55.0 | A consistent icon set listed in Mantine's icon guide. |
| Redux Toolkit, RTK Query | @reduxjs/toolkit 2.16.0, react-redux 9.3.1 | Shared state (auth, open conversation, live events, file tree) outlives components; RTK Query gives one place for fetch, cache, and response transforms. |
| Hash routing (`react-router-dom`) | 7.18.7 | The build mounts under any prefix without server rewrite rules; deep links keep working. |
| pdf.js (`pdfjs-dist`) | 6.5.438 | Renders PDFs and, after conversion, Office documents, without a server-rendered viewer. |
| Markdown renderer with math and tables, raw HTML off | react-markdown 10.1.0, remark-gfm 4.0.1, remark-math 6.0.0, rehype-katex 7.0.1, katex 0.19.1, rehype-sanitize 6.0.0 | Agent responses are Markdown; math and tables are common in research output. Raw HTML stays disabled and the result is sanitized with an allowlist, because agent output is untrusted. |
| Biome | 2.6.9 | Lint and format in one tool; no ESLint + TypeScript API dependency. |

## 3. Backend

| Choice | Version | Why |
|---|---|---|
| Fastify | 5.12.8 (+ @fastify/multipart 10.1.9, @fastify/static 11.0.0) | Small, fast HTTP server with first-class streaming; enough for auth, proxying, SSE fan-out, and file I/O without a framework's overhead. |
| zod | 4.6.7 | The contract package's request/response schemas, shared with the frontend. |
| Stateless signed session tokens | — | No session store or table; the browser keeps the token and sends it as a bearer header. The signing key lives in process memory, so a restart invalidates every token. |
| Native `fetch` | — | Send authenticated requests to the user's OpenCode server and read its event stream. |
| Node filesystem APIs | — | Resolve and perform file operations within the authenticated user's project directory. |
| Git CLI | system git | Commit boundaries, invoked per project and serialized. |

No ORM, no database driver, and no queue library: the architecture has none of those components.

## 4. Document conversion

| Choice | Why |
|---|---|
| LibreOffice (headless) | Converts Word, PowerPoint, and Excel to PDF for preview; the same binary handles the three formats users actually produce. |
| Client-side rendering | pdf.js for PDFs, including converted Office files. The browser also renders Markdown, images, CSV tables and their raw-text view, and plain text — including valid UTF-8 extensionless, dotfile, and unknown-extension files. |

Previews are read-only by design, so a converter that produces a faithful PDF is sufficient; no round-trip editing is needed.

## 5. Container

| Choice | Why |
|---|---|
| `node:24-bookworm-slim` base | Same Node line as development; Debian packages for LibreOffice, Git, fonts, and account and ACL tools. The [base image](https://github.com/nodejs/docker-node/blob/main/24/bookworm-slim/Dockerfile) already assigns `1000:1000` to `node`. Repurpose that account and group as `desk` during the image build and disable interactive login. |
| Research runtime | Python 3.11 in one system-wide venv at `/opt/venv`, every package pinned in `docker/requirements-research.txt`; npm globals pinned in the Dockerfile (`docx@9.15.4`, `pptxgenjs@4.0.1`, `chrome-devtools-mcp@1.13.0`, `@playwright/cli@0.1.25`, `@tavily/cli@1.0.2`, `firecrawl-cli@1.30.0`, `ctx7@0.13.1`); Debian packages `chromium`, `pandoc`, `poppler-utils`, `qpdf`, `tesseract-ocr`. | The document- and data-producing agent skills call these at run time. Before 2026-12-27 users could not install system packages; since then application accounts may install software inside the container (deploy.md §3.2). Pins keep a rebuild on the versions the skills were reviewed against; see [deploy.md §3.1](deploy.md#31-the-research-runtime). |
| Docker Compose | One command to build and run; matches the deployment goal in [deploy.md](deploy.md). |
| supervisord (or equivalent) | One backend process as `desk` and one `opencode serve` per user, each server under its own Linux account with `HOME` and a fixed port, with bounded restarts and logs. |

## 6. Testing

| Choice | Version | Why |
|---|---|---|
| Playwright | @playwright/test 1.65.2 | End-to-end browser tests against a deterministic mock backend. Test the flows in the UI specification and compare screenshots against baselines from the implemented app. |
| Vitest | 5.1.2 | Unit and route tests. |
| Mock OpenCode server | repo package | The integration surface is large and slow; tests assert against fixtures, and compatibility checks against a real pinned release stay a separate, explicit suite. |

## 7. Configuration files

| File | Purpose |
|---|---|
| `.nvmrc` | Node line for the repo. |
| `.editorconfig` | Indentation, line endings, charset for all sources. |
| `biome.json` | Lint and format rules. |
| `package.json` (when created) | Dependency versions, pinned. |
| `.gitignore` | Build output, dependencies, local test results, secrets. |

Deployment-side configuration (`config/`) and user homes (`data/`) are described in [deploy.md](deploy.md) and are not part of the repository.
