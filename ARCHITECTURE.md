# Architecture

```
 Browser ──► apps/web (Next.js 16, App Router, server actions, SSE)
                │  reads/writes
                ▼
           PostgreSQL (local or Supabase) ◄──── apps/worker (Node, long-running; your Mac or a server)
                ▲                                   │  claims jobs (FOR UPDATE SKIP LOCKED), leases, heartbeats
                │                                   ├─► AI: Codex SDK (local ChatGPT login) | OpenAI Responses API | simulated
           File storage                             └─► Mail: Gmail REST API | simulated mailbox
   (.atlas/storage or Supabase private bucket)
```

All business logic lives in **`packages/core`** (`@atlas/core`), imported by both the web app and the worker. The original plan sketched separate packages per concern; they were consolidated into one package with folders (`db`, `domain`, `email`, `ai`, `research`, `workflow`, `security`, `storage`) to keep one dependency graph and one test suite.

## Key decisions

| Decision | Why |
|---|---|
| **Local owner account** (scrypt, sha256-hashed session tokens, httpOnly cookie) instead of Supabase Auth | Single-user personal tool. It works the same on local Postgres and Supabase, with no third-party auth dependency. Every query is still scoped by `workspace_id`. |
| **Postgres job queue** (`workflow_jobs`) instead of a separate queue service | One database to back up. `FOR UPDATE SKIP LOCKED` + leases give at-least-once delivery, and idempotency keys + DB constraints make effects exactly-once. |
| **Worker separate from the web app** | Agents run for hours, and the laptop sleeps. Serverless functions can't do that, and Codex auth must stay on your machine. |
| **Codex via `@openai/codex-sdk`** (not the experimental App Server, not scraping) | Officially supported way to use a ChatGPT-plan login programmatically. |
| **Simulated providers** behind `ATLAS_ENABLE_SIMULATED_PROVIDERS=1` | Deterministic tests and demos without touching real accounts. Labeled everywhere, fictional data only. |

## Data model (supabase/migrations/0001_init.sql)

- **Identity:** `workspaces`, `users`, `workspace_members`, `sessions`, `oauth_states`
- **You (memory):** `user_profiles`, `profile_facts`. One row per remembered thing: `kind` (fact, preference, instruction,
  exclusion, example), `project_id` (null = everywhere), `enabled`, `is_private`, `status` (`confirmed` | `pending_review`),
  provenance. `retrieveMemory` returns the rules in scope plus the facts and examples closest to the task (Postgres full text).
- **Requests:** `projects.brief` is the owner's original words; `projects.understanding` is what Atlas made of them (summary,
  assumptions, at most one question). `project.interpret` jobs fill it in; a rules-based first reading shows at once.
- **Ask Atlas:** `agent_messages` (project conversation, or `project_id` null for the general one; `context` = what was on
  screen) and `assistant_actions` (what the backend did, proposed or could not do for each reply). Flow in
  `workflow/assistant.ts`: gather the records the question needs → one model turn returning a reply and typed actions →
  the backend plans each action, then runs it or holds it for a yes.
- **Files:** `documents` → `document_versions` (immutable, sha256, storage key) → `document_extractions`. `project_documents.usage` is `context` | `required_attachment` | `optional_attachment` | `internal`
- **Projects:** `projects` (targets, personal context, email and execution config as validated JSON), `prompt_versions` (immutable), `prompt_templates`
- **People:** `organizations`, `contacts` (global, mergeable), `contact_email_addresses` (unique per workspace on the normalized address, with `verified` + `source_url`), `contact_suppressions`, `project_contacts`
- **Research:** `research_items`, `research_claims` (claim, source URL, evidence, verification status)
- **Mail:** `email_accounts` (encrypted tokens), `email_sync_state`, `email_threads`, `email_messages`, `thread_project_links` (source + confidence)
- **Outreach:** `email_drafts`, `draft_versions` (immutable, content hash), `draft_attachments` (pinned document versions), `email_approvals` (bound to version + hash), `outbox_jobs`, `sent_messages`, `follow_up_tasks`
- **AI:** `ai_connections`, `ai_runs` (status, checkpoint), `agent_events`, `agent_messages`, `usage_records` (`provider_reported` | `application_estimated` | `unavailable`)
- **Ops:** `workflow_jobs`, `worker_heartbeats`, `notifications`, `audit_logs`

RLS is enabled on every table with no policies. Only server-side code with the database URL can read data.

## Goal loop (`workflow/goal-loop.ts`)

One `project.step` job does a bounded unit of work, then checkpoints and enqueues the next step:

1. **Stop conditions:** paused or cancelled, step/runtime/qualified-count limits, token budget, USD budget (project + workspace daily/monthly caps).
2. **Reconcile:** enqueue a mail sync so replies and existing relationships are known.
3. **Research:** call the provider with the assembled context (fixed security policy → project → targets → master prompt → confirmed profile facts → non-internal document text → temporary instructions) and a strict JSON schema. Already-seen candidates are excluded.
4. **For each candidate:** zod validation → **independent verification** (Atlas fetches the cited pages itself, SSRF-safe, and checks that the email address and name actually appear) → upsert contact, claims, research items → **duplicate check** → generate email (second structured call) → **deterministic validation** (recipient verified, no placeholders, length, overclaiming, attachments verified by checksum, duplicate status) → create draft (partial unique index prevents two live initial drafts to one address across all projects) → optionally save it as a mailbox draft.
5. **Checkpoint** (`seen`, counts) and enqueue the next step.

Provider errors: `rate_limit` → job deferred (checkpoint intact). `usage_limit` / `auth` / `unavailable` → run paused with a notification. Atlas never switches providers by itself.

## Duplicate prevention (`domain/dedupe.ts`)

An initial email is blocked if the normalized address (Gmail dot/plus rules, aliases) is suppressed, already has a sent message, has a live draft in any project, appears in a synced conversation, previously bounced, or is found in the connected mailbox (`in:sent to:`, `from:`). The DB unique index is the final guarantee under concurrency.

## Approval and outbox (`domain/drafts.ts`, `domain/outbox.ts`)

- Editing creates a new immutable version, and approvals are bound to `(version, content_hash)`, so any edit voids the approval.
- **Send** = insert an `outbox_jobs` row with idempotency key `send:<versionId>` and a deterministic `Message-ID: <atlas.<key>@atlas.local>`. The worker re-checks the approval, attachments, duplicates and daily limit just before sending.
- A timeout, network error or 5xx after submission marks the job **uncertain**. Before any retry the worker searches the mailbox for `rfc822msgid:<id>`: found → recorded as sent; definitively absent → safe to retry. A crashed `in_progress` job older than 5 minutes is treated as uncertain.

## Mail sync (`email/sync.ts`)

Gmail History API incremental sync (full resync if history expired). Only **relevant** messages are stored: known threads, In-Reply-To/References matches, known contacts, or the project's historical search query. Association order: message references → provider thread → outreach record → contact identity (0.7 confidence, flagged for review) → otherwise unassigned. Replies are classified with deterministic rules. A reply cancels pending follow-ups, and "do not contact" replies add a suppression.

## Realtime

`/api/events` is a Server-Sent Events stream that polls `agent_events` every 1.5 s for the signed-in workspace. Pages use server components plus server actions; `revalidatePath` refreshes after mutations.

## Atlas 2.0: Atlas's own models and Tasks

Added on branch `feature/atlas-intelligence-tasks` (2026-12-08). State: local demo. `ATLAS_2_PROGRESS.md` is the
working record; `SECURITY.md` has the Tasks threat model; `RUNBOOK.md` has the commands.

```
 Owner's browser ──► apps/web  (/tasks, /tasks/[id]; task-actions.ts: create, answer, approve, pause, cancel)
                        │  rows only: tasks, task_approvals, control, owner_input        no browser code in the web app
                        ▼
                   PostgreSQL ── tasks · task_steps · task_approvals · task_artifacts (migration 0027)
                        ▲
                        │  claim (lease + token), kill switch read before every action, steps, heartbeat (mode "tasks")
        services/browser-worker/run.mts  ── the Tasks runner, its own process (pnpm tasks:worker)
            │                         │
            │ one question per turn   │ typed actions only, after the policy says yes
            ▼                         ▼
   Atlas model service           Chromium, one throwaway process + profile per task ──► the task's website(s)
   (services/inference,          request filter: task's sites for navigation, no private
    127.0.0.1:8484, offline,     addresses; pop-ups, dialogs, downloads refused
    pinned open weights)                  │
                                          └─► screenshots ──► private storage (tasks/<workspace>/<task>/step-NNN.jpg)
```

### Data flow of one task

1. **Create.** The owner types a goal and a link. `createTaskAction` builds a `TaskSpec` (`tasks/schemas.ts`): the
   goal, the link's host as the only allowed site, confirmed non-private facts from memory (`retrieveMemory`), what
   kinds of action are allowed (`read`, `prepare` by default), and a step and time budget. `createTask` checks the
   start address and inserts a `queued` row.
2. **Claim.** The runner takes the oldest queued task (`claimTask`: `FOR UPDATE SKIP LOCKED`, lease, a token that only
   grows). A runner whose token is stale can change nothing.
3. **Loop** (`runTask`, `tasks/agent.ts`): look at the page (`BrowserSession.observe`: visible elements and text, a
   screenshot with passwords masked) → the model proposes one action → `decide` (`tasks/policy.ts`) allows it,
   asks the owner, pauses for the owner, or refuses → at most one action runs (`BrowserSession.execute`) → look again
   → write a `task_steps` row. Before every turn the runner re-reads `control` and its lease from the database.
4. **Approval.** Anything that sends data and is not allowed by the task, and every submit, pay or delete, becomes a
   `task_approvals` row with the exact payload and a hash of task + action + page + form. The owner's yes is used
   once, only if the page still hashes the same, in one statement that also checks the lease.
5. **Finish.** The result is read from the page, never from the model: entered values are compared with what the
   page holds (`verifyFields`), and "submitted" needs the site's own confirmation text (`findReceipt`). Without it the
   task ends `uncertain` and is never retried. A task whose runner died is marked `blocked`, not replayed.

Tasks do not use `workflow_jobs`: a task holds a browser for minutes and waits on a person, so it has its own lease
and runner.

### Atlas's models as a provider

`AtlasProvider` (`ai/atlas.ts`) implements the existing `AIProvider` interface, so `runAI`, budgets and usage records
work unchanged. It talks to an OpenAI-compatible service at `ATLAS_INFERENCE_URL` (default `http://127.0.0.1:8484/v1`,
started by `pnpm models`). `ATLAS_MODELS` pins each model to a repo and revision; the revision is written into every
run's model name. There is no fallback to another provider. See `MODEL_CARD.md`.

### Trust boundaries

| Boundary | What crosses it | What guards it |
|---|---|---|
| Owner → web app | Goal, link, answers, approvals | Session; every statement scoped by `workspace_id`; `store.ts` |
| Web app → runner | Rows in the database only | The web app loads no browser code and opens no connection to the runner |
| Runner → model service | Goal, facts, the page as text (or a screenshot in visual mode) | Local HTTP with an optional key; the service runs offline. Sending this to a hosted service is a new boundary that does not exist yet |
| Model → runner | One proposed action | **Untrusted.** zod schema, then `decide`. Unknown means refused |
| Runner → browser | Typed actions on listed elements; fixed page-reading code | No model- or page-supplied code is ever evaluated |
| Browser → website | Requests | In-app filter (`BrowserSession.refuse`). It does **not** see redirects, and there is no network-layer guard yet |
| Website → runner | Page content, redirects, pop-ups, dialogs, downloads | **Hostile.** Visible text only, marked untrusted; pop-ups, dialogs and downloads refused |
| Runner → storage / database | Screenshots, steps, results | Private storage, workspace-scoped rows, RLS on with no policies (0027, 0007) |

What is missing at these boundaries (containers, sandbox, network egress rules, live view) is listed, not implied, in
`SECURITY.md` under "NOT IMPLEMENTED".

### Hosting (written, not run)

`services/browser-worker/Dockerfile`, `services/inference/Dockerfile` and `deploy/compose.yml` describe a hosted
runner and a GPU model service. They have never been built: no Docker and no GPU on the development Mac. Costs and
the approval they need are in `docs/atlas2/HOSTING_COSTS.md`.
