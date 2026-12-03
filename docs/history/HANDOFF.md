# Atlas handoff (from cloud session 01F3dz8P, 2026-12-03)

Everything the next Claude needs. Read this, CLAUDE.md, and STATUS.md first.

## 1. What the owner wants right now

- Atlas is a **personal, single-user** app that helps the owner organize research and outreach. **No multi-tenant SaaS.**
  (An earlier request asked for a full multi-user SaaS; the owner later said "we don't need to support others".)
- The owner wants to **open Atlas from their phone, without running anything**.
- Chosen architecture:
  - **Website on Vercel**, built from the `remediation` branch.
  - **Data in Supabase**: Postgres, plus a private Storage bucket for uploaded files.
  - **Worker (AI research, Gmail sync, sending) runs on the owner's Mac.** It autostarts at login and uses the owner's
    ChatGPT plan. OpenAI only allows "Sign in with ChatGPT" plan usage for apps on the user's own computer, using a
    loopback 127.0.0.1 redirect; a hosted app would need a paid OpenAI API key.
- The owner asked "can you just do this for me": they want as much as possible done for them. They are low on usage
  and prefer short, simple answers. They don't want to run "a bunch of stuff".

## 2. Current state (all pushed to `origin/remediation`, HEAD d507337 or later)

Done and tested:
- **Multi-user Supabase Auth commit cf0959b was reverted** (d4f73df). The app is back to single-owner auth: `/setup`
  creates the owner with a password, `sessions` table, cookie `atlas_session`.
  - In hosted mode `/setup` requires `ATLAS_SETUP_TOKEN`. Not needed if the owner's data is copied over, because the
    owner already exists.
- **68af89e, hosted single-user tweaks:**
  - `packages/core/src/db/client.ts`: `cleanUrl()` strips `supa=`/`pgbouncer=` query params. postgres.js would send
    them to the server as connection parameters; verified this was a real bug. Pooler is detected by
    `pooler.supabase.com` or `:6543` (sets `prepare: false`).
  - `config.ts`:
    - `databaseUrl` falls back to `POSTGRES_URL`.
    - `appUrl` falls back to `https://$VERCEL_PROJECT_PRODUCTION_URL`.
    - `storageDriver` defaults to `supabase` when hosted (`VERCEL` or `ATLAS_HOSTED=1`).
    - `supabaseServiceKey` reads `SUPABASE_SECRET_KEY` or `SUPABASE_SERVICE_ROLE_KEY`.
  - Sign-in lockout is counted in the DB (`audit_logs` action `login.failed`, 10 per 15 min, global), so it holds across
    Vercel instances. `core.TooManyAttemptsError`.
  - Migration `0007_lock_data_api.sql`: RLS on every table and revoke anon/authenticated (no-op on plain Postgres).
  - `/api/events` SSE: `maxDuration = 60`, the stream ends itself after 50 s, and it resumes from the `Last-Event-ID`
    header.
  - On the hosted site:
    - Gmail connect (when the Google client is the "installed"/Desktop type) and "Continue with ChatGPT" say "do this
      from Atlas on your Mac (localhost:3000)". Their routes also redirect with that error.
    - Worker-offline messages now say Atlas isn't running on the Mac.
  - Test `packages/core/test/hosted.test.ts`: RLS on every table, the lockout, and the pooler URL cleanup.
- **d507337, `./atlas cloud`** (bash function in `./atlas`): the one-time move from the Mac's local Postgres to Supabase.
  Steps, in order:
  1. Asks (hidden input) for the Supabase **Session pooler** URI (`...pooler.supabase.com:5432/...`) and checks it with
     `psql`. Derives the transaction pooler URI by swapping in port `6543` (used by Vercel).
  2. Asks for the Supabase **secret key** (`sb_secret_...` or a legacy `eyJ...`) and checks it against the
     `atlas-documents` bucket.
  3. Refuses unless the Supabase `users` set is empty or the same as the Mac's, so it is re-runnable.
  4. Stops Atlas (an EXIT trap tells the owner `./atlas start` restores it), backs up the Mac database, and runs
     migrate-cli on the Mac database and then on Supabase.
  5. Copies files: `packages/core/src/storage/copy-cli.ts` reads `document_versions` from the Mac database and uploads
     `.atlas/storage` files with upsert. Tested against a mock HTTP server.
  6. Checks that the migration lists match.
  7. Copies the database in one transaction:
     `set session_replication_role = replica`, then a DO block that truncates every public table except
     `atlas_migrations`, then `pg_dump --data-only --exclude-table=atlas_migrations`, piped to
     `psql -1 -v ON_ERROR_STOP=1`. Tested between two local databases: every table count matched and sequences were
     set. The circular FK on `contacts` is handled by the replica role, which Supabase documents for restores.
  8. Checks row counts for users, workspaces, projects, documents, email_accounts, email_drafts and contacts.
  9. Vercel: `npx -y vercel@latest` whoami/login, then `vercel link --yes --project atlas --scope adams-projects-6cf40771`.
     For each of `DATABASE_URL` (6543 URI), `ATLAS_ENCRYPTION_KEY` (from the Mac's .env), `SUPABASE_SECRET_KEY`, and
     `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` if set in .env: `vercel env rm` then `vercel env add NAME preview
     remediation`, scoped to the remediation branch.
  10. Updates the Mac's .env: `DATABASE_URL` becomes the Session pooler URI (the old one is kept as
      `ATLAS_LOCAL_DATABASE_URL_BEFORE_CLOUD`), `ATLAS_STORAGE_DRIVER=supabase`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`.
  11. `start --no-open`, then `autostart on`.
  - **Not yet run by the owner.** The Vercel CLI flags (`env add NAME preview BRANCH` with value on stdin,
    `env rm ... --yes`, `link --yes --project --scope`) are written from memory and haven't run live. If one fails,
    fix the flag.
- CLAUDE.md "Current direction" and STATUS.md describe all this. HOSTED.md is marked superseded (historical
  multi-tenant plan).
- Checks: `pnpm typecheck` (all three packages exit 0), `pnpm lint` clean, `pnpm test` 118/118, `pnpm build` OK.

## 3. Infrastructure (IDs; no secrets are stored anywhere in git or chat)

- **GitHub:** `adamissac/atlas` (private). Work branch `remediation`. `main` has an older line; never push or merge to
  main.
- **Supabase:**
  - Project `atlas`, ref `ppzzydsceaimsivnzwyq`, region us-east-1, org `npslugdyfudatuelxqzg` ("hackgt13", free plan).
  - URL `https://ppzzydsceaimsivnzwyq.supabase.co`. Publishable key (public): `sb_publishable_3Yey_cHrtSskUegnR_27pQ_s57Y6X-A`.
  - Schema applied via MCP is **byte-identical** to the app's migrations 0001–0006 (verified with md5 of columns,
    indexes and constraints). `atlas_migrations` lists 0001–0006. 0007_lock_data_api is applied by `./atlas cloud`;
    its effect is already in place.
  - The DB is **empty** (0 users). Private bucket `atlas-documents` (25 MB limit).
  - Checked from outside: Data API returns 401/permission denied for tables; storage list shows nothing to the anon key.
  - Advisor: only the info "RLS enabled, no policy" (intended).
  - The DB password was never shown to Claude. The owner resets it in the dashboard (Database settings).
- **Vercel:**
  - Team `team_RSZHeROOqrmI8lGN8OJ1vPvA` (slug `adams-projects-6cf40771`), project `atlas`
    `prj_FqGWWSnIt80kuRZXN7LRcfgXBKdN`, framework nextjs, Node 24.x.
  - Git-connected: every push to `remediation` builds a preview. All recent builds are READY.
  - **Site URL (stable branch alias):** https://atlas-git-remediation-adams-projects-6cf40771.vercel.app
  - Vercel Authentication (SSO) is on (`all_except_custom_domains`), so the owner signs in to Vercel once per device,
    then with the Atlas password. Kept on deliberately because the site can reach the owner's email.
  - Preview env already set, scoped to gitBranch `remediation`: `ATLAS_APP_URL` (the URL above),
    `SUPABASE_URL`, `ATLAS_STORAGE_DRIVER=supabase`.
  - Secrets (`DATABASE_URL`, `ATLAS_ENCRYPTION_KEY`, `SUPABASE_SECRET_KEY`) are set by `./atlas cloud` from the Mac.
  - **After the owner runs `./atlas cloud`, trigger a redeploy of remediation** (push a commit, or the Vercel MCP) so
    the new env vars load. Then check the site: `/api/health` returns JSON, and login works.
- **Railway:** account exists (user adamissac); nothing created and not needed now.
- **Owner's Mac:**
  - `Adams-MacBook-Pro-2`, Atlas folder "atlas". It is in the Remote Control list but **not offered to cloud sessions**
    (reason not_available: the Claude app may need updating, or the folder is in a hidden dir), so cloud sessions can't
    run commands there.
  - Mac sessions seen earlier: "Atlas setup from SETUP.md" (session_01F3dz8PU2HqihgiNUf8xoga) and
    session_01F3dz8QX96kAqAKdZ6mrk6e. Both were idle.
  - The Mac install uses local Postgres 16 (Homebrew), Node 22, pnpm, a Gmail Google client of type **Desktop app**
    imported in Integrations (stored encrypted in the DB), and ChatGPT via Sign in with ChatGPT / Codex.
- Cloud container network allowlist (env "atlas") includes ppzzydsceaimsivnzwyq.supabase.co and atlas-ashen-mu.vercel.app.

## 4. What's left to do

1. Owner runs on the Mac, in the Atlas folder:
   `git pull origin remediation`, then `./atlas cloud`. If you are a Claude running **on the Mac**, you can run it with
   the owner (they type the secrets themselves).
2. Redeploy remediation on Vercel. Check `/api/health` (a 401/SSO page from outside is expected; use the Vercel MCP
   `web_fetch_vercel_url` or `get_access_to_vercel_url`). Check the runtime logs for DB or storage errors.
3. Owner opens the site on the phone, signs in to Vercel, then signs in to Atlas, and adds it to the Home Screen.
4. Confirm on the Mac that the worker is online (`./atlas status`, and the Settings → Diagnostics page on the site).
5. Optional:
   - Delete the stale "atlas-ashen-mu" production deployment from `main`, or point it at remediation.
   - A Web-type Google client would let Gmail reconnect from the phone too; it's not needed now.
   - Make autostart use launchd KeepAlive so the worker restarts if it crashes.

Known limits to tell the owner:
- Research and sending only happen while the Mac is awake. Approvals made on the phone go out when the Mac is on.
- Gmail and ChatGPT connect/reconnect must be done on the Mac at localhost:3000.
- While the owner's Google app is in Testing, Gmail must be reconnected every 7 days.

## 5. Rules the owner set (keep following them)

- **Secrets:** never ask for passwords, keys or MFA codes in chat; the owner types them into dashboards or the Mac
  terminal. Never commit `.env`, résumés, email content or secrets. Never distribute the OAuth client secret.
- **Email safety:**
  - No real external emails during testing; any real send needs explicit approval and a controlled recipient.
  - No email leaves without approval of the exact draft version.
  - Never silently fall back to another Gmail account. Replies go from the original mailbox.
  - Don't delete or modify unrelated mailbox messages.
- **AI providers:**
  - Never switch providers automatically, and never silently start paid OpenAI API billing.
  - Never invent quota or remaining-usage numbers.
  - Don't scrape ChatGPT. No shared or copied Codex credentials, cookies or undocumented endpoints.
- **Branch and data:**
  - Don't merge unfinished work into main. Preserve history. Don't force-push.
  - Don't delete or overwrite the owner's existing data.
  - Don't enable paid billing without explicit approval.
  - Don't publish the repo.
- **Honesty and code style:**
  - Don't claim something is fixed unless it's implemented and tested; show an honest "Not implemented" for missing
    features.
  - Simulated providers stay behind `ATLAS_ENABLE_SIMULATED_PROVIDERS=1`.
  - Every query is scoped by `workspace_id`. Encrypt tokens with `encrypt()`.
  - Keep it simple, with no enterprise over-engineering. The owner prefers short, plain answers.
- **Commits:**
  - End every commit message with:
    ```
    Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
    Claude-Session: https://claude.ai/code/session_01F3dz8PJGAfwZuHjVEc9oxc
    ```
    (use your own session URL)
  - No model IDs in commits. Never disable git hooks.
  - Running downloaded binaries such as gitleaks was denied earlier; don't work around it.
- **Coordination:** two Claude sessions work on this repo. Commit small and often, `git pull --rebase origin remediation`
  before each push, and add a line to STATUS.md for each finished piece or change of direction. The owner explicitly
  asked to "constantly commit and update information on git so the other Claude session understands".

## 6. Codebase quick map

- Monorepo (pnpm):
  - `packages/core` (`@atlas/core`): db, domain, email, ai, research, workflow, security, storage.
  - `apps/web`: Next.js 16 App Router, server actions in `src/app/actions.ts`, UI in `src/components/ui.tsx`.
  - `apps/worker`: claims `workflow_jobs`.
  - `supabase/migrations` (0001–0007).
- **Launcher `./atlas`:** setup, start, stop, restart, status, doctor, logs, backup, update, autostart on|off, app
  (creates Atlas.app), uninstall, cloud. The web app listens on 127.0.0.1:3000.
- **Migrations:**
  - `migrate-cli.ts` migrates, then runs `bindInstallation`. Each database belongs to one install folder
    (`.atlas/install.json`), and a `key_check` row refuses the wrong `ATLAS_ENCRYPTION_KEY`.
  - Exit code 2 means refused. `--adopt` links an existing database.
  - The copied `installation` row keeps the Mac's id, so the Mac worker passes the check against Supabase.
- **Features:**
  - Project workflows: outreach (people → verified email → draft → approval → outbox), research, opportunities
    (sourced findings with verified quotes).
  - Gmail OAuth (PKCE, single-use state, Desktop client loopback), mail sync and backfill, duplicate prevention
    (unique index `email_drafts_one_initial_per_recipient`), outbox with reconciliation.
  - Codex/ChatGPT sign-in (`ai/chatgpt-auth.ts`, `ai/codex.ts` `resolveCodexAuth`: own sign-in first, then the Codex
    CLI login on the machine). OpenAI API key provider with budget.
- **Tests:** `service postgresql start`, then `pnpm test` (TEST_DATABASE_URL defaults to
  postgres://postgres@localhost:5432/atlas_test). vitest runs files sequentially.
- **Gotchas:**
  - Don't trust piped typecheck output; check the exit code per package with `npx tsc --noEmit -p .`.
  - Delete `apps/web/.next/types` if Next complains about deleted routes.
- **Supabase connection notes:**
  - The direct DB host is IPv6-only, so use the poolers.
  - Session pooler (5432) is for the Mac worker and migrations: supports prepared statements and long connections.
  - Transaction pooler (6543) is for Vercel: `prepare: false`.

## 7. History in one paragraph

Atlas was built as a local-first Mac app.
1. Remediation work fixed the audit findings (outbox, goal loop, verification, security), added Gmail onboarding
   without .env, Sign in with ChatGPT, a macOS launcher, personal-data scrubbing, and project workflows (d34a0c4).
2. The owner then asked for a full multi-tenant hosted SaaS. A plan was written (HOSTED.md), and Supabase/Vercel were
   set up and Supabase Auth was implemented (cf0959b).
3. The owner then said single-user is enough, so that commit was reverted (d4f73df).
4. The owner then asked to open Atlas from their phone without running things, which led to the current
   Vercel + Supabase + Mac-worker setup (68af89e, d507337).

Notes on ChatGPT for hosted apps, from OpenAI's docs:
- Plan inference via Sign in with ChatGPT is documented only for locally hosted/open-source apps.
- Hosted apps need OpenAI approval (interest form https://openai.com/form/sign-in-with-chatgpt-interest/).
- The details are in `docs/siwc-hosted.md`.

## 8. Getting the other Claude connected (it starts with no access)

There are **no secret keys to hand over**. This session never saw the DB password, the Supabase secret key or
`ATLAS_ENCRYPTION_KEY`. It worked through connectors (MCP tools) signed in with the owner's accounts. To give another
Claude the same reach:

- **Claude Code on the Mac (best):** it can run `./atlas cloud` directly. The owner pastes the Supabase URI and secret
  key into the terminal when asked, and signs in to Vercel in the browser when it opens. No connectors are needed.
- **Connectors (claude.ai → Settings → Connectors):** turn on **Vercel**, **Supabase** and **GitHub** for that session.
  Then the IDs in section 3 are all it needs (Supabase ref `ppzzydsceaimsivnzwyq`, Vercel team
  `team_RSZHeROOqrmI8lGN8OJ1vPvA`, project `prj_FqGWWSnIt80kuRZXN7LRcfgXBKdN`, repo `adamissac/atlas` branch
  `remediation`).
- **Cloud (web) Claude session:** its environment's network must allow `ppzzydsceaimsivnzwyq.supabase.co`, and the
  `adamissac/atlas` repo must be attached.
- **Secrets still come only from the owner, typed into dashboards or the Mac terminal:**
  - Database password: Supabase → Database settings → Reset password.
  - Secret key: Supabase → Settings → API Keys → Secret keys.
  - `ATLAS_ENCRYPTION_KEY`: already in the Mac's `.env`.
