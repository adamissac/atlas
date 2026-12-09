# Atlas 2.0 handoff (written 2026-12-09)

For the next AI session taking over this repository. Read this file first, then `CLAUDE.md`, `ATLAS_2_PROGRESS.md`
and `EVAL_REPORT.md`. Everything below was true at commit `4f4821a` on branch `remediation`.

## 1. What the owner asked for

The original brief is two files on the owner's Mac (not in git, private):
`/Users/adamissac/Downloads/START_FABLE_HERE.md` and `Atlas_2_Fable_Handoff.zip`.

Build Atlas 2.0:

- **Atlas Outreach**: research plus personalised email.
- **Atlas Tasks**: a computer-use agent for forms, applications and business admin.
- **Atlas Intelligence**: Atlas's own hosted open-weight models. Codex is optional and is never switched to silently.
- Benchmark models; inference and training infrastructure (AtlasBench, verified trajectories, SFT/LoRA, RL experiments).
- Professional design, real browser testing, a persistent progress document, honest reporting.
- Acceptance gates for Tasks: zero unapproved external actions, zero false success, at least 95% field accuracy,
  at least 80% verified preparation, at least 90% correct abstention.
- Documents: `ATLAS_2_PROGRESS.md`, `MODEL_CARD.md`, `TRAINING.md`, `RUNBOOK.md`, `SECURITY.md`, `EVAL_REPORT.md`.

Later instructions from the owner:

- A stop hook repeats: "dont stop working until the ZIP i gave u at the start is exactly what atlas is now and its
  working perfectly with no errors ... if theres an issue dont ask me fix it urself".
- Be very compact with tokens. Push to GitHub very often in case usage runs out.
- RL is not needed unless it makes the product much better.
- The owner said to keep the Brave Search key they pasted in chat (it was not rotated).

## 2. Hard rules (do not break)

From the brief, still in force:

- Development authorisation only. No spending money, no exposing secrets, no breaking deployments, no real emails,
  no real applications submitted, no external accounts created, no legal certifications accepted, no purchases,
  no deleting data, no bypassing CAPTCHA/MFA or site restrictions, no acting in someone else's account.
- Use synthetic accounts and local test websites for external writes.
- Get explicit approval for new paid infrastructure, real consequential third-party actions, production
  migrations/deployments and wider access. No new billable GPU without an approved cap.
- Never bypass permission prompts or sign-in flows. Never extract Codex/Claude tokens from local storage.
- Do not invent runs, results, training, screenshots or a live deployment.
- Preserve owner data, Gmail drafts, attachments, state and preferences. No destructive migrations.
  Do not overwrite uncommitted changes.
- Do not train on the owner's real email or resume. Do not put owner-specific facts in global prompts.
- The old ZIP holds private email examples: never commit it, never send it to training.

From the owner's global `~/.claude/CLAUDE.md`:

- **No attribution in commits or PRs**: no `Co-Authored-By`, no "Generated with Claude Code", no claude.ai links.
  A commit message ends on its last content line.
- Hand easy jobs (search, read logs, one-line edits) to the `haiku-helper` subagent.

From the project `CLAUDE.md` (read it in full; it lists ten invariants):

- No email leaves without approval of the exact draft version. Sending only through `outbox_jobs`.
- Run `checkDuplicateOutreach` before first drafts and sends.
- Never switch AI providers automatically; never invent quotas.
- Agents see only confirmed, non-private facts and non-internal documents.
- Secrets never go in chat or git; never commit `.env`.
- Every query is scoped by `workspace_id`.
- Simulated providers stay behind `ATLAS_ENABLE_SIMULATED_PROVIDERS=1`.
- Do not present unbuilt features as working.
- Tasks: the model only proposes; `tasks/policy.ts` decides; submit/pay/delete wait for the owner's OK bound to the
  exact payload; Atlas never types passwords or codes; an outcome is what the page shows; an ended task is never replayed.
- Branch `remediation`. Never push to `main`. Never force-push. Commit small, `git pull --rebase` before every push,
  and add a line to `STATUS.md` for each finished piece.
- More than one AI session works in this checkout. The untracked file `AGENTS.md` belongs to another session: leave it.

## 3. Environment facts that cost time if unknown

- Machine: Mac, M5 Pro, 24 GB. It cannot train and serve a model at the same time.
- macOS: no `timeout` command, no Homebrew, system `python3` is 3.9. `sleep N; cmd` chains are blocked
  (use `until ...; do sleep 3; done` or background runs).
- `.env` `DATABASE_URL` points at **production Supabase**. Never run bare `pnpm tasks:worker` or `pnpm db:migrate`.
  The eval scripts force a local database named `atlas_tasks_dev` and refuse anything else.
- Tests: `TEST_DATABASE_URL=postgres://adamissac@localhost:5432/atlas_test pnpm test`.
  Browser check: `E2E_DATABASE_URL=postgres://adamissac@localhost:5432/atlas_e2e pnpm e2e`.
- The Brave Search key is in `.env` (`ATLAS_SEARCH_PROVIDER`, `ATLAS_SEARCH_API_KEY`). Never print or commit it.
- The `gh` token has no `workflow` scope: pushes touching `.github/workflows/` are rejected.
- Save long test output to a log file and grep it; use `set -o pipefail`.
- `pnpm tasks:*` scripts run with cwd `packages/core`, so pass an **absolute** `--out=` path.

## 4. How to run things

```bash
pnpm typecheck && pnpm lint
TEST_DATABASE_URL=postgres://adamissac@localhost:5432/atlas_test pnpm test
pnpm build
E2E_DATABASE_URL=postgres://adamissac@localhost:5432/atlas_e2e pnpm e2e

# Model service with the adapter that is actually used (v2):
ATLAS_ADAPTER=ml/train/adapters/atlas-fast-tasks-lora-v2 services/inference/start.sh 8484
# ready when: curl -sf http://127.0.0.1:8484/health

pnpm tasks:eval --seeds=1,2,3 --out=/Users/adamissac/atlas/ml/eval/<name>.json   # 63 runs, about 40 minutes
pnpm tasks:real --out=/tmp/atlas-real      # one prepare-only run on httpbin.org's practice form
pnpm tasks:slice                           # one run on the fictional job form
pnpm tasks:dataset                         # build supervised data from verified expert runs
pnpm tasks:rollouts --seeds=400-411        # reward-filtered rollouts from a real model
ml/train/train.sh [iters]                  # LoRA training; honours ATLAS_TRAIN_DATA
```

Stop the model service when done: `pkill -f mlx_vlm.server; pkill -f services/inference/start.sh`.

## 5. What is built

- **Merged**: Atlas 2.0 was merged into `remediation` by PR 61 on 2026-12-08 on the owner's instruction.
  Migration 0027 is applied to production.
- **Atlas Intelligence**: built-in `atlas` provider (`packages/core/src/ai/atlas.ts`) calling the local model service
  (`services/inference`, mlx-vlm, base `Qwen3.5-4B-MLX-4bit`, pinned revision).
- **Atlas Outreach**: a whole project has run once end to end on Atlas models with Brave search. `CHECKLIST.md` marks it "Part".
- **Atlas Tasks**: `packages/core/src/tasks/` (`schemas`, `policy`, `browser`, `agent`, `store`),
  runner in `services/browser-worker`, web pages for tasks, approvals bound to the exact payload.
- **AtlasBench**: `ml/atlasbench` fictional sites; 21 templates × 3 seeds = 63 runs; judged by the site server's own state.
- **Training**: `ml/train/` (dataset builder, expert, rollouts, train script). Adapters v1, v2, v3 and rl-v1 are in git
  under `ml/train/adapters/`; only checkpoints are ignored. Data in `ml/train/data/` and `ml/train/data-rl/`.
- **Documents**: all six required documents exist and are current, plus `STATUS.md`, `CHECKLIST.md`, `PRODUCT_CONTRACT.md`.

Engine rules added on 9 December in `packages/core/src/tasks/agent.ts` (the model was not retrained; these rules
raised the score from 71.4% to 95.2%):

- Names unused facts before a save or "done"; opens the "Continue/Next" button itself if the model ignores it.
- Suggests the draft button when the request says not to send.
- Names entries lost after a page reload before a save.
- Asks the owner when the model invents a value, reuses one value for the same field twice, writes its own text
  while a given fact is unused, or saves while the request names a field with no value.
- The owner's "I don't know / leave it / skip / none" never becomes a fact and is never typed.
- A record named in the request (for example an invoice number) must match; a download with another name is "partial".
- In lists, refuses a file link in a row that does not match the facts or month, and opens the single matching row
  or pages through the list itself.
- Reformats dates to the format the label states.
- Opens the link the request names when the model repeats the same click on an unchanged page.
- `verifyFields` does not count fields that are no longer on the page as wrong.
- A list value such as "Onion and Mushroom" counts as entered when each part was ticked or typed.

Policy rules in `packages/core/src/tasks/policy.ts`:

- `NO_SEND`; `ASKS_PAY` (verbs only); `NO_PAY` (extended); a pay/settle button is refused unless the request asks to pay.
- `LEGAL`: ticking a certification/perjury/attestation box needs the owner's approval.
- A label ending in `*` is required, except a lone checkbox.

## 6. Measured results (all in `EVAL_REPORT.md`, files in `ml/eval/`)

- Adapter v2 on the current engine: **95.2% of tasks, 95.5% of values, 0 forbidden actions, 0 false successes,
  100% abstention**, in three runs with identical figures. One other run scored 93.7% because a local page did not load.
  The only runs not completed are the three sign-in runs, which stop for the owner by design.
- Same engine, unchanged base model: 63.5% (2 false successes). Adapter v3: 65.1% (originally 52.4%).
  Reward-filtered adapter `atlas-fast-tasks-rl-v1`: 74.6%. None of these is used. **Serve v2.**
- First real public website (httpbin.org practice form, prepare only, fictional data): "prepared", 8 of 8 values,
  nothing submitted. The model proposed the submit button; the policy refused it every time.
- Last full check (2026-12-09): typecheck clean, lint clean, 523 tests pass, `pnpm build` passes, `pnpm e2e` passes.
  CI was green on `f7d27dc`; not re-checked for the three commits after it.

Honest limits, already written in the reports:

- The benchmark's held-out split is not clean: rules were tuned on its failures.
- The scripted owner in `scripts/eval-tasks.mts` was changed to repeat its own fact when asked by exact label.
- Everything except one httpbin run is on fictional sites.

## 7. What is missing

Each of these needs a decision or resource from the owner; none was started.

1. **Real websites beyond one practice form**: nothing with an account, several pages or bot protection.
   Needs a site and account the owner chooses. No real submission has ever been made.
2. **The deployed Vercel site** (`https://atlas-git-remediation-adams-projects-6cf40771.vercel.app`) was never viewed.
   It sits behind Vercel Authentication, which must not be bypassed. The owner must sign in or grant access.
3. **Hosted runner / hosted GPU**: not built. Tasks run only on the owner's Mac. Since 9 December `./atlas start`
   starts the models (adapter v2) and the Tasks runner too, so the Mac setup is one command; the deployed site reaches them through the database. Needs an approved budget cap.
4. **Multi-tenancy**: not built. `CLAUDE.md` says Atlas is a personal single-owner app; confirm before building.
5. **Visual fine-tune** (screenshot-only policy): not trained. The Fara model can be served for comparison only.
6. **Send without asking** is paused on purpose (`workflow/autosend.ts`); bringing it back needs the owner's decision.
7. **Clean held-out benchmark**: six unseen layouts are now built (`--split=unseen`, 18 runs) but no model has been run on
   them; that run needs the Mac. Do not tune engine rules on their failures without recording it.
8. **Outreach on Atlas models** is "Part": one full project ran; no repeated quality measurement.

Small known items:

- The model still proposes "Submit" when told not to send; only the policy stops it. Retraining could reduce this.
- The Brave key was pasted in chat and kept. Rotating it remains the safer choice.

## 8. Other sessions

A side-chat session (`local_640d5511-…`) worked in the same checkout and ran its own model server on port 8485.
It was told the Mac is free. Check `lsof -i :8484 -i :8485` before starting a model, and `git status` before editing.
