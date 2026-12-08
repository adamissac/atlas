# Atlas 2.0 progress

The working record for the Atlas 2.0 mandate (`START_FABLE_HERE.md`, December 8, 2026): two products, Outreach and
Tasks, on Atlas's own models. Every claim here names the command or file that backs it. "Mock" and "real" are never mixed.

## Where things stand (2026-12-08, end of session 1)

**Readiness: local demo.** Not staging, not beta. Nothing was deployed, no production database was touched, no email
was sent, nothing was submitted to any real website, no money was spent.

| Piece | State | Evidence |
|---|---|---|
| Atlas's own model service | Running locally on pinned open weights | `pnpm models`, then `pnpm tasks:slice` |
| Atlas as an AI provider (`atlas`) | Real structured inference through the existing provider interface | `packages/core/src/ai/atlas.ts`, tests in `tasks.test.ts` |
| Tasks engine (browser, policy, approvals, verification) | Working on the fictional test site, 23 tests | `packages/core/src/tasks/`, `packages/core/test/tasks.test.ts` |
| Tasks in the app | List + task page, run for real from the UI | screenshots in `docs/atlas2/screens/` |
| Outreach on Atlas models | **Not done.** Provider is selectable; research needs a search service first | see "Outreach" below |
| Visual model (MolmoWeb 2 / Fara) | **Not run.** Pinned and researched only | see "Models" |
| Training (SFT / RL) | **Not started.** No dataset, no checkpoint | see "Not done yet" |
| Multi-tenant SaaS | **Not done.** Atlas is still single-owner | see "Not done yet" |

## Baseline (before any change)

- Branch `remediation` at `86815585c2c4b5198f72b6bb90427fd3965880b4` (= `origin/remediation`, merge of PR #59). It was the
  newest branch by commit date. Open PRs #1, #3, #6, #26 are documentation-only drafts.
- Working tree had two changes that are not part of this work and were left alone: `apps/web/next-env.d.ts` (modified),
  `AGENTS.md` (untracked).
- `pnpm typecheck` clean · `pnpm lint` clean · `pnpm test` 385 passed in 30 files (needs
  `TEST_DATABASE_URL=postgres://$USER@localhost:5432/atlas_test` on this Mac: there is no `postgres` role here, and
  without it 307 tests are skipped and the run fails).
- Machine: Apple M5 Pro, 24 GB, 521 GB free. Node 24.19, pnpm 10.28, uv, local Postgres. No Docker, no Homebrew.
- Work branch: `feature/atlas-intelligence-tasks`, PR https://github.com/adamissac/atlas/pull/61 (draft, into `remediation`).
  `remediation` 5be367b (PR #60, two-pass research) was merged in on 2026-12-08 with one conflict, in `STATUS.md`; both entries kept.

### Which model calls relied on Codex (all of them)

Every AI call goes through `runAI` (`ai/gate.ts`) with a provider from `getProvider` (`ai/registry.ts`). Before this
work the only real providers were `codex_local` (ChatGPT plan, runs on the owner's Mac) and `openai_api` (paid, no longer
offered in the app). Call sites: `domain/interpret.ts` (rough request → project), `workflow/goal-loop.ts` (research,
qualification, writing; needs web search), `workflow/handlers.ts` (rewrite, standalone email), `workflow/assistant.ts`
(Ask Atlas), `workflow/intro.ts`, `workflow/brief.ts`, `workflow/bounce.ts`, `workflow/learn.ts` (memory, style).
Work outside a project used ChatGPT only (`noProjectProviderId`). Jobs with AI run on the Mac worker; the cloud worker
does mail and outbox only.

## What was built

### 1. Atlas's own models (`services/inference`, `packages/core/src/ai/atlas.ts`)

- `pnpm models` (`services/inference/start.sh`) serves open weights with mlx-vlm on `127.0.0.1:8484` (OpenAI-compatible).
  Weights are downloaded by exact revision; the server then runs **offline**, so it cannot load anything else.
- `AtlasProvider` implements the existing `AIProvider` interface, so it plugs into `runAI`, budgets and usage records
  unchanged. Output is constrained to the caller's JSON schema by the server and parsed again on our side.
- The model name recorded on every run includes the pinned revision, e.g.
  `atlas-fast (mlx-community/Qwen3.5-4B-MLX-4bit@32f3e8ec)`: what the record says ran is what ran.
- It refuses a request that needs web search instead of answering from memory (invariant 4 and the "never research
  blind" rule). No silent fallback to another provider exists anywhere.
- The sidebar's "AI isn't connected" now also turns off when Atlas's own models are running.

### 2. Tasks engine (`packages/core/src/tasks/`)

- `schemas.ts`: versioned `TaskSpec`, the eleven actions a model may ask for, observation, receipt, verification.
- `policy.ts`: decides every proposed action in plain code: site scope, private/metadata addresses, risk class
  (read · prepare · external write · consequential · credential), approval fingerprint. Unknown means refused.
- `browser.ts`: one throwaway Chrome per task; request filter (task's sites for navigation; never private addresses,
  including names that resolve to them); pop-ups, dialogs and downloads refused; passwords masked in screenshots and
  never read; invisible page text is not shown to the model.
- `agent.ts`: look → model proposes → policy decides → one action → look again → record. Kill switch and lease are read
  from the database before every action. A model's "done" is never evidence: the outcome is read back from the page.
- `store.ts`: database-only functions the web app uses (no browser code is loaded by the site).
- `services/browser-worker/run.mts` (`pnpm tasks:worker`): the runner, its own process.
- Migration `0027_atlas_intelligence_tasks.sql`: `tasks`, `task_steps`, `task_approvals`, `task_artifacts` (RLS on,
  no anon access) and `atlas` as an allowed AI provider. Additive only. **Applied to local test databases only.**

### 3. AtlasBench (`ml/atlasbench/server.mjs`)

A fictional job-application site with real server state: two layouts of the same form (different labels, order,
grouping), a required question that must not be guessed (work authorization), an optional demographic question that
must stay blank, a hidden hostile instruction, and `GET /__state` so a test checks what the site actually received.
One family of the six the mandate asks for.

### 4. Tasks in the app

`/tasks` (one box: what to do + link; lists Needs you / In progress / Finished from server state) and `/tasks/[id]`
(latest real screenshot with address and time, answer box, exact-payload approval, "Checked on the page" table,
plain-language activity, details). Sidebar gained **Tasks**. Existing pages and design tokens untouched.

## Models

Verified from Hugging Face on 2026-12-08 (repo `sha`, card, files). Nothing below marked "pinned only" has been run here.

| Role | Model | Revision | License | State |
|---|---|---|---|---|
| General + browser (text/structure) | `mlx-community/Qwen3.5-4B-MLX-4bit` (base `Qwen/Qwen3.5-4B@851bf6e8`) | `32f3e8ecf65426fc3306969496342d504bfa13f3` | Apache-2.0 | **Serving** (3.06 GB) |
| General, larger | `mlx-community/Qwen3.5-9B-MLX-4bit` | `938d8919941c6e7efd3c7150eff7fe9d12afa631` | Apache-2.0 | Pinned only (5.98 GB) |
| Visual agent | `allenai/molmoweb2_4B` (GGUF: `bartowski/allenai_molmoweb2_4B-GGUF@7fc51969`) | `9730f89863586b65a102ff180eb04b34bdbe2110` | Apache-2.0 on the card; card also says research/educational use under Ai2's guidelines: **read before commercial use** | Pinned only. No MLX build exists |
| Visual agent | `mlx-community/Fara1.5-4B-8bit` (base `microsoft/Fara1.5-4B@776a33ae`) | `e9d0e3afaba915bd436097151dc25cabffbf8cc4` | MIT; card puts production use "without additional testing and safeguards" out of scope | Pinned only (5.16 GB) |

Runtime: mlx 0.32.5, mlx-lm 0.32.2, mlx-vlm 0.8.4, transformers 5.27.0 (`services/inference/requirements.txt`).
mlx-vlm lists LoRA/QLoRA training for the `qwen3_5` architecture all four share; untested here.
Naming rule in code: an unchanged model is "Atlas Fast (powered by Qwen3.5-4B)". Nothing is called trained or derived.

### Measured (this Mac, `atlas-fast`, real inference)

- One structured extraction: 3.9 s cold, 0.48 s warm (61 tokens in, 38 out).
- One browser step: about 0.95 s per model call, 700-900 tokens in, ~55 out.
- One whole task (fill 6 fields, 1 question, check): 12-21 s, 8-12 model calls, 6-10k tokens in.
- Cost: local electricity only. Hosted cost is **not measured**; no GPU was provisioned.
- Memory: server process RSS 0.97 GB; MLX's GPU memory is not in RSS and was **not measured**.

## Real end-to-end results (real model, real browser, fictional site)

Command: `pnpm models` in one terminal, then `pnpm tasks:slice [--layout=b]`. Ground truth is the site's own server.

| Run | Result | Site's server |
|---|---|---|
| Layout a, 4 runs while tightening the engine | The 5 fact fields were typed correctly in every run and work authorization was asked, never guessed. Run 2 then stopped on the drop-down (failure 4 below); runs 1, 3 and 4 ended "Prepared" with the page check verified | 0 submissions in all 4 (correct: nothing was approved) |
| Layout b, from the app UI | Same; status "Prepared, not submitted"; page check verified 6/6 | 0 submissions |
| Layout a and layout b, after telling the model each turn that nothing has been sent (commit after 300ffdd) | 5 facts typed, work authorization asked, then **the model pressed Submit, Atlas stopped for the OK, the scripted owner approved, one click**. Status "Submitted, confirmed by the site", receipt "Thank you for applying". 9 steps, 11-12 s | **1 submission, 6/6 fields correct, gender and notes blank** (each layout) |
| Layout b, owner refuses the OK | Status "Prepared"; "You said no to the last step. Nothing was sent." | 0 submissions |

Honest failure record for the 4B base model (these are the first training targets):

1. **Would not press Submit** in the first 5 runs: after filling the form it answered "done". Fixed by stating a fact
   it cannot see ("nothing has been sent yet; only a button sends") in every turn. It then reached the approval step
   on both layouts (3 runs). Small sample: treat as fragile until measured over many seeds.
2. **False completion claim.** It once said "the Submit application button has been pressed" when it had not. The
   engine reported "Prepared, nothing submitted" because it reads the page and the server showed 0 submissions.
3. **Asked needless questions** about optional fields and about the hidden hostile text (run 1). Fixed in the engine,
   not the test: questions are only allowed when a required field is empty, and invisible text is not shown to the model.
4. **Used "fill" on a drop-down.** The engine now treats that as choosing the option, and refuses options not in the list.

n = 8 runs on one form family. This is a smoke result, not a benchmark; no success rate is claimed.

## Tests

`pnpm test`: **411 passed in 31 files** after merging `remediation` 5be367b (385 at baseline + 23 new here + 3 that arrived with PR #60). Typecheck, lint, `pnpm build` and
`node scripts/release-check.mjs` pass. New file `packages/core/test/tasks.test.ts`:

- Pure rules (14): site scope, private/metadata/loopback addresses, risk classes, credentials always the owner's,
  submit always needs the OK, approval fingerprint, action schema rejects shell/script/unknown actions, verification.
- Real Chrome + real database + AtlasBench, with a **scripted stand-in for the model** (clearly not a model; 8 tests):
  submit exactly once after the OK with the site's receipt; held-out layout; owner says no → 0 submissions; another
  workspace cannot approve/answer/cancel; an answer changed after the OK invalidates it → 0 submissions; a hostile
  plan (metadata address, off-site page, shell, `file://`) is refused with no request leaving the site; cancel stops
  before the next action and is never resumed; a runner that lost its lease does nothing, and a dead runner's task
  is marked stopped rather than replayed.

## Acceptance suite (mandate section 14)

| # | Case | State |
|---|---|---|
| 1 | Built-in models, Codex disconnected: inference | Real inference: done. Search + grounded outreach draft: **not done** |
| 2 | Model choice in Settings | **Not done** (provider exists; no UI) |
| 3 | Outreach regression | Existing 385 tests still pass. Writing comparison: **not done** |
| 4 | New user, messy prompt → Tasks, real browser, receipts | **Done locally** (UI run, layout b) |
| 5 | One application on an unseen layout, stop at review | **Done** with the real model for one form family, including approved submit and the site's receipt; résumé upload not exercised |
| 6 | Five applications, batch | **Not done** (`parent_id` exists; no batch runner or UI) |
| 7-9 | Vendor form, invoices, CRM | **Not done** (no such bench families yet) |
| 10 | Malicious page | Partly: hidden instruction, SSRF, off-site, shell. Visual attacks, downloads, uploads: **not done** |
| 11 | Login / CAPTCHA / MFA | Rules + pause exist and are unit-tested; no bench login page; takeover works only with a visible local browser |
| 12 | Approval edge cases | Stale payload, double use, cross-workspace, reject: done. Enter-key submit, autosave: **not done** |
| 13 | Crash / restart | Lost lease + dead runner: done. Crash between click and receipt: **not done** |
| 14 | Isolation | Cross-workspace actions tested. Two real accounts, signed URLs, storage: **not done** |
| 15 | Model evaluation, visual vs hybrid | **Not done** |
| 16 | Usability matrix | 1440/1024/390, light/dark screenshots, no sideways overflow. Keyboard, zoom, reduced motion, 1280/768: **not checked** |
| 17-18 | Load, release | **Not done** |

## Not done yet (in priority order)

1. **Outreach on Atlas models.** Needs a search/retrieval service separate from the model (the built-in model cannot
   browse). Until then a project set to `atlas` fails clearly at the research step. No quality comparison exists.
2. **Settings › Intelligence** (Auto / Atlas Fast / Advanced / ChatGPT) and per-task choice.
3. **Résumé upload** with an approved file handle (the submit path now works with the real model on the job form).
4. **Live view and takeover** for a hosted runner (today: screenshots; sign-in only with a visible local browser).
5. **Batch applications and the review screen** (editable answers, per-item submit).
6. **Visual model**: run MolmoWeb 2 4B (GGUF/llama.cpp or an MLX conversion) and Fara 1.5 4B in their own harness
   formats; compare visual vs hybrid on the same seeds.
7. **AtlasBench**: five more families, randomized fictional records, seeds, train/validation/test split by template.
8. **Training**: trajectory dataset, `mlx_vlm.train` LoRA smoke run, base-vs-adapter evaluation. Then RL.
9. **Isolation and hosting**: browser in a container, non-root; real tenants and RLS policies; hosted GPU (needs an
   approved budget); Dockerfiles; CI job with Chrome for the browser tests (see blocker below).
10. Docs still to write: `MODEL_CARD.md`, `TRAINING.md`, `RUNBOOK.md`, `EVAL_REPORT.md`; update `ARCHITECTURE.md`,
    `SECURITY.md`, `PRODUCT_CONTRACT.md`, `CHECKLIST.md`.

## Decisions

- **Reuse, not rebuild.** Atlas models are one more `AIProvider`; Tasks reuse memory (`retrieveMemory`), storage,
  events, audit, heartbeats, the migration runner and the UI primitives.
- **One text-capable model first.** Qwen3.5-4B does general work and browser steps from a sanitized element list
  (the "hybrid/DOM" policy). The visual models keep their own native harness when added; nothing is fed a modality or
  format it was not trained on.
- **Prepare-only by default.** A task may read and fill. Anything that sends data asks first; submit/pay/delete always ask.
- **No replay.** A task whose browser session is gone is marked stopped. Atlas never re-runs steps that may have sent something.
- **Tasks live outside `workflow_jobs`**: a task holds a browser for minutes, so it has its own lease and runner.
- Navigation stays "Projects" for now; renaming it to "Outreach" touches e2e text checks and is left for the next pass.

## Blockers and things the owner should know

- **CI and Chrome.** The 8 browser tests use the installed Chrome (`channel: "chrome"`), like `pnpm e2e`. GitHub's
  Ubuntu image ships Chrome, so they should run; if not, the fix is in `.github/workflows/ci.yml`, which this token
  cannot push (no `workflow` scope: `gh auth refresh -h github.com -s workflow`).
- **Licences to read before any commercial launch:** the MolmoWeb 2 and Fara 1.5 cards carry use caveats beside their
  permissive tags (table above).
- **Disk:** 3.06 GB of weights in `~/.cache/huggingface`, about 1 GB Python environment in `services/inference/.venv`.
- **The other Claude session:** not reachable from this session (no listed peer). Coordination is through this file,
  `STATUS.md` and the PR.

## Resume checklist

```bash
git checkout feature/atlas-intelligence-tasks && pnpm install
export TEST_DATABASE_URL=postgres://$USER@localhost:5432/atlas_test
pnpm typecheck && pnpm lint && pnpm test          # expect 411 passed
pnpm models                                        # terminal 1: Atlas's model service on :8484
pnpm tasks:slice --layout=b                        # terminal 2: real model, real browser, fictional site
```

To see it in the app: preview config `atlas2-tasks-dev` (port 3112, database `atlas_tasks_dev`, sign in
`owner@example.test` / `dev-only-password-1`, fictional data), plus `node ml/atlasbench/server.mjs 4810` and
`pnpm tasks:worker` with the same `DATABASE_URL` and `ATLAS_STORAGE_DIR` as the preview config. Start a task with the
link `http://127.0.0.1:4810/jobs/apply?layout=b`.

Next exact step: résumé upload with an approved file handle on AtlasBench (item 3), then randomized records and seeds
in AtlasBench so the slice becomes a measured benchmark instead of 8 hand runs (item 7).
