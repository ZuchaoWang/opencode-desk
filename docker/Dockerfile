# syntax=docker/dockerfile:1
# OpenCode Desk: the application backend, the frontend build, one pinned
# OpenCode release, and the tools the backend shells out to (Git, LibreOffice),
# in a single image. The entrypoint provisions one Linux account per configured
# user and a small supervisor runs the backend as `desk` and one
# `opencode serve` per user. See docs/implementation/deploy.md.
#
# BASE_IMAGE lets operators behind a registry mirror or proxy build the same
# image, for example:
#   docker compose build --build-arg BASE_IMAGE=<mirror>/library/node:24-bookworm-slim
ARG BASE_IMAGE=node:24-bookworm-slim
FROM ${BASE_IMAGE}

ENV DEBIAN_FRONTEND=noninteractive \
    OPENCODE_DISABLE_AUTOUPDATE=1 \
    DESK_CONFIG=/etc/opencode-desk/config.json \
    DESK_STATIC_DIR=/opt/opencode-desk/frontend/dist \
    NODE_ENV=production

# Account and ACL tools (useradd, usermod, setpriv, setfacl), Git for the
# per-project snapshots, LibreOffice for Office previews, and fonts so
# converted documents render with Latin and CJK text.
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
    tini \
    util-linux \
  && rm -rf /var/lib/apt/lists/*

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
COPY docker docker

# The pinned OpenCode release. Its npm package ships the native binary through
# platform-specific optional dependencies, and its postinstall script selects
# the one for this host's CPU (AVX2 or baseline, glibc or musl) and checks that
# it runs. npm 11 does not run the install script of a global package unless it
# is allow-listed, so the script is run explicitly here; without it the
# package's default binary is used, which fails to start on a host without AVX2.
RUN npm install -g @opencode/cli@2.4.3 --no-audit --no-fund \
  && node "$(npm root -g)/@opencode/cli/postinstall.mjs" \
  && npm cache clean --force \
  && opencode --version

# Application configuration is bind-mounted read-only at /etc/opencode-desk
# (root:desk, 0750 / 0640 on the host). Previews live under /tmp/opencode-desk.
RUN install -d -o root -g desk -m 0750 /etc/opencode-desk \
  && install -d -o desk -g desk -m 0750 /tmp/opencode-desk

EXPOSE 8080

# The entrypoint runs as root to provision accounts, then stays as the
# supervisor that owns the services' lifecycles.
ENTRYPOINT ["tini", "--", "/opt/opencode-desk/docker/entrypoint.sh"]
