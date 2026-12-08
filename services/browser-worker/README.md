# Tasks runner (browser worker)

`run.mts` is the Tasks runner: it claims queued tasks one at a time and runs each in its own throwaway Chromium
(`packages/core/src/tasks/`). This folder also holds a container definition for running it on a Linux host.

**Status of the container: untested.** Docker is not installed on the Mac this was written on (2026-12-08). The image
has never been built or started. What was checked without Docker is listed at the end.

## Run it today (no container)

```bash
DATABASE_URL=postgres://$USER@localhost:5432/atlas_tasks_dev pnpm tasks:worker          # keep running
DATABASE_URL=postgres://$USER@localhost:5432/atlas_tasks_dev pnpm tasks:worker --once   # drain the queue, exit
ATLAS_TASKS_HEADLESS=1 ...                                                             # hide the browser window (it is visible by default on your own computer)
```

Always give `DATABASE_URL` explicitly. Without it the runner reads the repo's `.env`, which on the owner's Mac points
at the hosted database (see `RUNBOOK.md`).

## The container

| File | What it is |
|---|---|
| `Dockerfile` | `mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3…d2e5`, the official image for the `playwright-core` version in `pnpm-lock.yaml` (1.65.2). Non-root user `pwuser`, `ATLAS_BROWSER_CHANNEL=bundled`, heartbeat health check. Copies named paths only, so `.env` cannot enter the image. |
| `seccomp.json` | Playwright's published profile, copied unchanged from `https://github.com/microsoft/playwright/blob/v1.65.2/utils/docker/seccomp_profile.json` (sha256 `cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849`). Playwright's Docker guide describes it as Docker's default profile "with extra user namespace cloning permissions", needed "to run Chromium with sandbox". |
| `../../deploy/compose.yml` | The run-time limits: `read_only`, tmpfs `/tmp` (profile and caches in memory), `cap_drop: [ALL]`, `no-new-privileges`, the seccomp profile, 4 GB memory with no swap, 2 CPUs, 512 processes, no ports, no volumes, no Docker socket. |

Build and start (on a host that has Docker; not run here):

```bash
docker build -f services/browser-worker/Dockerfile -t atlas-browser-worker .
docker compose -f deploy/compose.yml --env-file deploy/.env up browser-worker
```

Time and step quotas are in the task, not the container: `budget.maxSteps` (default 40, max 200) and
`budget.maxMinutes` (default 15, max 120) in `tasks/schemas.ts`, enforced in `runTask` (`tasks/agent.ts`).

## What Docker does not enforce

Be exact about this before calling the runner "sandboxed".

1. **Outbound network.** A Docker bridge network reaches everything the host reaches: the cloud metadata address
   `169.254.169.254`, the host's private subnet, other containers' published ports. Compose has no outbound allow or
   deny list. `internal: true` would cut the runner off from the sites it is meant to visit.
2. **The in-app filter does not see redirects.** `BrowserSession.refuse` (`tasks/browser.ts`) checks every request the
   page starts: the task's sites for top-level navigation, and no private, loopback, link-local or metadata address
   (including names that resolve to one). Checked on 2026-12-08 with Chrome and playwright-core 1.65.2 on two local
   servers: a `302` from an allowed address to a second address was followed, and the route handler was called for
   the first request only. So an allowed site can redirect the browser to an address the filter would have refused.
   Until that is fixed in code, the network layer is the only control for redirects.
3. **Chromium's own sandbox is off.** `chromium.launch` in `tasks/browser.ts` does not set `chromiumSandbox`, and
   Playwright's type definitions say "Enable Chromium sandboxing. Defaults to `false`". The seccomp profile allows
   the sandbox; the code does not turn it on yet. One line in `browser.ts` (`chromiumSandbox: true`), then a test in
   this container.
4. **One container is not one tenant.** `claimTask` (`tasks/store.ts`) takes the oldest queued task of any workspace.
   The container isolates the runner from the host; it does not separate one workspace's run from the next. Each
   task does get a new Chromium process and a new profile, closed at the end (`BrowserSession.open` / `close`).
5. **The runner holds application secrets.** `DATABASE_URL` and the storage key are in the same container as the
   browser. There are no host credentials (no volumes, no socket, no cloud role should be attached), but a browser
   escape inside the container reaches those two. Splitting browser and runner into two containers is not built.

## What the host must add (documentation only; not run, not tested)

Linux host, bridge name `atlas-tasks0` and subnet `192.168.250.0/24` from `deploy/compose.yml`. Insert in this order
so the first rule ends up last:

```bash
# Forwarded traffic from the runner: nothing private, nothing link-local (metadata), nothing carrier-grade NAT.
for net in 169.254.0.0/16 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10; do
  iptables -I DOCKER-USER -i atlas-tasks0 -d "$net" -j DROP
done
# Only if the model service is on a private address: let the runner reach exactly that address and port.
iptables -I DOCKER-USER -i atlas-tasks0 -d "$ATLAS_INFERENCE_IP" -p tcp --dport 8000 -j ACCEPT
# The host itself (its SSH, its Docker API, anything on the bridge gateway).
iptables -I INPUT -i atlas-tasks0 -j DROP
```

IPv6 is switched off on the bridge (`enable_ipv6: false`) so these IPv4 rules are the whole story. On a hosted
platform use its equivalent and treat it as required: an egress policy or security group that denies
`169.254.169.254` and the RFC 1918 ranges, IMDSv2 with hop limit 1 on AWS, no instance role or service account on the
machine, and one short-lived container or microVM per sensitive run. Download size and type limits are not needed
today because every download is refused (`acceptDownloads: false` and the `download` handler in `tasks/browser.ts`).

## Checked without Docker (2026-12-08)

- Tag `v1.65.2-noble` exists and its digest is the one pinned: `HEAD https://mcr.microsoft.com/v2/playwright/manifests/v1.65.2-noble`.
- `playwright-core@1.65.2` is the only version in `pnpm-lock.yaml`.
- `deploy/compose.yml` parses as YAML and every path it or the Dockerfile names exists (script in `RUNBOOK.md`).
- The health check's query runs against a local database and matches a fresh runner's heartbeat row.

Not checked: the build, `pnpm install` inside the image, Node 26 (the image's Node) with this code, Chromium starting
under `read_only` + `cap_drop: ALL` + the seccomp profile, the firewall rules, AppArmor limits on user namespaces
(Ubuntu 24.04 hosts).
