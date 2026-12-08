# Atlas Tasks runner (services/browser-worker/run.mts) with its own bundled Chromium.
# STATUS: UNTESTED. Docker is not installed on the machine this was written on; the image has never been built or run.
# Build from the repo root:   docker build -f services/browser-worker/Dockerfile -t atlas-browser-worker .
# Run it only with the limits in deploy/compose.yml (read-only root, no capabilities, seccomp profile, quotas).
#
# Base: the official Playwright image for exactly the playwright-core version in pnpm-lock.yaml (1.65.2), pinned by
# digest. Tag and digest read from https://mcr.microsoft.com/v2/playwright/manifests/v1.65.2-noble on 2026-12-08.
# The bundled Chromium in /ms-playwright matches that playwright-core build; change both together.
FROM mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5

# The base image ships Node 26 (its Dockerfile.noble says NODE_VERSION=26); the repo is developed on Node 22/24.
# Running the runner on Node 26 is UNVERIFIED.
RUN npm install -g pnpm@10.28.0 && npm cache clean --force

WORKDIR /app
# Only named paths are copied (never "COPY . ."), so .env, .atlas/, uploads and git history cannot enter the image.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/core/package.json packages/core/tsconfig.json packages/core/
# tsx (a devDependency of @atlas/core) runs the TypeScript source, so dev dependencies are installed too.
RUN pnpm install --frozen-lockfile --filter @atlas/core && pnpm store prune
COPY packages/core/src packages/core/src
COPY supabase/migrations supabase/migrations
COPY services/browser-worker/run.mts services/browser-worker/run.mts

# "bundled" = Playwright's own Chromium from the image, not an installed Chrome (tasks/browser.ts).
# ATLAS_HOSTED=1 turns off loopback targets for tasks (tasks/policy.ts checkUrl).
# HOME and the XDG dirs point into /tmp, which deploy/compose.yml mounts as tmpfs: the browser profile, caches and
# tsx's compile cache live in memory and vanish with the container. Nothing else in the image is writable.
ENV NODE_ENV=production \
    ATLAS_BROWSER_CHANNEL=bundled \
    ATLAS_HOSTED=1 \
    HOME=/tmp \
    XDG_CONFIG_HOME=/tmp/.config \
    XDG_CACHE_HOME=/tmp/.cache

# Non-root. "pwuser" is created by the Playwright image. App files stay owned by root and are read-only to it.
USER pwuser
WORKDIR /app/packages/core

# Healthy = this container's runner wrote its heartbeat row in the last 45 s (it writes one every 15 s; run.mts).
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 CMD ["node", "-e", "const sql=require('postgres')(process.env.DATABASE_URL,{max:1,connect_timeout:5});sql`select 1 from worker_heartbeats where mode='tasks' and hostname=${require('os').hostname()} and last_seen_at>now()-interval '45 seconds'`.then(r=>sql.end().then(()=>process.exit(r.length?0:1)),()=>process.exit(1))"]

# Same command as "pnpm tasks:worker". Add "--once" to drain the queue and exit (one short-lived container).
ENTRYPOINT ["node", "--import", "tsx", "../../services/browser-worker/run.mts"]
