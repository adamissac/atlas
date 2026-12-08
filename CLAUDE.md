# CLAUDE.md

Guidance for AI coding agents working in this repository.

## Current direction (read first; updated 2026-12-03)

- **Product: assistant first.** `PRODUCT_CONTRACT.md` is the source of truth; `CHECKLIST.md` says what works today. Keep both current.
  Five places (Home, Projects, Inbox, Library, Settings) and Ask Atlas on every page. Powerful inside, simple to use.

- **Atlas 2.0 (from 2026-12-08, branch `feature/atlas-intelligence-tasks`):** two products, Outreach and Tasks, on Atlas's own
  models. `ATLAS_2_PROGRESS.md` is its record: read it before touching `core/ai/atlas.ts`, `core/tasks/`, `services/` or `ml/`.
- Atlas is a **personal, single-user app** (one owner, local /setup + password login). Not a multi-tenant SaaS.
- **Website on Vercel** (branch `remediation` → https://atlas-git-remediation-adams-projects-6cf40771.vercel.app,
  behind Vercel Authentication + the Atlas password), **data in Supabase** (project `ppzzydsceaimsivnzwyq`, Postgres +
  private bucket `atlas-documents`), **worker runs on the owner's Mac** (`./atlas start`, autostart) because ChatGPT-plan
  sign-in only works for apps on the user's own computer. Gmail/ChatGPT connect happens from the Mac's localhost site.
- `./atlas cloud` is the one-time move of the Mac's data to Supabase + secrets to Vercel. Secrets never go in chat or git.
- Branch `remediation`. Never push to `main`. More than one Claude session works here: commit small, `git pull --rebase`
  before every push, never force-push, and add a line to `STATUS.md` for each finished piece or change of direction.

## Layout

- `packages/core/src`: all business logic (`db`, `domain`, `email`, `ai`, `research`, `workflow`, `security`, `storage`). Exported as TypeScript source via `@atlas/core` (`"./*": "./src/*.ts"`); `src/index.ts` re-exports everything.
- `apps/web`: Next.js App Router. Pages are server components under `src/app/(app)`. Mutations are server actions in `src/app/actions.ts` with the signature `(prev: ActionState, fd: FormData) => Promise<ActionState>`, used through `ActionForm` / `ActionButton`.
- `apps/worker/src/index.ts`: claims `workflow_jobs` and dispatches to `core/workflow/handlers.ts`.
- `supabase/migrations`: SQL schema (applied by `pnpm db:migrate`).
- Assistant-first pieces: `core/domain/memory.ts` (everything remembered lives in `profile_facts`; `retrieveMemory` picks what one task needs),
  `core/domain/interpret.ts` (rough request → draft project; `project.interpret` job), `core/workflow/assistant.ts` (Ask Atlas: gather records →
  one model turn → typed actions run or proposed by the backend), `core/domain/quality.ts` (deterministic draft checks),
  `core/domain/tracker.ts` (`trackerRows`: the one list behind the project page, exports and Ask Atlas).
- Atlas 2: `core/ai/atlas.ts` (the built-in `atlas` provider: pinned open weights behind `services/inference`),
  `core/tasks/` (`schemas` the action contract, `policy` the rules outside the model, `browser` one throwaway Chrome per task,
  `agent` the loop; the web app imports only `store`), `services/browser-worker` (the runner), `ml/atlasbench` (fictional sites).
- Real-AI checks on fictional data: `scripts/eval-assistant.mts`, `scripts/eval-writing.mts` (preview database only; they refuse any other).

## Commands

```bash
pnpm typecheck        # must stay clean
pnpm test             # vitest; needs Postgres at TEST_DATABASE_URL (default postgres://postgres@localhost:5432/atlas_test)
pnpm build            # next build
pnpm e2e              # browser check of the main paths (simulated AI, local database atlas_e2e via E2E_DATABASE_URL, your Chrome)
pnpm lint             # oxlint
pnpm models           # Atlas's own model service on 127.0.0.1:8484 (first run downloads ~3 GB of pinned weights)
pnpm tasks:worker     # the Tasks runner (its own process; one browser per task)
pnpm tasks:slice      # real model + real browser on the fictional job form; checks what the site's server received
./atlas start|stop    # run web + worker locally (pnpm dev / pnpm worker:dev for reload)
```

## Invariants: do not break

1. **No email leaves without approval** of the exact `draft_versions` row (`email_approvals` is bound to version + content hash). Editing creates a new version.
   "Send without asking" (`email_config.auto_send`) is PAUSED since the email-first pass (Dec 2026): `workflow/autosend.ts`
   approves and queues nothing; a project that had it on keeps the setting and its emails wait. Bringing it back needs the owner's explicit decision.
2. **Sending goes through `outbox_jobs` only** (`requestSend` → `processOutbox`). Never call a provider's `send` elsewhere. Ambiguous results become `uncertain` and are reconciled by Message-ID before any retry.
3. **Duplicate prevention:** run `checkDuplicateOutreach` before initial drafts and sends. Keep the partial unique index `email_drafts_one_initial_per_recipient`.
4. **Never switch AI providers automatically**, and never invent usage limits or remaining quota. Paid API use requires a key plus a budget.
5. **Privacy:** agents receive only confirmed, non-private profile facts and non-`internal` documents (`assembleContext`). Mail sync stores only relevant messages.
6. **Secrets:** encrypt tokens with `encrypt()`, pass logs and errors through `redact()`, and never commit `.env`, uploads or personal files.
7. **Every query is scoped by `workspace_id`.**
8. Simulated providers stay behind `ATLAS_ENABLE_SIMULATED_PROVIDERS=1` and use fictional data only.
10. **Tasks:** a model only proposes. `tasks/policy.ts` decides, submit/pay/delete always wait for the owner's OK bound to the
    exact payload, passwords and codes are never typed by Atlas, an outcome is what the page shows (never the model's word),
    and a task whose session ended is never replayed.
9. Don't present unimplemented features as working. Show an honest "Not implemented" instead.

## Conventions

- `postgres` (porsager) tagged templates; use `sql.begin` for multi-statement invariants.
- zod validates all external and AI input (`ai/schemas.ts`, `domain/projects.ts`).
- Emit user-visible progress with `emitEvent`, and security-relevant actions with `audit`.
- New background work = a new `JobType` + a handler in `workflow/handlers.ts`, made idempotent with `idempotencyKey`.
- UI primitives live in `apps/web/src/components/ui.tsx`; colors come from the CSS variables in `globals.css` (light + dark).
