# Deployment

How the application is packaged, configured, and operated. One container, one Compose file, three host directories.

The artifacts described here exist: `docker/Dockerfile`, `docker/supervisor.mjs`, `compose.yaml`, and `templates/` are in the repository, and the packaged deployment is checked by `scripts/test-deploy.sh` (what it covers is recorded in [architecture §7.2](architecture.md#72-packaged-deployment)).

> **Portability.** The Dockerfile's install step selects the OpenCode binary for the build host's platform and CPU features (on this host: x64, AVX2, glibc), and its `opencode --version` step verifies the binary there. Build the image on the target host, or on a host with the same CPU features; an image built for a different CPU generation can carry a binary the target cannot run.

> **Kernel and container profile.** Git and LibreOffice run confined with Linux Landlock: the host kernel must be 5.13 or later with the Landlock LSM enabled, and the container's seccomp and LSM profile must allow `landlock_create_ruleset`, `landlock_add_rule`, and `landlock_restrict_self`. Docker's default seccomp and AppArmor profiles allow them; this was verified with Docker 29.1.3 on kernel 7.0.0. The backend runs the confinement selftest before it listens. When the kernel or profile does not allow it, the backend prints `confinement is not available:` with the selftest's own lines and exits 1. The supervisor starts it five times one second apart, each start printing the same clear reason, then logs `desk failed 5 times within 30s of starting; giving up (code 1)` and exits; `restart: unless-stopped` starts the container again, so the same reason appears in every cycle of the restart loop. There is no setting that runs a helper unconfined.

## 1. Deployment model

The preferred deployment is a single Linux server running Docker with Compose:

```mermaid
flowchart TD
  U["Browser"] -->|HTTPS| P["Reverse proxy"]
  P -->|HTTP, internal port| B["Backend<br/>desk"]
  subgraph C["Container: OpenCode Desk"]
    B
    O1["opencode serve<br/>user-01"]
    O2["opencode serve<br/>user-02"]
    B <-->|loopback| O1
    B <-->|loopback| O2
  end
  O1 --> H1["/home/user-01<br/>private dirs + workspace"]
  O2 --> H2["/home/user-02<br/>private dirs + workspace"]
  B -.->|workspace only| H1
  B -.->|workspace only| H2
```

- The container carries the whole application: frontend, backend, one pinned OpenCode V2 release, a process supervisor, and the runtime dependencies.
- The container has N+1 unprivileged Linux accounts: `desk` runs the backend, and one account per application user runs that user's `opencode serve`. Each application account may use `sudo` inside the container to install software (§3.2). On ordinary Docker container root is host root; §1.3 covers running the container on rootless Docker, where it is not.
- Each user's home is bind-mounted whole from the host. It holds OpenCode configuration, credentials, state, database, workspace, and local Git history, so one mount preserves and restores all of it.
- The backend runs as `desk`. It connects to the OpenCode servers over container loopback. Each server requires its own control password.
- A reverse proxy terminates HTTPS. Only the application port is published, bound to loopback or a private interface.
- No prebuilt application image or project-specific registry is involved. The build still pulls its base image and system packages from public sources, or takes them from the Docker cache when the host already has them.

The deployment requires no external database, execution service, Open WebUI, or Open Terminal installation.

### 1.1 What the image contains

- The frontend build and the application backend.
- A compatible, pinned OpenCode V2 release.
- Agent execution dependencies the pinned release needs, including a shell.
- Git, used for automatic local project version history.
- Document conversion dependencies for previews (LibreOffice for Office formats).
- A research runtime for the document- and data-producing agent skills (see §3.1): one system-wide Python environment with pinned packages, the document and OCR tools (`pandoc`, `poppler-utils`, `qpdf`, `tesseract-ocr`), a system Chromium plus the Chromium builds the two browser CLIs use, and the npm globals and CLIs those skills call.
- A process supervisor that starts the backend and one OpenCode server per user, each under the right Linux account.
- Account and permission tools (`useradd`, `usermod`, `setfacl`, and their libraries).
- For software the users install themselves (§3.2): `sudo` with a passwordless rule for the application accounts, `nvm` and `pyenv` (with `pyenv-virtualenv`) pinned as the toolchain seeds that the entrypoint copies into each home, and the compiler and libraries `pyenv install` builds a Python version with.

### 1.2 Starting and stopping

Run these from the repository root, where `compose.yaml` sits:

```bash
docker compose up -d --build
docker compose down
```

`BASE_IMAGE`, `PIP_INDEX_URL`, `DESK_BIND`, and `DESK_PORT` are read from the environment or from a `.env` file beside `compose.yaml`. Where Docker Hub cannot be reached, set `BASE_IMAGE` to the same image on a registry mirror; where the Python package index is slow or blocked, set `PIP_INDEX_URL` to a mirror. The rest of the build downloads from sources that are usually reachable. The Dockerfile names no `syntax=` frontend: BuildKit, which `docker compose build` uses, fetches `docker/dockerfile:1` from Docker Hub at every build, and that request fails where only a mirror is reachable; the file uses core instructions only, which every builder understands without it. The Compose project is named `opencode-desk`, so the container is `opencode-desk-desk-1` whatever the checkout directory is called.

The privileged entrypoint prepares the container before the supervisor starts the non-root services:

1. Read `/etc/opencode-desk/config.json`. Validate the account mappings, numeric IDs, loopback ports, and home mounts before provisioning.
2. Verify that `desk` and its primary group use the image's fixed IDs (`1000:1000`). For each user, provision the locked Linux account and workspace group described in §3. Apply the permissions in §2.2 and initialize the default Git project if absent. Preserve existing data and stop startup on an identity or ownership conflict.
3. Generate one random control password per OpenCode server. The privileged supervisor retains the password map in memory for the life of the container. It passes the map only to the backend and sets `OPENCODE_PASSWORD` separately for each server. A service restart reuses its credentials; a container restart generates a new set. Keep passwords out of generated files and logs, including OpenCode startup output.
4. Start the backend as `desk` and each foreground `opencode serve` as its own user, with the correct supplementary groups, home directory, user-specific XDG paths, a runtime directory of its own (§3), loopback port, and — when they exist — the variables of the image's `/opt/opencode-desk/docker/runtime.env` and of that user's `~/.config/opencode/opencode-env`, the user's file winning over the image's. Send application and server logs to stdout and stderr for Docker to collect.

The supervisor runs one program for the backend and one for each user's `opencode serve`. A program restarts on unexpected exit. A failure during startup is retried a limited number of times, then the supervisor marks the program failed and stops trying; a server that starts and then crashes is restarted again, so a persistent crash loop keeps cycling until an operator intervenes. Each server restarts independently, so one user's crash leaves the others running. The container uses Docker's restart policy.

After a restart, the backend waits for the server's info endpoint and a loaded model catalog before accepting a Send. The catalog is briefly empty on a fresh start, and a message sent in that window would fail or pick the wrong model. The conversation header shows that the server is unavailable until it is ready. [Architecture §4.6](architecture.md#46-disconnection-and-recovery) defines this behavior; verifying it in the packaged deployment is a [deployment check](architecture.md#72-packaged-deployment).

Shutdown stops the backend and the OpenCode servers. History, credentials, and project files remain in the mounted homes. A turn interrupted by shutdown follows the same behavior as a crashed server.

`compose.yaml` also caps the container's memory, memory plus swap, CPUs, and processes (`mem_limit`, `memswap_limit`, `cpus`, `pids_limit`), so runaway agent work cannot starve the host. Raise or remove them on a host larger than the defaults assume (10 GB, 12 GB, 3 CPUs, 4096 processes leave the host its own memory and a core on a 14 GB, 4-core machine). Storage is not capped separately: the container's layers, images, and build cache sit on the filesystem of Docker's data root, and user data in the bind-mounted homes on theirs.

### 1.3 Rootless Docker

Container root is host root under ordinary Docker. A deployment whose users may run `sudo` inside the container (§3.2) should therefore run the container on **rootless Docker** under a dedicated, unprivileged host account. Rootless or not, `compose.yaml` and the image are the same.

- **Host account.** One per deployment (for example `agent-runner`), with its own subuid and subgid range in `/etc/subuid` and `/etc/subgid`, no host `sudo`, and no membership in the `docker` group. Its own useradd-assigned range is enough; give it exactly one range. Enable lingering (`loginctl enable-linger`) so its user manager starts at boot.
- **Daemon.** Run `dockerd-rootless.sh` from the release matching the installed engine (the script in `contrib/` of that release) as a systemd user unit of that account, with `rootlesskit` and `slirp4netns` from the distribution and `uidmap` for `newuidmap`/`newgidmap`. The daemon's data root stays in the account's home. Reach it from the operator's shell as that account:

  ```bash
  uid="$(id -u agent-runner)"
  sudo -u agent-runner -H env XDG_RUNTIME_DIR="/run/user/$uid" \
    DOCKER_HOST="unix:///run/user/$uid/docker.sock" docker compose up -d
  ```

  The host's proxy variables reach the user manager through `/etc/environment`; inside the daemon's network namespace `127.0.0.1` is not the host, so the unit clears them (`UnsetEnvironment=HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy`) and pulls go direct.
- **UID mapping.** Container uid 0 is the host account; container ids 1 and up are the account's subuid range. With the range `200000:65536`, container uid or gid `N` (N ≥ 1) is host id `199999 + N`. Host files are owned by the mapped ids: for example `config/` is the account's uid with group `199999 + 1000` (the container's `desk` group), and a home's owner is `199999 + <uid>`. An id outside the mapping appears as `nobody` in the container and its files cannot be read or written. A directory moved from an ordinary deployment must therefore be copied (not moved) with numeric ownership and ACLs, then have owners and ACL entries mapped; changing the daemon to or from rootless is not an in-place operation.
- **Limits.** Rootless containers enforce cgroup limits only where the account's user manager is delegated the controllers. With systemd, a drop-in for that account alone, `/etc/systemd/system/user@<uid>.service.d/delegate.conf`, with `[Service]` and `Delegate=cpu cpuset io memory pids`. Storage limits are not available on an overlay data root.
- **Network.** Containers leave through `slirp4netns`. The host's loopback is not reachable from them (`--disable-host-loopback`, the rootless default). A host service an agent should use must listen on a host interface address, not on `127.0.0.1`; the deployment's proxy forwarder is an example.
- **What is lost.** AppArmor profiles are not applied to rootless containers; seccomp is. Kernel vulnerabilities remain a risk in both modes.
- **Backup and restore** (§5) are unchanged, except that `config/` and `data/` carry mapped ids and must be restored as taken.

## 2. Persistent storage

Everything a user would miss must live outside the container's disposable filesystem:

- Application configuration.
- One whole home per user, holding OpenCode configuration, credentials, state, database, workspace, and native cache.
- Project files, local Git repositories, and version history.

Rebuilding, replacing, or upgrading the container preserves all of it. Everything else is disposable: server control passwords are regenerated, previews are rebuilt, and logs live in Docker's logging driver.

### 2.1 Directory layout

An example deployment, on the host:

```text
/opt/opencode-desk/
├── app/                  # cloned repository: compose.yaml, docker/, templates/
├── config/               # configuration files, read-only mounted into the container
│   └── config.json       # application port, login names, ids, uids/gids, server URLs
└── data/                 # one whole home per user, bind-mounted at /home/user-<id>
    ├── user-01/
    │   ├── .config/opencode/       # personal configuration, permissions, providers, skills, opencode-env
    │   ├── .local/share/opencode/  # native database, session records, auth store
    │   ├── .local/state/opencode/  # native service state
    │   ├── .cache/opencode/        # native cache, if generated
    │   └── workspace/
    │       ├── default/            # permanent default project
    │       └── <project>/          # one directory, one Git repository
    └── user-02/                    # same structure
```

The matching bind mounts use absolute host paths because `compose.yaml` lives in `app/`, beside the two data directories:

```yaml
volumes:
  - /opt/opencode-desk/config:/etc/opencode-desk:ro
  - /opt/opencode-desk/data/user-01:/home/user-01
  - /opt/opencode-desk/data/user-02:/home/user-02
```

The administrator edits `/opt/opencode-desk/config/config.json`; the backend reads that same file at `/etc/opencode-desk/config.json` through the read-only mount. The host needs no application-specific files under `/etc`. Add one home mount per user. Generated previews stay under `/tmp/opencode-desk/previews/user-<id>/` in the container and can be discarded on restart.

Each home also holds its own copies of `nvm` and `pyenv` (`.nvm/`, `.pyenv/`), seeded from the image at first start and owned by the account; the versions a user installs with them live there (§3.2). On the host, the numeric owner of a home is the container's uid under ordinary Docker and the mapped id under rootless Docker (§1.3).

### 2.2 Filesystem permissions

| Path in the container | Ownership and mode | Access |
|---|---|---|
| `/etc/opencode-desk/` and `config.json` | Both `root:desk`; directory `0750`, file `0640` | Root provisions; `desk` reads. OpenCode accounts have no access. |
| `/home/user-<id>/` | Owning user, `0711` | The owner can list it. Other accounts can traverse it by known path but cannot list it. |
| `.config/`, `.local/`, `.cache/`, `.nvm/`, `.pyenv/` within each home | Owning user, `0700` | Only the owning user among the unprivileged accounts. Keep other sensitive home files and directories private as well. |
| `workspace/` within each home | Owning user and `workspace-<id>` group; `2770` with default ACLs | `desk` and the owning user can manage files. Other OpenCode accounts have no access. |

These modes separate the accounts from one another; they do not confine an account that uses `sudo`, which reaches everything in the container including the other homes and `config.json`. Treat the users of one deployment as trusting each other, or do not give them `sudo` (§3.2).

Use numeric GID `1000` for the host configuration directory and file to match the `desk` group inside the container. Bind mounts retain numeric owners and groups; under rootless Docker the host-side ids are those of §1.3's mapping. In each workspace, setgid directories preserve group ownership; default ACLs support shared access for normal file creation. Verify that both processes can also use files created with restrictive modes or moved into a workspace. A project file only the user's account can read — for example one created with mode `0600` — still previews through the Files panel: the backend reads it through that user's OpenCode server, which runs as the owning account, after its own containment and hidden-entry checks; it does not widen the file's permissions. Desk creates its writable files group-writable: project files and directories with modes `0664` and `2775`, and repository metadata (`HEAD`, `config`, index, refs, and reflogs) with mode `0664` so the user's own Git can append to a reflog Desk created. Git object files stay `0444`, as Git writes them.

The `workspace/` entry itself must be a directory, and so must each project entry. Desk opens the workspace and each project entry without following links. A link or a regular file at the workspace entry is not a workspace: the listing answers no projects, files and previews answer 404, and a creation answers 409 until the entry is a directory again. A link or a regular file at a project entry is not a project: files and previews answer 404 and a creation with that name answers 409; the listing keeps the permanent project first, at 0 conversations when its own entry is the one that is not a directory, and any other project whose entry is not a directory leaves the listing, until the entry is a directory again. Restore the directory by hand; Desk never repairs the entry.

Each project, including `default`, has its own Git repository. The workspace root itself is not a repository. If Git requires a `safe.directory` exception for a repository whose root or `.git` is owned by a different account, add the exact project path to the affected user's `~/.gitconfig`; Git 2.39.5 does not expand a path ending in `/*` below `*`. A bare `*` trusts every repository and is broader than the deployment needs.

## 3. Configuration and administration

Configuration is server-side, through files. The application reads `/etc/opencode-desk/config.json`; each OpenCode server reads its own home.

| Path in the container | Holds | Read by |
|---|---|---|
| `/etc/opencode-desk/config.json` | Application port, login names, internal IDs, password hashes, UIDs, workspace GIDs, OpenCode URLs, upload limits, and whether Desk makes automatic Git snapshot commits (`gitSnapshots`, default `true`) | Entrypoint and backend |
| `~/.config/opencode/` | Permissions, provider, MCP, and plugin definitions, default model, agents, commands, and skills | That user's OpenCode server |
| `~/.config/opencode/opencode-env` | Provider credentials and model variables, one `KEY=VALUE` per line | The supervisor, at each launch of that user's OpenCode server |
| `~/.local/share/opencode/` | Native database and credential store | That user's OpenCode server |
| `/opt/opencode-desk/docker/runtime.env` | The variables the installed research tools need (`NODE_PATH`, `PLAYWRIGHT_BROWSERS_PATH`) and the two switches that keep `chrome-devtools` from sending usage data and checking for updates | The supervisor, into every OpenCode server's environment |
| `/opt/opencode-desk/docker/shell-env.sh` | What a user's bash loads: the account's `nvm` and `pyenv` on `PATH`; named by `BASH_ENV` | Every non-interactive bash an OpenCode server starts for that user |
| `/run/user/<uid>/` | The account's sockets and temporary files, the fixed-name state of the tools its agent runs (`XDG_RUNTIME_DIR`, `TMPDIR`) | That user's OpenCode server and the tools it runs |

The optional `~/.config/opencode/opencode-env` carries the variables that must reach that user's OpenCode server process itself: provider credentials and the model variables a provider setup expects. One `KEY=VALUE` per line; `#` comment lines and blank lines are ignored; an optional leading `export ` and matching surrounding quotes are stripped; no variable expansion. The supervisor reads the file at every launch of that server and adds its variables to the server's environment.

The image also carries `/opt/opencode-desk/docker/runtime.env`, with variables that are properties of the image, loaded before the user's file: a variable in the user's file overrides it, and the supervisor's own variables win over both. A missing image file is fine; a malformed or unreadable one counts as that server's startup failure, like the user's file.

- The supervisor's own variables always win: `HOME`, the four XDG paths, `XDG_RUNTIME_DIR`, `TMPDIR`, `OPENCODE_PASSWORD`, `OPENCODE_DISABLE_AUTOUPDATE`, `BASH_ENV`, `PATH`, and `LANG` in either file are ignored, with one warning that names the variable and the file — never a value.
- A line that is not `KEY=VALUE` with a valid name, or an unreadable file, counts as that server's startup failure and follows the restart and give-up path.

Each OpenCode server runs with one directory of its own, `/run/user/<uid>/`, as `XDG_RUNTIME_DIR` and as `TMPDIR`. The tools an agent runs keep fixed-name state under the temp directory — `playwright-cli` its socket directory and one file per page — and the container's `/tmp` is shared by every account: on a staging copy with two accounts, the second one to run the CLI met the first one's files and failed with `EACCES`. The supervisor makes the directory at every launch of that server, owned by the account with mode `0700`. Its parent, `/run/user`, is root's, so no account can create or swap an entry there, and nothing below it is ever changed by root, because the account may replace anything inside it with a link. The directory is not a volume: a recreated container starts without it.
- Own the file by the user's uid with mode `0600`, like the rest of `.config/opencode/`.
- Values from the file are never logged. A value whose name contains `KEY`, `TOKEN`, `SECRET`, or `PASSWORD` and is at least 8 characters long is replaced with `[redacted]` in every line the supervisor prints from that server.

The administrator seeds permission rules and provider, MCP, and plugin settings in each user's OpenCode configuration. The initial release has no shared policy or browser configuration editor. The settings are writable by the Linux account that runs OpenCode, so see the [security boundary](architecture.md#6-security-boundary) for what the rules can enforce.

Seed this ordered rule set in `~/.config/opencode/opencode.json`:

```jsonc
"permissions": [
  { "action": "external_directory", "resource": "*", "effect": "allow" },
  { "action": "external_directory", "resource": "$HOME/*", "effect": "deny" },
  { "action": "external_directory", "resource": "$HOME/workspace/*", "effect": "allow" },
  { "action": "edit", "resource": "/*", "effect": "deny" },
  { "action": "read", "resource": "*.env", "effect": "deny" },
  { "action": "read", "resource": "*.env.*", "effect": "deny" },
  { "action": "read", "resource": "*.env.example", "effect": "allow" }
]
```

The last matching rule wins. Paths inside the conversation's project are matched relative to it, so the edit deny blocks absolute paths outside the project without blocking the project itself. Reads are allowed across the workspace, including other projects, while the private home outside the workspace is denied and system paths stay readable. The `.env` rules replace OpenCode's default `ask`, which would otherwise block a turn because the interface has no approval control. A configuration that brings its own `ask` rules needs the same treatment: a turn that reaches one waits for a native permission request that the interface neither shows nor answers, until the user stops it.

This confines file tools, not the account. A shell command runs with the account's authority, and a symlink inside the project can point outside it; both can write where an edit rule would deny the write. Treat the boundary as protection against an agent's mistakes, not as a sandbox.

The application configuration does not contain LLM keys. An example `config.json`:

```json
{
  "port": 8080,
  "users": [
    {
      "username": "alice",
      "id": "01",
      "passwordHash": "...",
      "uid": 1001,
      "gid": 2001,
      "opencodeUrl": "http://127.0.0.1:4096"
    },
    {
      "username": "bob",
      "id": "02",
      "passwordHash": "...",
      "uid": 1002,
      "gid": 2002,
      "opencodeUrl": "http://127.0.0.1:4097"
    }
  ]
}
```

This example shows the proposed OpenCode Desk format; the password hashes are placeholders. `username` is the unique login name. The stable two-digit `id` determines `user-01`, `workspace-01`, `/home/user-01`, and `/home/user-01/workspace`. Changing the login name leaves those paths intact. Keep each user's configured UID and workspace GID stable across rebuilds. Reserve retired IDs, UIDs, and GIDs so a new account cannot inherit an old home or group access. Use a distinct container-loopback port for each OpenCode server and keep the backend port separate.

To add a user, allocate unused identifiers, add the account to `config/config.json`, add its absolute home bind mount to `compose.yaml`, and recreate the container so the entrypoint provisions the account, group, and default project. The Dockerfile is shared across users. Use the same startup path after removing an account to revoke its access and stop its server. Keep the removed user's home for backup until the administrator explicitly deletes it.

Use the planned `templates/` as a starting point for the application configuration and each home. Put personal configuration and skills under the user's `~/.config/opencode/`. Use the env file above or the native credential store for provider keys. OpenCode documents [home and project configuration](https://opencode.ai/docs/config); confirm reload behavior for configuration and credentials on the chosen release. Apply OpenCode changes to the affected user's server.

Application accounts are provisioned by the administrator: no public registration, no password reset, no profile editing, and no self-service account changes. Linux accounts are invisible to browser users: no password, no login shell, and no SSH. They have `sudo` inside the container by design; see §3.2 for what that grants and how to turn it off.

Third-party skills, MCP servers, plugins, and LLM services are not bundled or maintained by this project. They are installed by the operator, and their behavior is their own.

### 3.1 The research runtime

The image carries the runtime that the document- and data-producing agent skills call, so that the skills work before any user installs anything.

- **Python 3.11**, in one system-wide virtual environment at `/opt/venv`, on `PATH` for every account through the image's `ENV`. Every package, including transitive dependencies, is pinned in `docker/requirements-research.txt` (`pip freeze` output), so a rebuild installs the same versions. The direct pins are the versions the skills were reviewed against — `markitdown[pdf,docx,pptx,xlsx]`, `pymupdf` (the 1.x line), `pdfplumber`, `statsmodels`, `pingouin` — plus the analysis and document packages those skills import: numpy, pandas, scipy, matplotlib, seaborn, plotly, pypdf, python-docx, python-pptx, openpyxl, reportlab, pytesseract, pdf2image, requests, beautifulsoup4, lxml, pillow, defusedxml, PyYAML.
- **Document and OCR tools**: `pandoc`, `poppler-utils`, `qpdf`, `tesseract-ocr`.
- **npm globals, pinned in the Dockerfile**: `docx` and `pptxgenjs` (the docx and pptx skills require the global modules through `NODE_PATH`), `chrome-devtools-mcp` (the `chrome-devtools` CLI), `@playwright/cli` (the `playwright-cli` CLI), `@tavily/cli`, `firecrawl-cli`, and `ctx7`.
- **Browsers**: `playwright-cli` finds the Chromium builds matching its own pin in `/opt/ms-playwright`; `chrome-devtools` launches the system Chromium through puppeteer's fixed system path `/opt/google/chrome/chrome`, where the build links it. Nothing downloads a browser at run time and no browser binary lives inside a user's home.

Left out on purpose, as in the deployments this runtime replaces: xelatex and Beamer PDF export (the affected skill degrades to another export format), the static plotly export engine (`kaleido`), `scholarly`, `parallel-cli`, `autocorrect`, Jupyter, and a build toolchain.

`docker/runtime.env` holds the variables the installed tools need (`NODE_PATH`, `PLAYWRIGHT_BROWSERS_PATH`), with a comment above each saying what reads it. It also sets the two switches of `chrome-devtools-mcp`, which by default collects usage data for Google at each start and periodically asks the npm registry for a newer release: the image pins its version, and a self-hosted deployment sends no usage data. The supervisor loads the file into every OpenCode server's environment, ahead of the user's own `opencode-env`. The system Chromium runs with `--no-sandbox` through a flag file in `/etc/chromium.d/`: under Docker's default seccomp and AppArmor profiles no account inside the container can create the namespaces the sandbox needs, not even through the setuid helper package. Verified by launching Chromium headless as an unprivileged account, with and without the helper. The build stays mirror-agnostic: where the default Python index is slow or blocked, set `PIP_INDEX_URL` to a mirror the way `BASE_IMAGE` is set for a registry mirror (§1.2).

### 3.2 Software the users install

Each application account may install software inside the container:

- **System packages.** Every application account is in the group `desk-sudo`, whose rule in `/etc/sudoers.d/desk` (`%desk-sudo ALL=(ALL:ALL) NOPASSWD: ALL`) lets it run any command as container root without a password. `sudo -n apt-get update && sudo -n apt-get install -y <package>` installs a Debian package; the rule sets `!use_pty` so background processes a command starts are not tied to a pseudo-terminal. `desk` is not in the group and cannot use `sudo`. To withdraw the grant, remove `usermod -aG desk-sudo "$user"` from `docker/provision.sh` and delete that user from the group in a running container; container root is otherwise unchanged.
- **Node and Python versions, per account.** `nvm` and `pyenv` (with `pyenv-virtualenv`) are installed in the image and copied once into each home as `~/.nvm` and `~/.pyenv`, owned by the account. An existing directory is the user's and is never overwritten. The supervisor sets `BASH_ENV=/opt/opencode-desk/docker/shell-env.sh` for each OpenCode server, so every non-interactive bash the agent runs sources `nvm.sh` and puts pyenv's shims and the `pyenv` command on `PATH`: `nvm install 22 / nvm alias default 22`, `pyenv install 3.12 / pyenv local 3.12` and the `node`, `npm`, `pyenv`, `python` and `pip` they select work as they do in a login shell. The file runs no pyenv `init`, whose output starts bash and pyenv itself and, with `BASH_ENV` set, would make each of them source the file again. `pyenv shell` and `pyenv activate` need that init and are not set up, and a command-line tool installed with `pip` gets its shim from `pyenv rehash`. OpenCode 2.6.7 runs the agent's shell commands with `/usr/bin/bash` (measured on 2026-12-27), so `BASH_ENV` reaches them. With neither manager installed the file changes nothing; the image's own Node 24 and `/opt/venv` (Python 3.11, §3.1) stay on `PATH`, and the `pyenv` shims fall through to them until a user selects a version.
- **Survives what.** Versions installed with `nvm` and `pyenv` live in the bind-mounted home and survive a rebuilt container. Debian packages and anything else installed into the container's filesystem survive a restart and are lost when the container is recreated from a new image (§2): repeat them in a Dockerfile, or keep the list, when they should outlive a rebuild.
- **Boundary.** `sudo` reaches everything inside the container: other users' homes, `config.json`, the other servers' control passwords. It is not a per-user sandbox (§2.2). Run such a deployment on rootless Docker (§1.3) so that container root is an unprivileged host account; on ordinary Docker, container root is host root.

## 4. Networking and HTTPS

- The reverse proxy reaches the published application port on the host loopback or a private interface. The backend listens on a container interface reachable through that port.
- Each OpenCode server listens on container loopback on its own unpublished port. The backend uses [HTTP Basic authentication](https://opencode.ai/docs/cli/web#authentication) with username `opencode` and that server's control password. Other processes in the same container can reach loopback, so the password is required.
- The proxy terminates TLS; the application is unaware of the public hostname.
- The live event stream must not be buffered by the proxy, and the connection timeout must be generous enough for idle periods. This is a deployment requirement, not a user-facing setting.
- WebSocket is not required; the interface uses server-sent events over HTTP.

## 5. Backup, restore, upgrade

- **Backup** — stop the stack with `docker compose stop`, then copy `config/` and `data/` together. Preserve numeric ownership, modes, and ACLs. The copy contains password hashes and provider credentials; restrict access to it.
- **Live backup, if downtime is unacceptable** — snapshot `config/` and `data/` at the same instant, not one after another: a single snapshot covering them, or a coordinated snapshot across the volumes. Independent snapshots taken minutes apart will restore application accounts and user data from different points in time. Validate the snapshot and a test restore on the target storage before relying on it.
- **Restore** — restore `config/` and `data/` from the same backup to a deployment of the same application version. Mount the restored homes and start the container. Verify the home UIDs, workspace GIDs and ACLs, conversation history, and project files. Under rootless Docker restore numeric ownership as taken (§1.3); ids from an ordinary deployment do not map there.
- **Upgrade** — take a stopped backup, pull the new source, and rebuild. The entrypoint recreates accounts with the same IDs and reuses the existing mounts. Check the release notes for changes to OpenCode's configuration or storage format.
- **Rollback** — rebuild from the previous source revision. If OpenCode's own storage changed format, restore the pre-upgrade backup instead; do not mix a new home or database with an older release. OpenCode 2.6.0 made its SQLite migrations forward-only, so a home that a 2.6.x server has opened is one an earlier release is not documented to read: to go back to a release before 2.6.0, restore the pre-upgrade backup rather than reuse the home.

## 6. Deliverables

The repository provides:

1. **Application source** — frontend, backend, and the native OpenCode integration.
2. **Dockerfile** — a reproducible definition of the application and its runtime environment, including the supervisor and account tools.
3. **Docker Compose configuration** — how to build, configure, and run it, including persistent storage and networking.
4. **Entrypoint and supervisor configuration** — per-user Linux accounts with fixed UIDs, home and workspace permissions, generated server passwords, and one server program per user.
5. **Configuration templates** — example application configuration and personal OpenCode configuration.
6. **Automated tests** — application behavior, account provisioning, filesystem permissions, and OpenCode API compatibility with multiple servers.
7. **README** — the entry point for deployment, configuration, usage, and maintenance.

Not required: prebuilt images, a container registry, or separate installation scripts.

## 7. Completion

The initial release is complete when an administrator can clone the repository, configure the deployment, and start it with `docker compose up -d --build`; provision accounts; configure OpenCode; optionally install skills, MCP servers, and plugins; and give users a URL.

From there, users research, investigate, analyze, and produce documents without installing anything locally or touching the server terminal. Subsequent rebuilds and upgrades preserve configuration, credentials, conversations, project files, and local version history.

## 8. Assumptions and limits

- One Linux host with Docker and Compose; no orchestration, no horizontal scaling.
- A small number of trusted users. Accounts are provisioned by the administrator, not self-registered. Each application account has `sudo` inside the container (§3.2), so the users of one deployment can reach each other's homes and must trust each other; they cannot reach the host where the container runs on rootless Docker (§1.3), and do reach it on ordinary Docker. Remove the grant before serving users who should not.
- The entrypoint provisions accounts and permissions as root. The supervisor retains the privilege to start and restart services under their assigned accounts. The backend runs as `desk`, and each OpenCode server runs as its own user.
- Users are separated by Linux accounts, home permissions, and workspace permissions. The backend is trusted across all workspaces and cannot read the private directories inside a home.
- Keep provider keys in the private home configuration or native credential store, outside the workspace. Desk cannot read those private directories. Project overrides such as `opencode.json` are ordinary project files: their contents are visible to the signed-in user, and an upload can replace them.
- There is no central OpenCode policy. Permission rules and provider, MCP, and plugin definitions live in each user's home and can be changed by that user.
- Git and document conversion run inside the same container as `desk`, with a scrubbed environment: every Git command of a snapshot runs in a private repository directory Desk creates per snapshot, with a copy of the index, a private object store, and the project's store as an alternate only, so no command runs against the project's repository (its object store is named only as an alternate and its work tree only as `--work-tree`) and no project-defined command runs. Desk reads project files and publishes objects, the index, the branch, and the reflog during a snapshot through descriptor chains opened component by component with `O_NOFOLLOW`, so a symlink inside `.git` is refused and project content is hashed only from a descriptor (Git's stat refresh may re-read a racy file by name, where no filter can be defined; the work tree's `.gitignore` and `.gitattributes` are read the same way, for rules only); content is stored byte for byte and a snapshot after a snapshot hashes only what changed. A conversion sets `DisableMacrosExecution=true` and the highest macro security level in a fresh profile before LibreOffice starts (LibreOffice ships with High for documents, the image has no Java runtime, and a live macro document could not be run headless). Both run through the Landlock confinement program with only the project (Git) or the conversion's private directory (LibreOffice) and the program files they need; [the security boundary](architecture.md#6-security-boundary) records the exact rights, the seccomp complement, the startup check, and the limits that remain. The backend does not start where Landlock is unavailable. A nested repository is not recorded and a gitlink stays as the project's own Git recorded it; a split index, or more than roughly 150,000 entries, fails every snapshot of that project with a warning. Converted previews are stored in the container-local preview directory.
- Independent process startup, account provisioning, UID mapping, filesystem permissions, concurrent execution, and restart recovery in the packaged deployment are the first integration tests. The OpenCode behavior behind restart recovery was probed on 2.4.3; provisioning and supervision are not validated.
- The pinned OpenCode release is the boundary of supported behavior. A different release is unsupported until the compatibility list in [architecture §7](architecture.md) is re-checked.
