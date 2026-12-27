# OpenCode Desk: the application backend, the frontend build, one pinned
# OpenCode release, and the tools the backend shells out to (Git, LibreOffice),
# in a single image. The entrypoint provisions one Linux account per configured
# user and a small supervisor runs the backend as `desk` and one
# `opencode serve` per user. See docs/implementation/deploy.md.
#
# BASE_IMAGE lets operators behind a registry mirror or proxy build the same
# image, for example:
#   docker compose build --build-arg BASE_IMAGE=<mirror>/library/node:24-bookworm-slim
# PIP_INDEX_URL does the same for the Python package index of the research
# runtime, for hosts where the default index is slow or blocked:
#   docker compose build --build-arg PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/
# Compose also reads both from the environment or from a .env file beside
# compose.yaml. Both are empty by default: the build then uses the default
# registries.
#
# No `syntax=` frontend is named: BuildKit, which `docker compose build` uses,
# fetches docker/dockerfile:1 from Docker Hub at every build, and that request
# fails where only a mirror is reachable. The file uses core instructions only,
# which every builder understands without it.
ARG BASE_IMAGE=node:24-bookworm-slim
FROM ${BASE_IMAGE}

# Re-declared after FROM so the research runtime layer can read it; empty by
# default, which the venv step turns into "no --index-url" (pip's default).
ARG PIP_INDEX_URL=""

ENV DEBIAN_FRONTEND=noninteractive \
    OPENCODE_DISABLE_AUTOUPDATE=1 \
    DESK_CONFIG=/etc/opencode-desk/config.json \
    DESK_STATIC_DIR=/opt/opencode-desk/frontend/dist \
    NODE_ENV=production

# Account and ACL tools (useradd, usermod, setpriv, setfacl), sudo for software
# installation inside the container (deploy.md §3.2), Git for the per-project
# snapshots, LibreOffice for Office previews, and fonts so converted documents
# render with Latin and CJK text.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    acl \
    bash \
    ca-certificates \
    curl \
    fonts-dejavu-core \
    fonts-noto-cjk \
    git \
    libreoffice-calc \
    libreoffice-impress \
    libreoffice-writer \
    passwd \
    sudo \
    tini \
    util-linux \
  && rm -rf /var/lib/apt/lists/*

# The research runtime. The product's users analyze data and produce documents
# through agent skills, and the skills need runtimes a fresh container would
# otherwise lack, so the image carries what those skills call: document and OCR
# tools, a system Chromium for the two browser CLIs, one system-wide Python
# environment, and the npm globals and browsers they need. Versions the skills
# were reviewed against are pinned here and in docker/requirements-research.txt,
# so a rebuild installs the same runtimes. See docs/implementation/deploy.md
# §3.1.

# Document, OCR, and PDF tooling plus a system Chromium. The chromium package
# brings the shared libraries the Playwright browser build below also needs;
# fonts for document rendering are already installed above.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    chromium \
    pandoc \
    poppler-utils \
    python3 \
    python3-venv \
    qpdf \
    tesseract-ocr \
  && rm -rf /var/lib/apt/lists/*

# One system-wide Python environment (Python 3.11) for the statistics,
# plotting, and document skills. Every package, including transitive
# dependencies, is pinned in docker/requirements-research.txt so a rebuild
# installs exactly these versions; the direct pins there (markitdown,
# pymupdf, pdfplumber, statsmodels, pingouin) are the versions the skills
# were reviewed against. The venv is world-readable and root-owned.
COPY docker/requirements-research.txt docker/requirements-research.txt
ENV PATH="/opt/venv/bin:${PATH}"
RUN python3 -m venv /opt/venv \
  && /opt/venv/bin/pip install --no-cache-dir ${PIP_INDEX_URL:+--index-url $PIP_INDEX_URL} -r docker/requirements-research.txt

# The npm globals the document and browser skills drive: docx and pptxgenjs
# for the docx and pptx skills (their scripts require the global modules
# through NODE_PATH, see docker/runtime.env), chrome-devtools-mcp (the
# `chrome-devtools` CLI), @playwright/cli (`playwright-cli`), and the search
# and documentation CLIs. Installed the way @opencode/cli is installed below.
RUN npm install -g \
    @playwright/cli@0.1.25 \
    @tavily/cli@1.0.2 \
    chrome-devtools-mcp@1.13.0 \
    ctx7@0.13.1 \
    docx@9.15.4 \
    firecrawl-cli@1.30.0 \
    pptxgenjs@4.0.1 \
    --no-audit --no-fund \
  && npm cache clean --force

# Browsers for the two browser CLIs, so that no account downloads a browser at
# run time and no browser binary lands inside a user's home:
# - playwright-cli finds the Chromium builds matching its own pin in
#   /opt/ms-playwright (PLAYWRIGHT_BROWSERS_PATH in docker/runtime.env).
# - chrome-devtools launches "Chrome stable" through puppeteer's fixed system
#   path /opt/google/chrome/chrome, so the image's Chromium is linked there.
# The flag file is sourced by the Debian wrapper /usr/bin/chromium: under
# Docker's default seccomp and AppArmor profiles no account can create the
# namespaces Chromium's sandbox needs, not even through the setuid helper, so
# the system Chromium runs with --no-sandbox (verified; see deploy.md §3.1).
COPY docker/chromium-no-sandbox /etc/chromium.d/desk-no-sandbox
RUN PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
      node "$(npm root -g)/@playwright/cli/node_modules/playwright/cli.js" install chromium \
  && mkdir -p /opt/google/chrome \
  && ln -s /usr/bin/chromium /opt/google/chrome/chrome

# The base image owns 1000:1000 as `node`; repurpose it as the backend account.
RUN groupmod -n desk node \
  && usermod -l desk -d /home/desk -s /usr/sbin/nologin node \
  && rm -rf /home/node \
  && install -d -o desk -g desk -m 0700 /home/desk

WORKDIR /opt/opencode-desk

# Production dependencies of the backend and the shared contract only.
COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci --omit=dev --workspace @desk/contract --workspace @desk/backend \
    --ignore-scripts --no-audit --no-fund \
  && npm cache clean --force

COPY shared/dist shared/dist
COPY backend/dist backend/dist
COPY frontend/dist frontend/dist

# The pinned OpenCode release. Its npm package ships the native binary through
# platform-specific optional dependencies, and its postinstall script selects
# the one for this host's CPU (AVX2 or baseline, glibc or musl) and checks that
# it runs. npm 11 does not run the install script of a global package unless it
# is allow-listed, so the script is run explicitly here; without it the
# package's default binary is used, which fails to start on a host without AVX2.
# The version check runs the release as root, which leaves its default temp
# directory, /tmp/opencode, behind in the image: root's, so no account could
# write into it. It is removed here. At run time each server has a directory
# of its own (docker/supervisor.mjs).
RUN npm install -g @opencode/cli@2.6.7 --no-audit --no-fund \
  && node "$(npm root -g)/@opencode/cli/postinstall.mjs" \
  && npm cache clean --force \
  && opencode --version \
  && rm -rf /tmp/opencode

# Software the users install themselves (deploy.md §3.2). The compiler and
# libraries are what pyenv needs to build a Python version; they are the set
# its wiki lists for Debian. The two version managers, nvm and pyenv (with
# pyenv-virtualenv), are pinned like the research runtime and copied into each
# account's home at container start (docker/provision.sh); no version of Node
# or Python is installed here. This layer comes after the heavy downloads so
# that changing a manager or the library list rebuilds none of them.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential \
    libbz2-dev \
    libffi-dev \
    libgdbm-dev \
    liblzma-dev \
    libncurses-dev \
    libreadline-dev \
    libsqlite3-dev \
    libssl-dev \
    libxml2-dev \
    libxmlsec1-dev \
    libzstd-dev \
    patch \
    pkg-config \
    tk-dev \
    xz-utils \
    zlib1g-dev \
  && rm -rf /var/lib/apt/lists/*

ARG NVM_VERSION=v0.42.0
ARG PYENV_VERSION=v2.9.1
ARG PYENV_VIRTUALENV_VERSION=v1.4.1
# Release tarballs from GitHub's codeload host, fetched over HTTP/1.1: a git
# clone and curl over HTTP/2 both failed inside the rootless build on this host
# ("curl 16 Error in the HTTP2 framing layer", "HTTP/2 stream 1 was not closed
# cleanly"). A tarball leaves no .git to remove.
RUN mkdir -p /opt/opencode-desk/toolchains/nvm \
      /opt/opencode-desk/toolchains/pyenv/plugins/pyenv-virtualenv \
  && curl --http1.1 -4 -fsSL --retry 5 --retry-all-errors --retry-delay 2 --connect-timeout 30 \
      -o /tmp/nvm.tar.gz "https://github.com/nvm-sh/nvm/archive/refs/tags/${NVM_VERSION}.tar.gz" \
  && tar -xzf /tmp/nvm.tar.gz --strip-components=1 -C /opt/opencode-desk/toolchains/nvm \
  && curl --http1.1 -4 -fsSL --retry 5 --retry-all-errors --retry-delay 2 --connect-timeout 30 \
      -o /tmp/pyenv.tar.gz "https://github.com/pyenv/pyenv/archive/refs/tags/${PYENV_VERSION}.tar.gz" \
  && tar -xzf /tmp/pyenv.tar.gz --strip-components=1 -C /opt/opencode-desk/toolchains/pyenv \
  && curl --http1.1 -4 -fsSL --retry 5 --retry-all-errors --retry-delay 2 --connect-timeout 30 \
      -o /tmp/pyenv-virtualenv.tar.gz "https://github.com/pyenv/pyenv-virtualenv/archive/refs/tags/${PYENV_VIRTUALENV_VERSION}.tar.gz" \
  && tar -xzf /tmp/pyenv-virtualenv.tar.gz --strip-components=1 -C /opt/opencode-desk/toolchains/pyenv/plugins/pyenv-virtualenv \
  && rm -f /tmp/nvm.tar.gz /tmp/pyenv.tar.gz /tmp/pyenv-virtualenv.tar.gz

# The image's own files come last, below the layers that download: a change to
# a script or to runtime.env then rebuilds none of them.
COPY docker docker

# Application configuration is bind-mounted read-only at /etc/opencode-desk
# (root:desk, 0750 / 0640 on the host). Previews live under /tmp/opencode-desk.
# The desk-sudo group and its sudoers rule let the accounts provisioned at
# start install software inside the container without a password; visudo
# checks the rule at build time.
RUN groupadd --system desk-sudo \
  && install -m 0440 -o root -g root docker/sudoers-desk /etc/sudoers.d/desk \
  && visudo -cf /etc/sudoers.d/desk \
  && install -d -o root -g desk -m 0750 /etc/opencode-desk \
  && install -d -o desk -g desk -m 0750 /tmp/opencode-desk

EXPOSE 8080

# The entrypoint runs as root to provision accounts, then stays as the
# supervisor that owns the services' lifecycles.
ENTRYPOINT ["tini", "--", "/opt/opencode-desk/docker/entrypoint.sh"]
