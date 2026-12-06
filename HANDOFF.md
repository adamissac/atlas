# Handoff for the next Claude session (written 2026-12-05)

Read this, then `CLAUDE.md` (rules and invariants), `PRODUCT_CONTRACT.md` (what Atlas must be), `CHECKLIST.md` (each contract item:
Done / Part / No) and `OVERNIGHT_PROGRESS.md` (what was done last, with evidence). The older handoff in `docs/history/` is superseded.

## Where the work is

- **Branch `overnight/assistant-first`**, draft PR https://github.com/adamissac/atlas/pull/4, base `remediation`. All work described
  here is on this branch. It is **not merged**. Start from it: `git fetch origin && git checkout overnight/assistant-first`.
- `remediation` is what Vercel deploys (the hosted site). It is at `75fa94b` and does **not** have the overnight work.
- The owner's Mac runs web + worker from this folder, currently on the overnight branch (the owner ran `./atlas restart` there).
  The live Supabase database already has migrations 0009 and 0010 (both additive). The hosted site still works with them.
- Never push to `main`. No force-push. `git pull --rebase` before every push. Add a line to `STATUS.md` per finished piece.
- Commit messages: plain text, **no `Co-Authored-By`, no session links, no "Generated with" lines** (owner's standing rule).

## State when this was written

- `pnpm test` 173 passed, `pnpm lint` and `pnpm typecheck` clean, `pnpm e2e` 19 browser stages passed, CI green on the PR.
- Two independent reviews were done and their findings fixed (see `OVERNIGHT_PROGRESS.md`). Code written after commit `09de838`
  was reviewed only by its author, because review agents hit an API usage limit.
- Nothing was ever checked against a real Gmail account or the owner's real data: Gmail is not connected and there is no résumé.

## What still needs doing, most valuable first

1. **Independent review of the code after `09de838`**, then merge PR #4 into `remediation` if it holds up. Scope:
   `git diff 09de838..origin/overnight/assistant-first`. Look hardest at `packages/core/src/workflow/assistant.ts` (the gate that
   decides which actions run without the owner's yes), `packages/core/src/domain/interpret.ts` (field-by-field apply),
   `packages/core/src/workflow/learn.ts`, `packages/core/src/domain/contacts.ts` (`giveContactEmail`),
   `apps/web/src/components/ask-atlas.tsx`, `apps/web/src/components/chatgpt-import.tsx`.
   Merging deploys the hosted site. The database is already migrated, so no extra step is needed.
2. **First real use with the owner** (needs the owner at the Mac, `http://localhost:3000`): connect Gmail, upload the résumé in
   Library › Memory and confirm the facts, then run one small real outreach project **draft-only**. Check: mail sync, the
   duplicate check against the real mailbox, drafts saved to Gmail, and whether the emails read like the owner. No real send
   without the owner's explicit approval of that email and a recipient they chose.
3. **The owner must rate the writing.** The contract asks for a review against emails the owner approves; so far only Claude has
   read the generated emails. After a few approved emails, have the owner save two or three as examples (button on an approved
   email) and compare new drafts against them.
4. **Put `pnpm e2e` into CI.** It needs Chrome (present on GitHub runners), a second Postgres database `atlas_e2e`, and
   `E2E_DATABASE_URL`. Editing `.github/workflows/ci.yml` needs a token with the `workflow` scope
   (`gh auth refresh -h github.com -s workflow`, run by the owner).
5. **Try the ChatGPT export picker with a real export.** It was tested only with a made-up `conversations.json` in the documented
   shape (Library › Memory › "Bring it in from ChatGPT"). If the real file differs, fix `readExport` in `chatgpt-import.tsx`.
6. **Not built** (each needs real design, not a quick patch):
   - Streaming answers in Ask Atlas. Answers come through the job queue and the ChatGPT-plan path (Codex SDK) returns a reply only
     when complete. The panel shows the real step in progress instead.
   - A screenshot as a request. The AI provider interface (`packages/core/src/ai/types.ts`) takes text only.
   - Bulk actions on people. Do not add any that approve, send or reject several emails at once: approval must stay one exact
     email at a time (invariant 1).
   - Editing or regenerating a single chat message; keyboard navigation in lists; an owner field on a person.
7. **Rows marked "Part" in `CHECKLIST.md`**: each row names its own gap. Work them only when the owner asks or real use shows the need.

## Known behaviour that may look like a bug

- After a web lookup or with mail in view, Ask Atlas asks for a yes before every action for the rest of that chat, even a plain
  "remember …". That is the injection guard. "New chat" clears it.
- A never-mention rule errs toward blocking a draft (e.g. "my current job" can match a sentence that has both words in another sense).
- People with no published email address stop at "Good match, no email yet". The owner can supply an address on that person
  ("Know it yourself? Use this address"); the next run writes the email.
- Ask Atlas outside a project runs only on the ChatGPT plan, never on a paid OpenAI key. That is deliberate (invariant 4).

## How to work safely here

- **Never run tests or scripts against the live database.** `.env` `DATABASE_URL` is the live Supabase database.
  - Unit tests: `TEST_DATABASE_URL=<local>/atlas_test pnpm test` (the test helper drops the schema of whatever it is pointed at).
  - Browser check: `E2E_DATABASE_URL=<local>/atlas_e2e pnpm e2e` (it refuses anything not local and named `atlas_e2e`).
  - Real-AI checks on fictional data: `scripts/eval-assistant.mts`, `scripts/eval-writing.mts` against a local `atlas_ui` database
    (they refuse any other). They use the owner's ChatGPT plan through Codex on the Mac: keep runs few.
  - On the owner's Mac the local Postgres URL is in `.env` as `ATLAS_LOCAL_DATABASE_URL_BEFORE_CLOUD` (replace the database name).
    The default `postgres://postgres@localhost` role does not exist there.
- **Do not run `pnpm build` in this folder on the owner's Mac.** The running production web app serves `apps/web/.next`; a build
  swaps it underneath. Use `./atlas restart` when you mean to update what runs, and CI for build checks.
- A worker started by hand for testing keeps running after its shell is killed. Stop it by process id, and never stop the
  production one (its id is in `.atlas/run/worker.pid`). Stale test workers answering with old code caused confusing results once.
- Only one `next dev` per `apps/web` at a time (the preview config in `.claude/launch.json` and `pnpm e2e` both start one).
- Secrets are never in git or chat. This session never saw the database password, the Supabase secret key or
  `ATLAS_ENCRYPTION_KEY`. A session on another account needs its own access: the GitHub repo `adamissac/atlas`, and for anything
  beyond code, the owner's Mac (where `.env` lives) or connectors the owner turns on.

## Infrastructure (ids only)

- GitHub `adamissac/atlas` (private). Vercel team `adams-projects-6cf40771`, project `atlas`; site
  https://atlas-git-remediation-adams-projects-6cf40771.vercel.app (Vercel sign-in, then the Atlas password).
- Supabase project `ppzzydsceaimsivnzwyq`. A `pg_cron` job `atlas-tick` calls `/api/worker/tick` on the site every minute so mail
  sync and approved sends run while the Mac is off. Its two secrets live only in Vercel env and in `cron.job`.
- Root `AGENTS.md` is an untracked file that this session did not create and left alone.
