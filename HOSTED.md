# Hosted multi-tenant Atlas: migration plan and shared checklist

> **Paused (owner decision).** Atlas runs on the owner's Mac for one person, using their ChatGPT plan.
> Don't do hosted/multi-tenant work on this branch. The Supabase Auth commit was reverted; it stays in history
> (cf0959b) if hosting is picked up again. Supabase project `atlas` was created and migrated but is unused.

Atlas is a hosted SaaS: **Vercel** (Next.js web + API), **Supabase** (Auth, Postgres, private Storage),
**Railway** (always-on worker). No end user installs anything.

## Working together (more than one agent edits this branch)

- Branch: `remediation`. Never push to `main`.
- Before starting an item, put your name in its **Owner** column, commit and push this file. Skip items someone else owns.
- Small commits; `git pull --rebase origin remediation` before every push. Don't force-push.
- Mark an item done only when it is implemented **and** tested; say how in the Evidence column.

## Infrastructure

| Piece | Where | Status |
|---|---|---|
| Supabase project | `atlas`, ref `ppzzydsceaimsivnzwyq`, us-east-1, free plan | created |
| Vercel project | `atlas` (team "Adam's projects") | exists, no env vars yet |
| Railway project | not created yet | — |
| Google OAuth client (Atlas-owned, Web) | needs the owner in Google Cloud Console | not started |
| Domain | `*.vercel.app` until a custom domain is chosen | — |

## Architecture decisions

1. **Auth**: Supabase Auth via `@supabase/ssr` (email+password, Google, magic link, password reset).
   App tables keep their shape: `users.id` = Supabase `auth.users.id`; first sign-in creates the user's own
   empty workspace (`ensureAccount`). The old single-owner `/setup`, password hashes and `sessions` table go away.
2. **Isolation**: every query stays scoped by `workspace_id` server-side (existing invariant), **plus**
   RLS enabled on every `public` table with no anon/authenticated policies and privileges revoked, so the
   Supabase Data API exposes nothing. Browser never talks to tables directly. Isolation tests cover A vs B
   for every resource.
3. **DB connection**: web on Vercel uses the Supavisor transaction pooler (`prepare: false`); the worker uses the
   session pooler / direct connection. Migrations run from CI/deploy, not from end users.
4. **Storage**: private Supabase Storage bucket `documents`, paths `<workspace_id>/<document_id>/<file>`,
   server-only access with the service key; downloads go through authenticated routes.
5. **Gmail**: one Atlas-owned Google OAuth **Web** client (env vars on Vercel + Railway), redirect
   `https://<app>/api/oauth/google/callback`. Users just click Connect Gmail. The per-user client import UI is removed.
   Until Google verification completes, only listed test users can connect (disclosed in the UI).
6. **AI**: per-user connections only, never shared. Options: (a) Sign in with ChatGPT if OpenAI allows hosted use
   (see `docs/siwc-hosted.md`, external approval may be required), (b) the user's own OpenAI API key with a spending cap.
   Never switch to paid API silently. Codex/agent runs get a per-workspace `CODEX_HOME` and token.
7. **Worker**: Railway service running `apps/worker` (Dockerfile). Jobs already carry workspace/project/run ids and
   checkpoints; credentials are loaded per job from the job's workspace only.

## Checklist

| # | Item | Owner | Status | Evidence |
|---|---|---|---|---|
| 1 | Supabase project created | claude-cloud | done | ref ppzzydsceaimsivnzwyq |
| 2 | Supabase Auth in web app (signup, login, Google, magic link, reset, logout) | claude-cloud | in progress | |
| 3 | `ensureAccount`: new user → own empty workspace | claude-cloud | in progress | |
| 4 | Account deletion (data, storage, Gmail revoke, auth user) | claude-cloud | todo | |
| 5 | Migration: RLS on all tables, revoke anon/authenticated, users.password_hash nullable | claude-cloud | todo | |
| 6 | Pooler-safe DB client (`prepare: false`), apply migrations to Supabase | | todo | |
| 7 | Supabase Storage for documents (upload, read for AI, attachments, delete) | | todo | |
| 8 | Hosted Gmail client from env; remove client-import UI; testing-mode notice | | todo | |
| 9 | Per-user OpenAI API key connection (encrypted, budget required) | | todo | |
| 10 | SIWC for hosted apps: read OpenAI docs, implement if allowed, file interest/registration | claude-cloud | researching | |
| 11 | Per-workspace CODEX_HOME / no shared AI auth in worker | | todo | |
| 12 | Worker Dockerfile + Railway service + env | | todo | |
| 13 | Vercel env vars, build settings, deploy from `remediation` | | todo | |
| 14 | Supabase Auth config: site URL, redirect URLs, Google provider, email templates | | todo | |
| 15 | Rate limits on auth-adjacent and expensive routes | | todo | |
| 16 | Remove local-install path from docs/UI (launcher stays as dev tool only) | | todo | |
| 17 | Isolation test suite (projects, emails, contacts, docs, storage, findings, AI sessions, jobs, credentials, exports, activity) | | todo | |
| 18 | Live acceptance: two real users on the production URL, draft-only Gmail test | | todo | |

## Needs the owner (cannot be automated)

- Google Cloud: create the project/OAuth consent screen/Web client, add test users, later submit verification.
- Paid plans if limits are hit (Railway needs a plan with credit; Supabase/Vercel free tiers to start).
- OpenAI: any SIWC hosted-use application or approval.
