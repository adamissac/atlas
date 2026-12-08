# Email-first pass: acceptance scorecard and final report

Dec 8, 2026. This is the scorecard from the handoff's `ACCEPTANCE_CHECKLIST.md`, filled in with evidence. Every check named
here was run on fictional data:
- in local databases (`atlas_test`, `atlas_e2e`, `atlas_perf`, the demo's own database)
- with the simulated mailbox, which cannot send

Item-by-item detail is in `EMAIL_UX_PROGRESS.md`.

States:
- **Done (mock)**: built and verified with the simulated AI and mailbox.
- **Part**: some of it is built; the rest is listed.
- **Blocked**: needs something only the owner can give.

Nothing in this pass was verified with real AI output or a real Gmail mailbox; those rows say so.

## Before implementation

| Step | State | Evidence |
|---|---|---|
| Reconcile with HEAD / open PRs | Done | Work started from `remediation` after `062662c`. Every change went through PRs #29–#57 into `remediation`, each merged only with CI green. No open PR was duplicated. |
| Deployment version and schema, read-only | Done | B21 row in `EMAIL_UX_PROGRESS.md`: the live site ran the newest `remediation` commit, and `/api/health` reported schema `0025`, current. Nothing was written to production. |
| Isolated branch, test DB, mock fixtures, CI, authenticated test workspace | Done | Branch `claude/brave-heisenberg-lkm53e`.<br>Local Postgres databases `atlas_test`, `atlas_e2e`, `atlas_perf` (the perf seed refuses any other).<br>`pnpm demo` gives a fictional signed-in workspace.<br>CI `check` runs typecheck, lint, core tests, build and smoke. |
| Before screenshots | Done | `docs/screens/before`: 56 shots, 9 screens × 1440/1024/390 × light/dark, plus Ask Atlas open. |
| Baselines | Done | Clicks: `scripts/task-flows.mjs` (table in `EMAIL_UX_PROGRESS.md`, F18).<br>Large project: B20 (2,000 people; pages went from 1.9–4.9 s to 0.11–0.29 s).<br>Stale state: F03.<br>Writing: B18's eval sheet; the real-model run is blocked. |

## Audit coverage

| Priority | Findings | State |
|---|---|---|
| P0 | F01–F07 | Done. One overview (F01), one activity line (F02), one change mark (F03), one review/editor with next/previous (F04–F06), Send bound to the exact version and mailbox (F07/B09). |
| P0 | B01–B04 | B01–B03 done. B04 done: people already contacted are caught at discovery, and research runs in two passes (a light "who" pass, then a look at their own work only for relevant people no one is in touch with). Tuning it with a real model is open. |
| P0 | B05–B07 | B06 and B07 done. B05 part: numbers, years and units are checked where they are said. Author vs lab: a paper is theirs only if their name is with its title; one on a page that names them elsewhere is "their lab's work", given to the writer as such, and "your paper" about it warns. Tuning on real pages needs real examples. |
| P0 | B08–B13 | Done: compare-and-swap rewrites, version- and envelope-bound send, auto-send paused, mailbox coverage, Gmail-copy reconciliation, missing check blocks Send. |
| P1 | F08–F13 | Done. |
| P1 | F14–F17 | Done. |
| P1 | B14–B18 | B15, B16 and B17 done. B18 part: the suite exists, but the real-model run is blocked. B14 blocked: the owner's ratings. |
| P1 | B19–B21 | B20 and B21 done. B19 part: guarded and switchable; it needs a real run on the Mac. |
| P2 | F18 / B22 | Done: before/after screenshots, a click table, and no unrelated features added. |

## The 15 scenarios

| # | Scenario | State | Evidence |
|---|---|---|---|
| 01 | First-time user | Done (mock) | **How it works:** Home's single box takes one rough sentence; Continue is 1 click. Atlas opens the project, or asks "Yes, do it" in Ask Atlas when it is unsure (F18 table).<br>**Tests:** typo-filled requests are read for purpose, relationship and soft ask (B01: `next.test.ts` "B01", `unit.test.ts`). e2e stages "Home: one rough sentence becomes a draft project" and "start it; people and their emails appear in one list".<br>**Not measured:** time to a first draft with a real model. |
| 02 | Preferred research outreach | Part | **Built:**<br>• purpose-aware guidance (`emailGuide`, B02)<br>• the owner's earlier style folded in<br>• the soft ask only when asked for (B01)<br>• numbers and claims checked against sources (B05; `review.test.ts`, `unit.test.ts`)<br>**Not verified:** the actual writing, by a real model and the owner. Blocked on B18/B14. |
| 03 | Purpose sensitivity | Part | Discussion-only, thank-you and reply have their own guides, and the paper is not forced. B18 eval cases cover each, and the rubric checks "no forced paper" and length. The guide logic is unit-tested; real-model output is blocked as in 02. |
| 04 | Existing relationship | Done (mock) | Already-contacted people are caught at discovery, before any research (`goal-loop.test.ts` "are recorded at discovery but get no page checks, no research and no draft"). The duplicate check runs before drafting and sending, and the partial unique index stays. History is on the person's page (F09, `followups.test.ts` F09). The reason is shown as "Already contacted (last email …)". |
| 05 | New contact | Part | Verified address and paper evidence are required; the writer is never given a paper that isn't on the page (`goal-loop.test.ts`). The newest résumé is attached (`next.test.ts` "the newest résumé is attached to every email…"), and the approval hash covers attachments (`unit.test.ts`).<br>**Blocked:** an actual Gmail draft carrying the résumé bytes needs the owner's real mailbox. Not done; nothing external was created. |
| 06 | Unified review | Done (mock) | One editor in Home, Project, Inbox and Ask Atlas. Guards:<br>• **edit after the page was shown:** stops the send (`visible-work.test.ts`)<br>• **mailbox changed after queueing:** refused (`remediation.test.ts`)<br>• **missing check:** blocks Send (B13)<br>• **attachments changed:** new version, approval again (PR #56, `next.test.ts`)<br>• **double click on Yes:** does it once (`next.test.ts`)<br>Undo to an earlier version (PR #55). The e2e stages "review keys…" and "edit another person's email…" check it in the browser. Mock send only. |
| 07 | Conversational rewrite | Done (mock) | **The exact sentence** (`assistant.test.ts` "an informal ask with a 'dont mention'…") becomes a new version checked against the exclusion; the old approval is revoked. **A late rewrite** never overwrites a manual edit (`assistant.test.ts`, B08).<br>**"Do the rest like that"** is new in this PR. It applies the change just made to the *other* unsent emails of the *same kind* in that project, skips the ones already rewritten or still being rewritten, says how many approved emails will need an OK again, and asks first (`assistant.test.ts` "'do the rest like that'…"). |
| 08 | Standalone email | Done (mock) | `standalone.test.ts`:<br>• a reply from chat or Inbox, in that conversation's mailbox and thread, sent only after Send<br>• a one-off email to the typed address only, never a made-up one<br>• the do-not-contact list still applies<br>e2e "Home box: a one-off email needs no project…".<br>**Optional Gmail copy:** saved in that conversation's thread, nothing sent, one copy per version, another mailbox refused (`standalone.test.ts` "a Gmail copy of an email without a project…"). Simulated mailbox only; not tried against real Gmail.<br>**Reply-To (Dec 8):** a reply goes to the address they asked replies to go to, with a warn check naming both addresses (`standalone.test.ts`; migration 0026, additive). |
| 09 | Reply lifecycle | Done (mock) | `followups.test.ts`:<br>• an auto-reply or bounce is not a reply<br>• a reply calls follow-ups off<br>• away-until dates are respected<br>• no follow-up to a bounced address<br>`stage.test.ts`: declined and bounced stages. **Cancellation (Dec 8):** "I need to cancel our call" is its own kind, "Called off the meeting"; it takes a yes off Home and the person shows "Replied: called off the meeting". One that offers another time ("can we reschedule", "Thursday instead?") is still a yes, and a later new time brings the yes back (`unit.test.ts`, `connections.test.ts` "a call that's called off later…"). **Suggested replies:** Inbox offers one-click ways to answer, matched to the latest reply; each starts the message in Ask Atlas and the reply waits for approval (e2e "they said yes…"). e2e "they said yes: … the brief is in the conversation". Nothing is auto-sent; auto-send is paused (`autosend.test.ts`, e2e). |
| 10 | Honest state and recovery | Done (mock) | B17 counts, the F08 single stage per person, and F17 stop kinds (paused, Mac offline, quota, failed). Pages refresh only on change and never while typing (F03, e2e "freshness…"). Unsent chat text and editor text are kept (F13, PR #55 editor fix). |
| 11 | Crash matrix | Done (mock) | `remediation.test.ts`:<br>• recording fails after an accepted send: uncertain, never resent<br>• an ambiguous draft create is reconciled<br>• a Gmail-edited draft is kept<br>• a draft sent from Gmail is recorded<br>`mailbox-safety.test.ts`: sent or changed in Gmail at send time. `integration.test.ts`: reconcile instead of retry; expired lease. `next.test.ts`: a chat action that crashed midway is reported as stopped, never as done or run twice.<br>Real Gmail was not used. |
| 12 | Privacy / security | Done (mock) | A private file never reaches any AI path but can still be attached (`next.test.ts`, `assistant.test.ts`). Text from outside cannot authorize actions: mail or a web page in view makes actions proposals (`assistant.test.ts`). Report text can't inject links (`workflows.test.ts`). Workspace scoping is tested (`integration.test.ts`, PR #56). Logs are redacted. Fixtures are fictional: private examples were kept out. |
| 13 | Large dataset | Done (mock) | B20: 2,000 people, 4,000 conversations and 30,000 events, with server paging and true totals (`scale.test.ts`). Pages take 0.11–0.29 s on a production build. Export goes through `trackerRows`. |
| 14 | Human writing review | **Blocked** | The rating sheet exists (`pnpm eval:email` writes a blind 1–5 sheet). No owner ratings yet. |
| 15 | Release readiness | Done (mock), real parts blocked | CI on every PR (typecheck, lint, core tests, build, smoke). e2e locally, 32 stages. Migrations are additive (0024, 0025), checked by the release gate with a backup first. Real AI, real Gmail draft and real send evidence: none (see below). |

## Visual review matrix

All shots are on the fictional demo. **Committed set:** 1440, 1024 and 390 px, light and dark, 9 screens each, in
`docs/screens/after`. **1280 and 768 px** were taken on Dec 8 and checked for sideways scrolling and console errors; they
are not committed, and `SCREENS_WIDTHS=1280,768 node scripts/screens.mjs` makes them again.

| Viewport | Light | Dark | Result |
|---|---|---|---|
| 1440 | Done | Done | No overflow. Ask Atlas beside the review email shot too. |
| 1280 | Done | Done | No overflow on 9 screens. |
| 1024 | Done | Done | No overflow. |
| 768 | Done | Done | **Found:** Projects scrolled sideways by 52 px. The visually hidden "Actions" header label (absolute) escaped the table's scroll box. **Fixed in this PR** (the `Table` wrapper is now `relative`). e2e now checks 768 px as well as 375 px on 9 pages. |
| 390 | Done | Done | No overflow (e2e checks 375 px). |

Other rows:
- **Real screenshots:** yes, from the running app (`scripts/screens.mjs`).
- **Visual identity kept:** palette, font, dark theme and layout are unchanged. F14 changed contrast, the type scale, the email column and touch targets.
- **No gradients, glow or glass,** and no invented numbers.
- **Accessibility:**
  - axe finds 0 violations on the main pages, light and dark (e2e)
  - skip link, focus return, reduced motion, 200% zoom
- **Typed text and selection survive polling and routing:** F03 and F13, checked in the e2e.
- **Critical information always visible:** sender, recipient, attachments and checks are shown in the editor and in the Send confirmation.
- **Console errors:** the screenshot script records them. None were reported at 1280 or 768.

## Final report

- **Latest commit / branch / schema / provider mode:**
  - branch `claude/brave-heisenberg-lkm53e` → `remediation`; the last merge before this PR is `07a79ec` (#57)
  - schema `0026_reply_to.sql`
  - all evidence uses the simulated AI and mailbox (`ATLAS_ENABLE_SIMULATED_PROVIDERS=1`)
- **Implemented findings and evidence:** the coverage table above and `EMAIL_UX_PROGRESS.md`. PRs #29–#57, plus this one.
- **Existing UI intentionally kept:**
  - the five places
  - sidebar and Ask Atlas
  - palette, font and dark theme
  - card and table look
- **Removed or simplified:**
  - one activity line instead of three surfaces (F02)
  - one editor instead of two (F05)
  - one stage per person instead of per-page logic (F08)
  - auto-send paused (B10)
  - an overview that leads with outcomes (F01)
- **Before/after screenshots:** `docs/screens/before`, `docs/screens/after`.
- **Tests and results:** at this PR, core `vitest` passes and typecheck and lint are clean. e2e passes its 32 stages locally. CI `check` is green on each merged PR.
- **Browser scenarios and viewports:** the e2e stages, the task-flow click table, and the matrix above.
- **Email quality and human ratings:** **outstanding.** The eval suite is ready, but the real-model run (B18) and the owner's ratings (B14) are blocked.
- **Gmail:** the real Gmail draft test was not done; only mocks were used. Attachment byte verification was not done against Gmail.
- **Remaining blockers (owner):**
  1. The ChatGPT plan on the Mac, for the real-model eval (B18), B19, and tuning B04's two research passes.
  2. Owner ratings (B14).
  3. Real examples of author vs lab claims (B05).
  4. A real Gmail draft with the résumé (scenario 05).
  5. Which database the live `DATABASE_URL` is, versus the connector's `0011` copy (B21).
- **Release prerequisites and rollback:** `remediation` deploys on merge. The release gate backs up to `atlas_backup_<time>` before any migration. Migrations 0024 and 0025 only add things. Rollback means redeploying the previous Vercel build; the added columns and indexes can stay.
- **No real emails were sent during testing and no production data was modified.** The only production access was the read-only B21 check.
