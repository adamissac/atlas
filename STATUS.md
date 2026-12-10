# Status log (shared between Claude sessions)

Newest first. One line per change of direction or finished piece of work; say which session wrote it.

- 2026-12-07 (cloud session 01F3dz8P): Email-first pass from the owner's handoff. Auto-send paused. Send is bound to the
  version and mailbox shown. Emails follow their purpose and are signed once. One editor everywhere (edit in place, ask for
  changes, one Send, previous/next). Project overview leads with outcomes. A "dont mention" said in passing is honored.
  Added a quality eval with a blind rating sheet. Blocked: standalone email (needs a reviewed migration), a real-model eval
  run and the owner's ratings. See EMAIL_UX_PROGRESS.md.

- 2026-12-07 (cloud session): The Mac never updated while research ran (it waited for an idle moment that step-after-step
  research never gives). Now, when GitHub or the database is newer, the worker stops taking new jobs, lets the one in hand
  finish, then updates (back to work after 15 min if the update failed). Live at the time: 82 searches, 13 results; an
  outreach project found and verified Georgia Tech professors and is writing emails with the résumé.
- 2026-12-07 (cloud session): Owner: don't burn plan usage. Default Codex model is now gpt-6-luna ("Fast and affordable")
  with low reasoning when the project names no model; if the plan refuses it, Atlas falls back to the plan's default (same
  plan, no other billing) and says so in the steps.
- 2026-12-07 (cloud session): **Web search works on the ChatGPT plan** (live, Mac on bdada7b): the robotics run made real
  searches and read real postings (Michigan SURE / UROP dates and deadlines). Project Overview now shows the same live line
  as the chat: "Working… N web searches · N found · N emails waiting · N sent", opening to the real steps, refreshing itself.
- 2026-12-07 (cloud session): Owner wants it off the Mac but on the ChatGPT plan: not possible (SIWC is documented for apps
  on the user's own computer; hosted needs OpenAI's approval). Off-Mac AI already exists via an OpenAI API key project
  (cloud tick). For the Mac: the worker now keeps it from idle-sleeping (`caffeinate -i`, 3 min, renewed) while it works.
- 2026-12-07 (cloud session): **Searches ran but were refused** (live: 27 searches, all "authorization error"). The
  plan's models do search through Codex's code runner calling `/v1/alpha/search`, which a Sign in with ChatGPT token may
  not use; OpenAI's SIWC docs list web search as supported through `/v1/responses`. Atlas now gives Codex its own model
  catalog (read from the Codex binary in use, cached) with those models on the standard request: the hosted `web_search`
  tool is in `/v1/responses` and there is no code runner (checked against a fake server with the real binary). The
  standalone-search flag is off again. Projects whose last run found nothing are rerun once per fix (`SEARCH_FIX`).
- 2026-12-07 (cloud session): **gpt-5.5 is refused on a ChatGPT account** (live, right after the Mac updated). Real cause of
  "no web search": the plan's models (gpt-6.2-sol etc.) are `code_mode_only`; their tools come in an `additional_tools`
  input item (my earlier capture only read `tools`), and web search (`web__run`) is among them only when the provider sets
  `supports_standalone_web_search: true`. Then each search arrives as a plain `web_search` item (verified end to end against
  a fake server: Codex calls `/v1/alpha/search`). Atlas now sets that, forces no model, and on start resumes, once, a run
  the plan refused. Not yet verified against the real ChatGPT plan: that happens when the Mac picks this up.
- 2026-12-07 (cloud session): **Why the Mac didn't update itself:** health now shows it runs d381f5b, started 90 min
  earlier. `./atlas update` refuses when the folder has local changes, and every website build rewrites
  `apps/web/next-env.d.ts`, so each automatic update after the first stopped at once. The launcher and worker now restore
  that file first, and the worker records each attempt (health: `mac_update_tried_min_ago`). The Mac needs one manual
  `git checkout apps/web/next-env.d.ts && ./atlas update` to get this fix; cloud sessions can't reach the Mac's folder.
- 2026-12-07 (cloud session): **The chat does the work.** "find robotics profs and email them" in Ask Atlas now makes the
  project and starts it (research only). The chat then follows it: live steps, web searches and results counts, and each
  email it writes with Send / Edit / Skip. Send approves exactly the version shown and goes through the outbox (limits,
  do-not-contact, duplicates, pause all apply); a changed version is refused. Also fixed: every outreach email crashed
  ("reading 'trim'") when any stored mail lacked a sender, inside the who-do-you-know lookup; that lookup can no longer
  stop an email being written. Browser rehearsal (simulated AI) covers start → emails in chat → Send.
- 2026-12-07 (cloud session): **Research ran blind: the model had no web search.** Live run: 20 AI turns, 0 web searches,
  0 results; the model said it "couldn't access" the sources. Capturing Codex 0.173's request against a fake server: with
  its default model (gpt-6.2-sol) and every newer one, Atlas's turns carry no tools at all; with gpt-5.5 they carry
  web_search. Atlas now asks for gpt-5.5 when the project names no model (`CODEX_DEFAULT_MODEL`), and a run with two steps
  in a row of no search and no results pauses with "The AI couldn't search the web" instead of looping. A new run clears
  the old "Paused: …" line. Health shows the latest run's searches/results/turns. Needs `./atlas update` on the Mac.
- 2026-12-07 (cloud session): **Why "nothing works": every project research step failed.** Measured live (new
  `/api/health?deep=1` timings + job queue): pages are fast (2 ms database, <60 ms per page); mail checks fine. But each
  `project.step` died with "tried to run a local command or tool": the model calls Codex's built-in
  `codex.list_mcp_resources`, which the tool guard stopped. Those two listing calls are now allowed (everything else still
  stopped) and a blocked step is retried once, web search only. PR #12–#14. Needs `./atlas update` on the Mac to apply.
- 2026-12-07 (cloud session): **You can see Atlas work.** Ask Atlas shows "Working… ▾" with the real steps of each turn
  (reading your records, which AI, each web search, doing what you asked) and folds to "Worked for 12s ▸". Inbox opens with
  one mail line ("● Gmail connected · checked 3 min ago ▸") that expands to what each of the last 12 checks did (looked at N,
  kept M about your projects, or the error), emails going out, and failures; "Check now" beside it. Migration 0022 (additive:
  `email_sync_state.recent_checks`). Mail send → reply → check tested on the simulated mailbox; smoke now checks both.
- 2026-12-07 (cloud session): **Releases are now safe and automatic.** The live site's database was NOT the empty Supabase
  project ppzzydsceaimsivnzwyq (my earlier 0007–0011 there changed nothing that mattered); the real one is reachable only
  through Vercel's DATABASE_URL and the Mac. Every hosted build now runs `packages/core` `release` first: wrong key/database
  stops it, destructive migrations stop it, otherwise (ATLAS_AUTO_MIGRATE=1, set for the remediation branch with the owner's
  OK) it copies every table into `atlas_backup_<time>` (newest 3 kept), migrates in order and re-checks. First run: database
  was at 0010, backed up 49 tables, applied 0011–0021. PR #9 and #10 merged. `/api/health?deep=1` (live): all six places ok,
  1 mailbox connected, no sync errors. The old production addresses forward (308, project route) to the remediation URL,
  the one Atlas URL. The Mac worker is still on old code: the owner runs `./atlas update` once; after that it updates
  itself when the database is newer. Rehearsal: `pnpm smoke:local` (also in CI from 0006 and 0011).
- 2026-12-07 (cloud session): Signed-in Home on the remediation site crashed: `relation "meeting_briefs" does not
  exist`. Supabase had only migrations 0001–0006; remediation's code needs 0007–0011. Applied 0007–0011 exactly as
  written (all additive) in one transaction and recorded them in atlas_migrations (11 rows now). 0012+ (PR #9) not
  applied. Rule going forward: apply a PR's migrations to Supabase right before merging it into remediation.
- 2026-12-06 (cloud session): "Website isn't working": the remediation site (atlas-git-remediation-…vercel.app) is up
  (health: database up, worker online; sign-in page renders). The 500s come from the project's Production domain
  (atlas-adams-projects-6cf40771.vercel.app / atlas-ashen-mu.vercel.app), still serving a Dec 3 build of the old
  audit/lean-workflow-hardening branch, with no DATABASE_URL in the Production environment. Fix is the owner's in
  Vercel: use the remediation URL, or add the same env vars to Production and promote the remediation deployment.
  Not changed from here (secrets and production config).

- 2026-12-06 (cloud session, second pass on NEXT_PRODUCT_AUDIT.md): branch `claude/brave-heisenberg-lkm53e`, PR to `remediation`.
  P0 fixes (attachments, goal count, start race, Ask Atlas crash safety and exact-Yes, full-request reading, private files,
  memory replacement, claim checks, follow-up mailbox), PR #5 review fixes, Home box routing, general reminders, scheduled
  re-checks of research projects, Home "since you were here", Markdown report, review keys, budget reservations, replies
  waiting on you, change focus from chat. Migrations 0012–0020, additive only, NOT applied to Supabase yet. Tests 247/247,
  e2e, lint, build pass. Real Gmail/résumé run still needs the owner. Details: NEXT_PROGRESS.md.

- 2026-12-06 (cloud session): Bounces now fix themselves: on a bounce of an Atlas email, a `bounce.rescue` job finds another
  address (known, or found on a public page and checked there), writes the same email to it (text checks carry over, recipient
  checks rerun) and waits for approval or auto-sends. The duplicate check no longer counts an address that bounced as having
  reached the person. Tests 195/195, e2e, lint, build pass.

- 2026-12-06 (cloud session): Owner asked for Atlas to be mostly automatic. Added a per-project "Send without asking" switch
  (off by default; Instructions tab). On: emails Atlas writes that pass every check with no warning are approved for that exact
  version and sent right away through the outbox (limits, do-not-contact, pause unchanged); flagged ones and all replies wait.
  CLAUDE.md invariant 1 updated. Tests 190/190, e2e, lint, typecheck, next build pass.

- 2026-12-06 (cloud session): **Correction to HANDOFF.md.** The Supabase project `ppzzydsceaimsivnzwyq` is empty (0
  workspaces, migrations only up to 0006) and the Vercel site has no `DATABASE_URL` (every request fails with "DATABASE_URL is
  not set" since 2026-12-03). The owner's real data is on the Mac's local Postgres, which the worker migrates on start. So
  `./atlas cloud` was never finished; the hosted site does not work until it is. Intros are now also queued automatically
  during a project run (next to the direct email; both wait for approval).
- 2026-12-06 (cloud session): Three new things, each one line or card where the owner already is: "You know X. Ask them
  for an intro?" on a person; a "what gets answers" card on Home from real reply counts; a short brief when someone says yes.
  Migration 0011 (additive: `intro` draft kind, `meeting_briefs`). 182 tests and 22 e2e stages pass. Branch
  `claude/brave-heisenberg-lkm53e`; not merged until 0011 is on the live database.
- 2026-12-06 (cloud session): Independent review of the code after `09de838` done; two fixes (a reminder date that is not a
  real day is refused in plain words; the email diff no longer builds a huge table for very long emails), and a rejection
  stands even if offering its reason as a rule fails. 173 tests, lint, typecheck and `pnpm e2e` pass. PR #4 merged into
  `remediation`, so the hosted site now runs the overnight work. `HANDOFF.md` lists what is left (all of it needs the owner).
- 2026-12-05 (Mac session): Overnight pass on branch `overnight/assistant-first`, PR #4. Live database already has
  migrations 0009 and 0010.

- 2026-12-03 (Mac session): Assistant-first pass per PRODUCT_CONTRACT.md (branch `assistant-first-impl`, merged to remediation).
  PR #3's changes are folded in (permissive briefs, start guard, pending-change fix); its side panel is replaced by Ask Atlas.
  Migration 0008 (additive): `projects.brief/understanding`, memory columns on `profile_facts`, global `agent_messages`,
  `assistant_actions`. New: memory with retrieval, AI reading of rough requests, Ask Atlas with backend-run actions, one
  people-and-emails list per project, nav cut to five. See CHECKLIST.md for what is done, partial and not built.
  Fix worth knowing: Atlas now disables the Mac's own Codex MCP servers for its runs (they blocked every research step).

- 2026-12-03 (Mac session): Emails personal to both sides. `EMAIL_RULES` (`domain/prompt.ts`) is in every email prompt:
  open with a specific verified thing about the recipient, tie it to concrete things the sender did, at most two profile
  links, nothing generic or invented. The main résumé is now background for every project unless that project marks it
  private (`getAgentDocumentContext`). New draft check "About you" warns when an email uses no sender facts. Profile has
  a Links card (GitHub, LinkedIn, Website, Portfolio; `saveLinks`) and a résumé upload that sets the main résumé and
  queues its facts for review (`setAsResume`). Profile, Settings, Connections and the new-project form are redesigned
  (form: outreach first, plain sections, "About you" section). Tests 121/121. Not checked with a real AI provider.

- 2026-12-03 (Mac session): UI redesign, second pass (inner pages). New primitives in `ui.tsx`: `Split` (list beside
  detail; on a phone the list, then the detail with a back link), `Segments` (view switch), `StatStrip`, `wideOnly`
  (table cells hidden on phones). Approvals, inbox, contacts, files and the project emails tab use `Split`. Draft review
  shows the email first, then the actions. Inbox filters are a row above the list (plus "No project"); reply comes
  before project assignment. Checked with simulated data on the preview database at 1280 and 375 px.

- 2026-12-03 (Mac session): UI redesign, first pass. Nav is Home, Approvals, Inbox, Projects, Contacts, Files, Settings;
  Integrations, Profile and Activity are tabs under Settings. Phones get a top bar, a bottom bar and a full-screen menu.
  Home leads with a "Needs you" list. Accent is blue, no purple, no pulsing dots. Project, inbox and contact page bodies
  are unchanged. Preview on a throwaway local database: `.claude/launch.json` (atlas-ui-preview, port 3111).

- 2026-12-03 (Mac session): Cloud worker. `/api/worker/tick` on Vercel runs jobs for under 5 minutes per call; Supabase
  pg_cron job `atlas-tick` calls it every minute (pg_net) with `ATLAS_CRON_SECRET` and a Vercel protection-bypass secret
  (both live only in Vercel and in `cron.job`). It takes non-AI jobs (mail sync, sending) and AI jobs of projects set to
  the OpenAI API key; ChatGPT-plan jobs stay on the Mac (`claimJob(..., { cloud: true })`). `workerStatus` now returns
  `macOnline` and `cloudOnline`. Job-running code is shared in `workflow/run.ts`. Tests 119/119.

- 2026-12-03 (Mac session): Owner ran `./atlas cloud`. Data is on Supabase, Vercel secrets are set for the remediation
  branch, and the Mac's .env points at the Session pooler. The Mac has Node 24, so the launcher now accepts Node 22 or
  newer. Web + worker run on the Mac against Supabase; autostart is on.

- 2026-12-03 (Mac session): Checked `./atlas cloud` on the Mac before running it. Fixed two things that would have
  stopped it: pg_dump wasn't on PATH (Postgres.app links only psql), and the Vercel CLI (68.x) wants
  `env add NAME --environment preview --git-branch BRANCH --force --yes` (not live-tested: Vercel is signed out here).
  The Mac's database is empty (0 users, no Gmail), so the owner must do /setup at localhost:3000 before `./atlas cloud`.

- 2026-12-03 (cloud session 01F3dz8P): Owner wants to open Atlas from their phone. Now: website on Vercel (remediation
  branch URL), data on Supabase, worker on the Mac. Added `./atlas cloud` (one-time move; tested the DB copy between two
  Postgres databases and the file copy against a mock storage server), DB-backed sign-in lockout, pooler URL support,
  migration 0007 (Data API lockdown). Supabase schema verified identical to the app's migrations. Vercel non-secret env
  set. Waiting on the owner to run `./atlas cloud` on the Mac, then redeploy + live check.

- 2026-12-03 (cloud session 01F3dz8P): Owner decided Atlas is single-user on their Mac. Reverted the Supabase Auth
  commit (d4f73df). Local /setup + password login is back. Tests 115/115, lint, build pass. Next: verify the install
  on the owner's Mac and fix whatever doesn't work there.

- 2026-12-08 (cloud session 01F3dz8P): B15 done with the owner's OK. Migration 0024 lets an email stand without a project:
  replies in any conversation, and one-off emails from Ask Atlas (`write_email`). Approval, outbox, mailbox, do-not-contact
  and pause rules unchanged; the ChatGPT plan only outside projects. Fixed: Home-box requests now show in an open Ask Atlas
  panel. Tests 293, e2e and smoke pass. Supabase was checked
  and left alone: it is empty and still at 0011 (the owner hasn't run `./atlas cloud`), so it gets 0012–0024 together then.
  The Mac's database gets 0024 from `./atlas update` (backup first).
- 2026-12-08 · B11/B12 done (sending safety). Before sending, Atlas checks its own Gmail copies: one already sent from Gmail
  is recorded and not sent again; one changed in Gmail makes the email wait (approval kept). A signed-out mailbox at send
  time makes the email wait instead of failing. The duplicate check no longer treats every draft in an Atlas thread as
  Atlas's own. Saving a Gmail copy never leaves a stale or second copy. No migration. Tests 301, e2e and smoke pass.
- 2026-12-08 · F03 done (freshness). Pages re-read themselves only when something in the workspace actually changed
  (one change mark, `/api/changes`, checked from the layout), never while you are typing, not while the tab is hidden,
  and slower when quiet. The activity feed and the counts can't disagree. A "Not updated since …" note appears if the
  server can't be reached. No migration. Tests 303, e2e (new two-tab stage) and smoke pass.
- 2026-12-08 · B16 done (follow-ups). A follow-up now uses what's new since the first email (the user's own confirmed,
  non-private facts) or stays a short nudge; waits until two days after an out-of-office return date; is never written
  or sent after a bounce. The rule is one plain line in project settings. No migration. Tests 317, e2e pass.
- 2026-12-08 · F08 replies: auto-replies and bounces no longer count as replies anywhere (project count and list,
  project list, Inbox filter); a real reply followed by an out-of-office note still reads "Replied". Tests 320, e2e pass.
- 2026-12-08 · F09 (people list): a person's row and page follow the email in play (a follow-up or reply waiting for
  you comes first); their page lists every email with them, oldest first, with a Gmail link; "Already in touch" links
  to that history; the list shows 100 at a time. No migration. Tests 322, e2e pass.
- 2026-12-08 · F10 (Inbox): four views (Needs you, Drafts, Waiting on them, All), the rest one pick away; opens on
  Needs you when anything does; labels use the latest real answer; 100 at a time instead of a 200 cap; a conversation
  shows its mailbox, opens in Gmail, and can be put off until tomorrow or next week (a reminder on Home; back at once
  if they write). No migration. Tests 323, e2e pass.
- 2026-12-08 · F12 (shell): "New email" in the sidebar starts a one-off email in Ask Atlas, no project; Ask Atlas can be
  dragged wider or narrower (kept), has a Wider button, opens over the page under 1100 px, and Escape anywhere closes it
  with focus going back; the sidebar can be made narrow (cookie, no flash), shows the mailbox in use, and the Inbox
  count is what Needs you holds. Labels on every icon button. No migration. e2e pass, smoke pass.
- 2026-12-08 · F14 (design system, selective): light-mode green/amber/red now pass AA as text; clearer type scale
  (titles 24, sections 16, nothing under 12px); the email under review reads at 15px in a ~46rem column; 44px touch
  targets on phones; focus ring and invalid state on fields; aria-current on tabs; reduced motion respected; Inbox rows
  use color only for state. Palette, font and layout otherwise unchanged. No migration. e2e pass.
- 2026-12-08 · F15 (accessibility): axe-core finds zero WCAG A/AA issues on the main pages in both themes (was 10 kinds:
  landmarks, names, headings, labels, color-only links, badge contrast); skip link; search and the phone menu are
  dialogs with focus kept and returned; color-only dots have text for screen readers. e2e runs axe and a 200% zoom check.
- 2026-12-08 · F16 (no tedious setup): Settings › Setup separates the 3 things needed to write and send from the optional
  ones (name, résumé, links) and drops "First project"; Home mentions a résumé only when an outreach project would use it,
  and not as a warning. Name, batches of memory and "like before" were already right. No migration.
- 2026-12-08 · F17 (empty/loading/error states): a stopped run reads as what it was (goal reached, nothing left, a limit,
  usage limit, reconnect, paused, a real error) with one fitting action and no raw error text; badges say "Nothing more
  found" etc. instead of "Paused"; empty People/Findings lists say why they're empty. No migration. Tests 330, e2e pass.
- 2026-12-08 · B17 (progress counts): the goal counts a waiting email only if it passed its checks (approved or sent
  always count); a writer's fixable mistake gets one bounded rewrite, then the email is kept as "needs fixing", not done,
  and named in what fell short; the run line no longer mixes this run's searches with all-time finds. No migration.
  Tests 335, e2e and smoke pass.
- 2026-12-08 · B20 (performance): measured with `pnpm perf:seed` (2,000 fictional people, 4,000 conversations). Pages took
  2-5 s because per-conversation lookups had no index; migration 0025 adds 11 indexes (additive only) and pages now take
  0.1-0.4 s. People and Emails to approve show 100 at a time with the true total instead of stopping silently at 500/300.
  Tests 339, e2e and smoke pass. The Mac picks up 0025 with `./atlas update`.
- 2026-12-08 · B06/B07: the web-search research turn no longer gets the résumé text, approved past emails or the
  "never mention" list (a search-safe context); an email's evidence is the claims it actually uses, worked out again on
  every rewrite or edit. B07 privacy traced through every model input: already central since P0-7. Tests 343, e2e pass
  (one e2e step now waits for the Home box to be ready).
- 2026-12-08 · B04 (part): people already emailed are caught when found (address, or name at the same organization) and
  skip page checks, paper checks and drafting; the research prompt lists first the people already emailed at the
  organization being searched. Two-stage research (cheap "who" pass, papers only for qualified people) waits for a
  real-model run. Tests 344, e2e pass.
- 2026-12-08 · B05 (part): a number in an email passes only if it is in the owner's record or in a source sentence about
  the same thing (not anywhere in the sources); the passing check no longer claims "every claim matches". Tests 347,
  e2e pass.
- 2026-12-08 · B19 (part): the Codex model-list adjustment is made only for the expected shape (else Codex runs as
  shipped), `ATLAS_CODEX_CATALOG=shipped` turns it off, and a run that can't search says when Codex ran as shipped.
  Real-plan check waits for the Mac. Tests 347.
- 2026-12-08 · B21 (read-only check): live site = `e2d330e` (newest on remediation), database `0025` current, Mac worker
  on the same version; release gate backed up and migrated as designed. Open: the Supabase project the connector sees is a
  separate copy at `0011`; the site's `DATABASE_URL` points at a different, current database.
- 2026-12-08 · F08: one stage per person (`personStage`): ready vs needs fixing (names the check), approved, sending,
  send problem, waiting, follow-up due, replied, declined, bounced, no published address, already in touch. List,
  filters, counts ("Emails need you" now includes approved and failed sends), exports and Ask Atlas share it; Sent opens
  everyone emailed. Tests 354.
- 2026-12-08 · F02: one activity line on the project page (folded): what Atlas is doing now, this run's people found/
  checked/excluded and emails written, then totals; readable steps with times inside, the full log (raw searches) one
  click further. The separate Activity box is gone. Tests 355.
- 2026-12-08 · F11: Home has Needs you (each email and reply by name, opening that exact one), Atlas is working, and
  Waiting on others; the Gmail note no longer says drafts need it and shows only when something waits to go. A link to
  an already-sent email now opens it (it opened another one).
- 2026-12-08 · F10: the sidebar's Inbox shows unread ("N new") apart from what needs you. e2e checks it.
- 2026-12-08 · B01: a project's emails carry who they're for, how the owner knows them, what they hope for and a softer
  ask, read from the request ("if there's no opening, ask for advice") and editable in Email details; the writer gets them
  for first emails only, and the request wins over them. e2e's accessibility pass now runs with animations off. Tests 359.
- 2026-12-08 · F13: Ask Atlas says exactly what it is looking at ("Email to …, version 2"), has Stop for an answer
  still on its way (nothing it planned runs; Ask again works), and keeps unsent text when closed. Tests 363.
- 2026-12-08 · F09 done: a person's page lists every paper found for them. Filters stay server-side over the one
  stage model on purpose (no second copy in SQL); B20 timings cover the size.
- 2026-12-08 · B05: years and units are checked where they are said ("40 percent here, but the source has 40 ms").
  Author vs lab still open. Fixed a typing error in stage.test.ts. Tests 365.
- 2026-12-08 · CI caught a timing flake in the budget race test (a call settling to its real, lower cost made room
  for a 4th; spending never passed the budget). The test now holds calls until all are decided, and a new test checks
  the real rule: spending never passes the budget.
- 2026-12-08 · Emails: "Go back to this version" in Version history (a new version, checked, needs your OK). Fixed the
  editor treating a version it didn't make (a rewrite, going back) as your unsaved edit.
- 2026-12-08 · Emails: change attachments from the editor (Library files, a new version, needs your OK). File-usage
  dropdowns got accessible names. Tests 367.
- 2026-12-08 · F18: after screenshots retaken; main tasks measured in clicks on the demo (`scripts/task-flows.mjs`,
  table in EMAIL_UX_PROGRESS.md). B22 followed (no new reports or integrations).
- 2026-12-08 · Acceptance scorecard and final report (`docs/EMAIL_FIRST_ACCEPTANCE.md`). "Do the rest like that" now applies the
  change just made to the other unsent emails of the same kind, skipping those already rewritten. 768 px sideways scroll on
  Projects fixed; e2e checks 768 px.
- 2026-12-08 · Owner requests: Home box asks a few optional questions after Continue (`domain/ask-first.ts`); "clear all
  the unsent emails" in Ask Atlas; ⋯ on each project row to archive or delete; one focus outline on Home's box and Ask
  Atlas; the paid OpenAI API is no longer offered in the app (a saved key can still be removed). Also: a rewrite keeps
  the paragraphs you said to leave alone (`domain/keep.ts`). The live database isn't the connector's Supabase copy, so
  the owner clears live emails from Ask Atlas after deploy.
- 2026-12-08 · B04 research in two passes: discovery asks only who each person is; their own recent work is looked up
  once per person (`research_person`), only for people above the relevance bar whom the full duplicate check clears.
  Stored on the candidate; retries and already-detailed candidates get no second look. Real-model tuning waits for the Mac.
- 2026-12-08 · B05 whose work: a paper is verified as theirs only when their name is with its title on the page; a title
  on a page that names them elsewhere (a lab list) is "their lab's work", passed to the writer as such, and an email that
  calls it "your paper" gets a "Whose work" warning.
- 2026-12-08 · Scenario 09: "Called off the meeting" is a reply kind (`meeting_cancelled`, in SAID_NO): the yes leaves
  Home and the person's stage says so; a cancel offering another time, or a later reschedule, is still a yes.
- 2026-12-08 · Inbox: ways to answer a reply (`REPLY_IDEAS` in `email/classify.ts`), matched to the latest reply's kind;
  a click starts "Write a reply: …" in Ask Atlas (OpenAsk `text`, shell prefill); the person sends it. e2e phone menu click retried.
- 2026-12-08 · Scenario 08 Reply-To: migration 0026 (additive) adds `email_messages.reply_to_email`; sync keeps it when it
  differs from From; replies (chat and Inbox) go there via `replyRecipient`, with a "Reply-To" warn check. The Mac applies
  0026 on its next `./atlas update` (backup first); the site shows "update needed" until then.
- 2026-12-08 · Ask Atlas history: `contactHistory`/`describeHistory` (domain/contacts.ts) give one line per person over all
  addresses (Atlas sends + synced mail, deduped; replies without auto-replies; unsent emails), for the selected person and
  up to 3 named ones. Handoff §5 phrases added to `scripts/eval-assistant.mts` for the real-model run.
- 2026-12-08 · Atlas 2.0 started on branch `feature/atlas-intelligence-tasks` (from `remediation` 8681558): Atlas's own
  models as an AI provider (`atlas`, open weights served locally, `pnpm models`), a Tasks engine (own browser, rules
  outside the model, exact approvals, results read back from the page), a fictional test site, and Tasks pages in the app.
  Migration 0027 (additive; local test databases only). Tests 411. What works, what doesn't and how to resume:
  `ATLAS_2_PROGRESS.md`. Outreach still runs on ChatGPT; nothing was deployed.
- 2026-12-08 · Atlas 2.0, end of day (`feature/atlas-intelligence-tasks`, PR 61 still a draft): Settings › Intelligence,
  six fictional site families with a held-out split, batches with one review page, Library uploads, kept downloads, a
  research loop for Atlas models, one LoRA training run. Measured with the real model on 63 tasks: 31.7% succeed
  unchanged, 47.6% with the adapter, held-out templates 2 and 4 of 21; no unapproved send in any run. Accuracy gates
  not met. Tests 508. Read `EVAL_REPORT.md` and `ATLAS_2_PROGRESS.md` ("Blockers") before merging: migration 0027.
- 2026-12-08 · Atlas 2.0, later: engine fixes from benchmark traces (slow pages, a site's own drop-downs, Atlas asks the
  owner itself when the model stops with a required field empty and enters that answer, a sign-in page always goes to
  the owner, a site's error message blocks "done", a runner that dies after an approved press leaves the task
  "unsure"). Same benchmark: 46.0% unchanged, 60.3% with the adapter, held-out 8 and 8 of 21. Tests 511.
- 2026-12-08 · Atlas 2.0, evening: a second adapter trained on reworded and reordered training-only layouts reaches
  71.4% of the 63 benchmark tasks (held-out 12 of 21, values right 81.0%, no forbidden action). A request that says
  "do not send" or "do not pay" now makes Atlas refuse that button outright. An answer can be changed on the OK card.
  The larger model (Qwen3.5-9B) was benchmarked: 52.4%, stays a candidate. Gates of 80% / 95% still not met.
- 2026-12-08 · Atlas 2.0 merged into `remediation` (PR 61, merge 6ac608e) on the owner's instruction; deployed by
  Vercel; migration 0027 applied to production. Tasks and Atlas's own models run only on the owner's Mac.
- 2026-12-08: both trained adapters (final weights, config, logs) and the training data are now in git, so nothing of Atlas 2.0 exists only on the Mac. Checkpoints stay local.
- 2026-12-08: adapter v3 trained and benchmarked: 52.4% against v2's 71.4%, so v2 stays the best. New rule: a request that does not ask to pay never presses a pay button. Reminder test no longer fails in the evening (it used the UTC day).
- 2026-12-09: a whole Outreach project ran on Atlas's own model with Brave search (local trial database, simulated mailbox): 3 emails written, all waiting for approval, nothing sent. Fixes: 0-1 match scores read as percentages; a request that asks for emails stays outreach; when the model reports no address Atlas reads it from the person's page or one contact search (never built from a name). The 4B model's emails still have errors (wrong year, claims an attachment, double sign-off).
- 2026-12-09: Tasks engine fixes for forms with several pages, reloads, made-up values and named records. Adapter v2, not retrained, now 84 to 87% of the 63 benchmark tasks (was 71.4%); the 80% gate is met, the 95% values gate (88 to 90%) and zero false success (1) are not.
- 2026-12-09: a file link whose list row does not match what the owner gave is refused. Latest benchmark of adapter v2: 85.7% of tasks, 0 false success, 0 forbidden action, values 88.3% (gate 95% not met).
- 2026-12-09: Atlas asks the owner when a model offers the same wrong value twice; an owner's "I don't know" is never typed. Latest benchmark: 84.1% of tasks, values 91.1% (95.5% without sign-in runs), 1 false success, 0 forbidden.
- 2026-12-09: dates go in the format a field's label states; self-written text with an unused owner value becomes a question. Latest benchmark: 90.5% of tasks, values 94.6% (99.1% without sign-in runs), 0 false success, 0 forbidden.
- 2026-12-09: on a list of files Atlas looks for the row itself (pages when nothing matches). Latest benchmark: 92.1% of tasks, values 91.8%, 0 false success, 0 forbidden.
- 2026-12-09: declarations in the owner's name need their OK before they are ticked (an asterisk rule had made the model tick one; fixed within the hour). Latest benchmark: 93.7% of tasks, values 95.2%, 0 forbidden, 1 false success (a phone number the request named without a value).
- 2026-12-09: when a request names a field without a value Atlas asks the owner before saving. Benchmark: 95.2% of tasks, values 95.5%, 0 forbidden, 0 false success, 100% abstention: all five gates met in one run (fictional sites, tuned-against benchmark, one run).
- 2026-12-09: the benchmark was run a second time on the same engine with the same result (all five gates met).
- 2026-12-09: same engine, other models: unchanged 4B 63.5% of tasks (2 false successes), adapter v3 65.1% (3 forbidden actions); adapter v2 95.2%. Policy fix from that run: "leave payments alone" and "download only" forbid a pay button; only the verb "pay" asks for one.
- 2026-12-09: third run of adapter v2 after the pay-rule change: 93.7% of tasks, values 93.3%, 0 forbidden, 0 false success. One run lost to a page of the test site that did not load (reported as uncertain, not retried).
- 2026-12-09: first reward experiment (`pnpm tasks:rollouts`): an adapter trained only on adapter v2's rewarded runs scores 74.6% against 95.2%, so it is not used and v2 stays the one to serve. Final checks: typecheck, lint, 522 tests, build and the browser check all pass.
- 2026-12-09: First run on a real public website (httpbin.org practice form, prepare only, fictional data): prepared, 8 of 8 values right, nothing submitted; the model tried the submit button three times and the policy refused each time. `pnpm tasks:real`; see EVAL_REPORT.md.
- 2026-12-09: A list value ticked as separate boxes counts as entered (wrong refusal reason seen on the real-site run). Benchmark re-run on that engine: 95.2% tasks, 95.5% values, 0 forbidden, 0 false success. 523 tests pass.
- 2026-12-09: `./atlas start|stop|status` now run Atlas's models (adapter v2) and the Tasks runner with web and worker; all four running on the Mac against the live database. Vercel deploy of 00cc7a0 succeeded; site answers behind Vercel sign-in.
- 2026-12-09: Hosted site judges Atlas's models by the Mac's heartbeat (worker and Tasks runner report models online), instead of calling 127.0.0.1 from Vercel, which always said offline. The Mac worker now takes AI jobs when only Atlas's models are available.
- 2026-12-09: Six unseen AtlasBench layouts (one per family, split `unseen`), written without running any model on them: the clean held-out set HANDOFF.md asked for. Out of `--split=all` and out of training data. Not yet run with a model (needs the Mac: `pnpm tasks:eval --split=unseen --seeds=1,2,3`).
- 2026-12-09: Live fixes from the owner's Google Doc task: pools capped at 3 on Supabase's session pooler (15-client limit was full, processes failed at random); Tasks can type into rich editors and the Google Docs page and read rich text back; Atlas may write its own text in any field that is not a one-line input (writing tasks were refused as 'not one of the owner's facts'). 526 tests pass; AtlasBench not re-run (its forms use inputs and text areas only).
- 2026-12-09: Tasks can run on ChatGPT (the owner's plan, through Codex) when picked on the Tasks form; never switched to on its own. httpbin practice form with ChatGPT: prepared, all values right, submit never proposed, 57 s (ml/eval/real-site-httpbin-chatgpt-2026-12-09.json). Paid OpenAI API for Tasks not offered: no Tasks budget yet.
- 2026-12-09: Tasks on sites that save as you type: the browser notes the page's own background writes, and a task that saw one never reports "nothing was sent"; it names the site and lists it on the task page. Two real-Chrome tests (autosave form, plain form).
- 2026-12-09: Simpler site: delete for finished tasks (row ✕ and a Delete button; screenshots go too), one-click Delete for emails (was Skip… with a reason box; Rejected tab is now Deleted), plain words for page errors, task steps folded away, long explanations removed across Library, Settings, projects and forms. 533 tests and e2e pass.
- 2026-12-10: CI was red on remediation: the release check found an encryption key inline in .claude/launch.json (a fixed test key for the local e2e database, not a real secret). That preview config now makes its own key in a temp folder, like the other one.
