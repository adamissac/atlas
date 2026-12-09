# Runbook: Atlas 2.0 (models, Tasks)

How to run, check, stop and undo the Atlas 2.0 pieces. Written 2026-12-08 for branch
`feature/atlas-intelligence-tasks`. State: local demo. Nothing here is deployed.

Each command is marked **[ran]** (run on the owner's Mac that day, result as described) or **[not run]** (and why).

## Read this first: which database a command touches

`.env` in this folder points `DATABASE_URL` at the **hosted** database (the Mac's data was moved to Supabase by
`./atlas cloud`). `loadEnv` (`packages/core/src/config.ts`) fills in from `.env` only what the shell has not set. So:

- `pnpm db:migrate` or `pnpm tasks:worker` **with no `DATABASE_URL` in front** act on the hosted database.
- Every command below puts a local `DATABASE_URL` in front on purpose. Keep it there.
- `pnpm test` empties the database in `TEST_DATABASE_URL` (`freshDb` drops the `public` schema). Only ever point it at
  a scratch database. Two sessions testing at once need two database names.

## Start and stop

| What | Start | Stop |
|---|---|---|
| Atlas's model service (Mac, `127.0.0.1:8484`) | `pnpm models` **[not run: already running in another session; checked with the next line]** | Ctrl-C in its terminal. From elsewhere: `lsof -nP -iTCP:8484 -sTCP:LISTEN` **[ran]** then `kill <pid>` **[not run: another session is using it]** |
| Is it answering? | `curl -s http://127.0.0.1:8484/v1/models` **[ran: listed `mlx-community/Qwen3.5-4B-MLX-4bit`]** | |
| Test site (AtlasBench) | `node ml/atlasbench/server.mjs 4810` **[ran on port 4899: "AtlasBench on http://127.0.0.1:4899"]** | Ctrl-C |
| What the test site received | `curl -s "http://127.0.0.1:4810/__state"` **[ran: `{"submissions":[],...}`]** | |
| Tasks runner | `DATABASE_URL=postgres://$USER@localhost:5432/atlas_tasks_dev pnpm tasks:worker` | Ctrl-C (it finishes the current step, then stops) |
| Serve the adapter that meets the gates | `ATLAS_ADAPTER=ml/train/adapters/atlas-fast-tasks-lora-v2 pnpm models` (the default `pnpm models` serves the unchanged weights, which score 63.5%) | Ctrl-C |
| Tasks runner, drain and exit | `DATABASE_URL=postgres://$USER@localhost:5432/atlas_tasks_dev pnpm tasks:worker --once` **[ran against a scratch database: "Tasks runner tasks-<pid> ready.", exit 0]** | exits by itself |
| Whole slice: real model, real browser, fictional site | `pnpm tasks:slice --layout=b` (needs `pnpm models`; refuses any database but local `atlas_tasks_dev`) **[not run today; results in `ATLAS_2_PROGRESS.md`]** | exits by itself |
| Web app with Tasks, fictional data | preview config `atlas2-tasks-dev` in `.claude/launch.json` (port 3112, database `atlas_tasks_dev`) **[not run]** | stop the preview |

The runner and the web app must share `DATABASE_URL` and `ATLAS_STORAGE_DIR`, or screenshots will not show.
On your own computer the browser window is visible (needed for the owner to sign in to a site); `ATLAS_TASKS_HEADLESS=1` hides it.

## Tests

```bash
export TEST_DATABASE_URL=postgres://$USER@localhost:5432/atlas_test    # this Mac has no "postgres" role
pnpm typecheck && pnpm lint && pnpm test
```

- Without `TEST_DATABASE_URL` the default is `postgres://postgres@localhost:5432/atlas_test`. That role does not exist
  here, so most tests are skipped and the run fails (`ATLAS_2_PROGRESS.md`, Baseline).
- Tasks tests only: `cd packages/core && TEST_DATABASE_URL=postgres://$USER@localhost:5432/atlas_test pnpm exec vitest run test/tasks.test.ts`
  **[ran against scratch database `atlas_docs_check`: 23 passed, 18 s]**. The 8 browser tests need Chrome installed.
- Full `pnpm test` **[ran against the same scratch database, on a working tree that held other sessions' uncommitted
  edits: 449 passed, 54 s]**. `ATLAS_2_PROGRESS.md` records 411 passed for the last commit.
- `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm e2e` **[not run: other sessions had half-finished edits in the tree]**.

## Apply migration 0027 to a LOCAL database

```bash
psql -h localhost -d postgres -c "create database atlas_scratch"
DATABASE_URL=postgres://$USER@localhost:5432/atlas_scratch \
  ATLAS_ENCRYPTION_KEY=$(head -c 32 /dev/urandom | base64) ATLAS_DATA_DIR=/tmp/atlas-scratch-data \
  pnpm db:migrate
psql postgres://$USER@localhost:5432/atlas_scratch -Atc "select name from atlas_migrations order by 1 desc limit 1"
psql postgres://$USER@localhost:5432/atlas_scratch -Atc "select relname, relrowsecurity from pg_class where relname like 'task%' and relkind = 'r'"
```

**[ran, database named `atlas_docs_check`]**: applied `0001` through `0027` (numbered 0026 when this was run; renumbered after `0026_reply_to.sql` landed); last row
`0027_atlas_intelligence_tasks.sql`; `tasks`, `task_steps`, `task_approvals`, `task_artifacts` all with row level
security on. The throwaway key and data folder keep this scratch database from being tied to the real installation.
Remove it with `psql -h localhost -d postgres -c "drop database atlas_scratch"`.

The **hosted** database: not applied, and not to be applied without the owner's say-so. Note that a hosted build runs
`packages/core/src/db/release-cli.ts`, which applies missing migrations when `ATLAS_AUTO_MIGRATE=1` is set on that
deployment. So merging this branch into a deployed branch **is** a production migration. Treat the merge as one.

## When a task is not moving

Look first (read-only) **[ran, scratch database]**:

```bash
psql "$DATABASE_URL" -c "select id, status, status_reason, control, lease_owner, lease_until, steps_used, updated_at
  from tasks where status not in ('completed','cancelled','failed','prepared','partial','blocked','uncertain') order by updated_at"
psql "$DATABASE_URL" -c "select worker_id, hostname, last_seen_at from worker_heartbeats where mode = 'tasks' order by last_seen_at desc limit 3"
psql "$DATABASE_URL" -c "select seq, decision, risk, decision_reason, page_url, created_at from task_steps where task_id = '<id>' order by seq"
```

| What you see | What it means | What to do |
|---|---|---|
| `queued` and no heartbeat in the last 45 s | No runner is alive (`tasksRunnerOnline`, `tasks/store.ts`) | Start the runner. Check the model service too |
| `waiting_for_input` | Atlas asked a question a required field needs | Answer on the task page |
| `waiting_for_login` (`control = takeover`) | A password, code or CAPTCHA: the owner's to enter | Sign in in the visible browser (shown by default on your own computer), then resume. A hosted runner has no live view yet, so this cannot be finished there |
| `waiting_for_approval` | One exact action waits for a yes | Approve or refuse on the task page. Unanswered for 15 minutes, it ends as "prepared": nothing was sent |
| `running` with `lease_until` long past | The runner died | Do nothing by hand. A running runner marks it `blocked` after the lease is 2 minutes stale (`reapLostTasks`). Atlas never replays steps. Start a new task when ready |
| `blocked` | Refused several steps, looped, lost its browser, or waited too long. `status_reason` says which | Read the reason and the steps. Start a new task if it still makes sense |
| `uncertain` | An approved, irreversible button was pressed and the site showed no confirmation | **Check the site yourself.** Atlas will not retry. Do not start the same task again until you know whether it went through |
| `failed` right away with "model service" in the reason | The model service is down or refused | `curl -s http://127.0.0.1:8484/v1/models`, then `pnpm models` |
| Anything, and you want it to stop now | | **Cancel** on the task page. The runner reads `control` before every action; cancel is final |

Do not edit `tasks.status` by hand, and never clear a lease so that a run "continues": a half-finished run that
resumed could send something twice.

## Rolling back

**Preferred: roll back the code, leave the tables.** 0027 is additive. Its own header says code from before it works
against it unchanged. Redeploy the previous commit; the four tables sit unused.

**Only if the tables themselves must go**, this is the down script. It is documentation: **[not run anywhere]**. It
deletes every task, step, approval and artifact record. Run it only on a database you have just backed up
(`./atlas backup` locally), and on the hosted database only with the owner's explicit approval.

```sql
begin;
-- Stop if anything still uses the 'atlas' provider: the old constraint would reject those rows.
do $$ begin
  if exists (select 1 from ai_connections where provider = 'atlas') then
    raise exception 'ai_connections still has provider = atlas rows; remove or change them first';
  end if;
end $$;
drop table if exists task_artifacts;
drop table if exists task_approvals;
drop table if exists task_steps;
drop table if exists tasks;
alter table ai_connections drop constraint if exists ai_connections_provider_check;
alter table ai_connections add constraint ai_connections_provider_check
  check (provider in ('codex_local','openai_api','simulated','chatgpt'));   -- as left by 0003_chatgpt_signin.sql
delete from atlas_migrations where name = '0027_atlas_intelligence_tasks.sql';
commit;
```

Not undone by the script: screenshot files in storage under `tasks/<workspace>/<task>/`, and any project whose saved
settings name the `atlas` provider. Stop the Tasks runner before running it, and make sure no later migration
depends on these tables.

## Release checklist

1. `git pull --rebase`; working tree clean; on the work branch, never `main`.
2. `pnpm typecheck && pnpm lint && pnpm test` (with `TEST_DATABASE_URL`) all pass; `pnpm build`; `node scripts/release-check.mjs`.
3. `pnpm models` up, then `pnpm tasks:slice` on both layouts: 1 submission after the OK, 0 without it, gates true.
4. `ATLAS_MODELS` revisions match `services/inference/start.sh` and `MODEL_CARD.md`.
5. `SECURITY.md` Tasks threat model re-read: every "NOT IMPLEMENTED" row is either done or still said out loud in
   the product. Nothing is called sandboxed, isolated per tenant, or scanned unless it is.
6. `CHECKLIST.md`, `ATLAS_2_PROGRESS.md` and `STATUS.md` say what is true now.
7. Database: a backup exists; the migration list for the target is known; no statement removes or rewrites data.
8. The owner has approved each item in the next section that this release touches.

## Needs the owner's explicit approval, every time

- **Any change to the hosted database**: applying 0027, or merging to a branch whose build migrates automatically.
- **Any deploy**: the web app, a hosted Tasks runner, a hosted model service.
- **Any spend**: a GPU, a VM, a paid search or model API. Agree a budget cap first (`docs/atlas2/HOSTING_COSTS.md`).
- **Running Tasks against a real website** with real facts, and any real submission.
- **Offering Fara 1.5 or MolmoWeb 2** to anyone: their cards carry use limits (`MODEL_CARD.md`).
- **Running the down script** above on anything but a scratch database.
- **Changing `.github/workflows/`**: this token cannot push workflow files. The proposed change is in
  `docs/atlas2/ci-proposed.yml`.

## Containers (untested)

`services/browser-worker/Dockerfile`, `services/inference/Dockerfile` and `deploy/compose.yml` have never been built
or started: this Mac has no Docker and no GPU. Static check that needs neither **[ran]**:

```bash
node deploy/check.mjs
```

It parses `deploy/compose.yml`, checks that every path the compose file and the two Dockerfiles name exists, that the
required limits are present on the runner, and that the two pinned image tags still exist with the pinned digests
(read-only registry queries).

## One command runs everything on the Mac (9 December)

`./atlas start` now also starts Atlas's own models (`services/inference/start.sh 8484`, adapter v2 unless
`ATLAS_ADAPTER` is set in `.env`) and the Tasks runner (`services/browser-worker/run.mts`). `./atlas stop` and
`./atlas status` cover all four processes: web, worker, tasks, models. Logs: `.atlas/logs/models.log`, `.atlas/logs/tasks.log`.
Set `ATLAS_NO_MODELS=1` in `.env` to run without the models and Tasks runner (for example while training).
The Tasks runner uses the database in `.env`, so on the owner's Mac it picks up the owner's real queued tasks.
