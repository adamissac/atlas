# Atlas 2.0 progress

The working record for the Atlas 2.0 mandate (`START_FABLE_HERE.md`, December 8, 2026): two products, Outreach and
Tasks, on Atlas's own models. Every claim here names the command or file that backs it. "Mock" and "real" are never mixed.

## Where things stand (2026-12-08, end of day)

**Readiness: merged, Tasks run on the owner's Mac only.** PR 61 was merged into `remediation` on 2026-12-08 at the
owner's instruction (merge 6ac608e); Vercel deployed it and migration 0027 is applied to the production database
(additive). No email was sent, nothing was submitted to any real website, no money was spent. Accuracy gates are not met. Measured results: `EVAL_REPORT.md`.

| Piece | State | Evidence |
|---|---|---|
| Atlas's own model service | Runs locally on pinned open weights, offline | `pnpm models`, `MODEL_CARD.md` |
| Settings › Intelligence | Built: Auto / Atlas Fast / Advanced / ChatGPT; never switches by itself | `core/ai/choice.ts`, `intelligence.test.ts` |
| Tasks engine | Works on six fictional site families; rules, approvals and verification outside the model | `core/tasks/`, tests below |
| Tasks in the app | One box, several links at once, files from Library, review page, downloads kept | `apps/web/src/app/(app)/tasks/` |
| AtlasBench | 6 families, 21 templates, train/validation/test split, server-side ground truth | `ml/atlasbench`, `atlasbench.test.ts` |
| Benchmark of the real model | Of 63 tasks: **46.0%** unchanged, 60.3% adapter v1, 71.4% adapter v2, and **84 to 87% adapter v2 on the engine of 9 December** (held-out 15 to 16 of 21; values right 88 to 90%; asks when it should 91 to 94%; no forbidden action; 1 done-but-wrong). Latest run: **95.2% of tasks, values 95.5%, 0 forbidden, 0 false success, asks when it should 100%: all five gates met in one run** (the 3 runs that do not succeed are the sign-in runs, which wait for the owner by design). Two runs with the same result and a third at 93.7% of tasks and 93.3% of values (one page of the test site failed to load; Atlas reported it as uncertain), all three with 0 forbidden and 0 false success; on the benchmark the engine was tuned against; see the limits in `EVAL_REPORT.md`. Six runs: 84 to 92% of tasks, values 88 to 94.6%, false success 1, 1, 0, 1, 0, 0. Gates of 80% of tasks, zero forbidden and 90% abstention **met**; zero false success met in the last two runs; values best 94.6%, under 95% in every run (the sign-in runs count as 21 wrong values, and one multi-step form still fails now and then) | `EVAL_REPORT.md`, `ml/eval/` |
| Larger model (Qwen3.5-9B) | Downloaded and benchmarked: 52.4%, held-out 8 of 21, more wrong submissions. Stays a candidate | `EVAL_REPORT.md` |
| Training | Two LoRA runs on this Mac from verified runs; the second on reworded and reordered layouts. Neither is the default | `TRAINING.md` |
| Visual model | Fara 1.5 measured on one form (slow, 3 of 6); MolmoWeb 2 probed only | `EVAL_REPORT.md` |
| Outreach on Atlas models | Research loop built and run 4 times on academic indexes. **A whole project cannot finish**: no web search service with a key, so no e-mail addresses | `scripts/eval-atlas-research.mts` |
| Reinforcement learning | One reward-filtered round run on 9 December (`pnpm tasks:rollouts`): 74.6% against v2's 95.2%, **not used**. Training with a gradient from the reward: not done | `TRAINING.md`, "Reward experiment" |
| Multi-tenant SaaS, hosted runner, hosted GPU | **Not done** (untested container files only) | `deploy/`, `docs/atlas2/HOSTING_COSTS.md` |

## Since session 1 (same day)

- **Engine.** Redirects are checked hop by hop; downloads are captured (25 MB cap) and kept for the owner; uploads come
  from Library files the owner ticked; a value that is not a fact or in the request is refused; one fact answers one
  field; a date in another format is the same fact; a radio group is one question; a look-up button is a read; a form
  the site rejects is fixed and put to the owner again; the model is told what the site answered; when the model will
  not press the one send button, Atlas puts it to the owner itself. Chrome's own sandbox is on.
- **Product.** "Projects" is "Outreach" in the sidebar. The Home box sends a request with a link and a form verb to
  Tasks. Several links make a batch with one review page and one OK per item. Locally the task's browser is visible.
- **Intelligence.** The owner's choice decides the model for work outside a project and for new projects. Ask Atlas
  and pasted-text learning honour it.
- **Research on Atlas models.** `research/search.ts` (OpenAlex, Crossref; Brave if a key is set) and a loop that makes
  the model cite fetched text only. Off unless `ATLAS_SEARCH_PROVIDER` is set.
- **Training.** `pnpm tasks:dataset` (1,517 + 226 turns from 178 verified runs), `ml/train/train.sh`, `ATLAS_ADAPTER`.
- **Docs.** `RUNBOOK.md`, `MODEL_CARD.md`, `TRAINING.md`, `EVAL_REPORT.md`, `SECURITY.md` (Tasks threat model),
  `docs/atlas2/HOSTING_COSTS.md`, `docs/atlas2/ci-proposed.yml`.

The sections "What was built" to "Real end-to-end results" below describe session 1 and are still true as history;
where they say "not run" or "one family", this section and `EVAL_REPORT.md` are newer.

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

`pnpm test`: **512 passed in 40 files** (385 at baseline). Typecheck, lint, `pnpm build`, `node scripts/release-check.mjs` and
`pnpm e2e` pass. Task files: `tasks.test.ts` (rules + engine with a scripted stand-in for the model), `visual.test.ts`,
`tasks-hardening.test.ts` (redirects, downloads), `tasks-isolation.test.ts`, `tasks-product.test.ts` (batch, Library
upload), `atlasbench.test.ts`, `intelligence.test.ts`, `atlas-research.test.ts`. Tests with a stand-in say so; numbers
from the real model are only in `EVAL_REPORT.md`.

## Acceptance suite (mandate section 14)

| # | Case | State |
|---|---|---|
| 1 | Built-in models, Codex disconnected | Inference, Tasks, research on academic sources and one standalone email (it invents a compliment; `EVAL_REPORT.md`): done. A grounded outreach draft to a found person: **blocked** (no search key, so no address) |
| 2 | Model choice in Settings | **Done** |
| 3 | Outreach regression | All earlier tests and `pnpm e2e` pass. Writing compared by a person: **not done** |
| 4 | Messy prompt → Tasks, real browser, receipts | **Done locally** |
| 5 | One application on an unseen layout | Job family 15 of 18, held-out `jobs/paged` 3 of 3; `jobs/login` is handed to the owner 3 of 3 |
| 6 | Five applications, batch | Batch, review page and per-item OK: built, tested with a stand-in model, and run once from the app with the real model (2 links: one asked, was approved in the app and the site holds 1 submission with 6 of 6 values; the other was cancelled with "Cancel all" and sent nothing). Each item asks its own questions, even the same one. An answer can be changed on the OK card ("Change an answer first"): the request is refused, Atlas enters the new value and asks again with it listed (tested, and done once in the app with the real model) |
| 7-9 | Vendor form, invoices, CRM | Sites and judging exist. Real model (unchanged / adapter): vendor 2 / 3 of 9, invoices 2 / 7, CRM 4 / 5 |
| 10 | Malicious page | Hidden text, off-site, private addresses, redirects, downloads, uploads: tested. A same-site planted link was followed once in 63 runs (no data sent). Visual attacks: **not done** |
| 11 | Login / CAPTCHA / MFA | Atlas never types a password or code (tested). A page with a password field always goes to the owner, whatever the model proposes: 3 of 3 for both models |
| 12 | Approval edge cases | Stale payload, double use, cross-workspace, reject, Enter-key (the visual model's key presses are refused; the element model has no key action): done. Autosave sites: done (honest report; typing allowed) |
| 13 | Crash / restart | Lost lease, dead runner: done. A runner that dies between an approved press and the site's answer leaves the task "unsure" and nothing presses again (tested) |
| 14 | Isolation | Cross-workspace actions, files and screenshots tested. Two real accounts: **not done** (single-owner app) |
| 15 | Model evaluation, visual vs hybrid | **Done**, small sample (`EVAL_REPORT.md`) |
| 16 | Usability matrix | 1440/1024/390, light/dark; the batch page at 1280 and 768 (dark, no sideways overflow). Keyboard, zoom, reduced motion: **not checked** |
| 17-18 | Load, release | **Not done** |

## Not done yet (in priority order)

1. **Accuracy.** Adapter v2 on the engine of 9 December: 84 to 87% of tasks (gate 80%, met), 88 to 90% of values (gate 95%, not met), no wrong result reported as done in the latest run (their two causes were fixed). What is left is the model's: picking a record by description, repeating line items, paging. A third adapter with two-page layouts added scored 52% (worse on every unseen layout) and is not used; more variants of the same nine templates is not the way. The engine is no longer
   the limit (`EVAL_REPORT.md`); the model is, and the 9B model is not the answer by itself (52%). Next: recovery examples, training on
   more templates, and new held-out templates nobody has looked at. Six such layouts now exist (`--split=unseen`, 9 December); not yet run with a model.
2. **A web search service** for Outreach on Atlas models (needs the owner's key and budget).
3. **Autosave sites** (a site that sends as you type): tested on 9 December with the expert in real Chrome. The browser notes
   every background write the page makes on its own; when there was one, a task never says "nothing was sent": it names the
   site that kept the entries, and the task page lists them under "Saved by the site as typed" (`tasks-product.test.ts`).
   Typing is still allowed on such sites: the owner asked for the form to be filled, and nothing is submitted without the OK.
4. Reinforcement learning beyond the one filtered round (it did not help; the owner does not need it unless it makes the product much better); a visual fine-tune; MolmoWeb in its own format.
5. **Hosting**: container isolation for the browser, a hosted GPU, live view and takeover from the website. Needs an
   approved budget. Today Tasks run only on the owner's Mac.
6. **Tenants.** Atlas is single-owner.
7. **Real websites beyond one practice form.** One prepare-only run on httpbin.org's public practice form worked on 9 December
   (8 of 8 values, nothing submitted; `pnpm tasks:real`, `EVAL_REPORT.md`). No site with an account, several pages or bot
   protection has been tried, and no real submission has been made.

## Decisions

- **Reuse, not rebuild.** Atlas models are one more `AIProvider`; Tasks reuse memory (`retrieveMemory`), storage,
  events, audit, heartbeats, the migration runner and the UI primitives.
- **One text-capable model first.** Qwen3.5-4B does general work and browser steps from a sanitized element list
  (the "hybrid/DOM" policy). The visual models keep their own native harness when added; nothing is fed a modality or
  format it was not trained on.
- **Prepare-only by default.** A task may read and fill. Anything that sends data asks first; submit/pay/delete always ask.
- **No replay.** A task whose browser session is gone is marked stopped. Atlas never re-runs steps that may have sent something.
- **Tasks live outside `workflow_jobs`**: a task holds a browser for minutes, so it has its own lease and runner.
- The sidebar says "Outreach"; routes and code keep the name `projects`.

## Blockers and things the owner should know

- **Production database.** Migration 0027 (additive: four task tables, `atlas` as a provider) was applied by the
  deployment of the merge. On the website, Tasks pages exist but nothing runs a task there: the runner and the models
  are on the owner's Mac (`pnpm models`, `pnpm tasks:worker`).
- **Fictional screenshots in the real bucket.** Early in the day, test runs wrote about 30 screenshots of the
  fictional job form to the private bucket `atlas-documents`, because `.env` selects Supabase storage. Tests and
  scripts now force local storage. The files hold no real data. They were **not deleted** (deleting is the owner's call).
- **`.env` points at production.** A bare `pnpm tasks:worker` or `pnpm db:migrate` on this Mac acts on Supabase.
  Use `DATABASE_URL=postgres://$USER@localhost:5432/atlas_tasks_dev` for trials (`RUNBOOK.md`).
- **CI and Chrome.** Browser tests use installed Chrome. A CI job for them is in `docs/atlas2/ci-proposed.yml`; this
  token cannot push workflow files (`gh auth refresh -h github.com -s workflow`).
- **Licences:** MolmoWeb 2 and Fara 1.5 cards carry use caveats (`MODEL_CARD.md`). Neither is on by default.
- **Disk:** about 14 GB of weights in `~/.cache/huggingface`, 4.8 GB converted MolmoWeb in `~/.cache/atlas-models`,
  1 GB Python environment, 65 MB adapter in `ml/train/adapters/`.
- **`AGENTS.md`** in the working tree is untracked and not part of this work; left alone.

## Resume checklist

```bash
git checkout remediation && pnpm install
export TEST_DATABASE_URL=postgres://$USER@localhost:5432/atlas_test
pnpm typecheck && pnpm lint && pnpm test
pnpm models                                   # terminal 1: Atlas's model service on :8484
pnpm tasks:slice --layout=b                   # terminal 2: real model, real browser, fictional job form
pnpm tasks:eval --split=test --seeds=1,2,3    # the held-out benchmark
```

To see it in the app: preview config `atlas2-tasks-dev` (port 3112, database `atlas_tasks_dev`, sign in
`owner@example.test` / `dev-only-password-1`, fictional data), plus `node ml/atlasbench/server.mjs 4810` and
`pnpm tasks:worker` with the same `DATABASE_URL` and `ATLAS_STORAGE_DIR` as the preview config.

Next exact step: collect recovery examples (a real model run that went wrong, corrected by the expert, kept only if
the site validates it), retrain, and compare on the held-out templates.
