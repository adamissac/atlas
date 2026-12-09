# Implementation checklist for PRODUCT_CONTRACT.md

Updated 2026-12-03 (overnight pass, branch `overnight/assistant-first`, not yet on `remediation`). One line per contract item: **Done** (works and was checked), **Part** (works with a named gap), **No** (not built).
"Checked" means automated tests, plus a real run where it says so. Real runs used the preview database with fictional owner data,
the ChatGPT plan on the owner's Mac, the public web, and a simulated mailbox that cannot send. No real email was sent.

## How it was checked

- `pnpm test`: 172 tests (48 in `packages/core/test/assistant.test.ts`). `pnpm typecheck`, `pnpm lint` clean.
- Two independent reviews by a separate agent: 20 findings, then 19 follow-ups. All fixed except three small ones listed in
  `OVERNIGHT_PROGRESS.md` under "Known and left".
- Browser, 1440 px and 375 px, dark and light: Home request box → project → "What Atlas understood" → answer its question; people list
  and person detail; draft edit, diff and approve; Ask Atlas (answers, yes/no cards, earlier chats); Memory; Instructions.
  Also automated: `pnpm e2e` drives Chrome through the main paths on fictional data (not yet part of CI).
- Real AI, rough requests: "find more profs like the ones we did before and be hella nice" became a project that copied the earlier
  project's schools and topics, set the tone to "very warm and friendly", and listed its three assumptions.
- Real AI, Ask Atlas (`scripts/eval-assistant.mts`): follow-up ranking, why this person, remember (saved in the owner's words), never
  mention for one project, who replied, what happened, create a project "like this but for recruiters", find an email, pause, add a
  note, rewrite the selected email, a web question answered with sources, "his email" with nobody selected (asked which), and
  "do that for all future emails" (proposed for a yes, not saved).
- Real AI, other project kinds: a customer-discovery research run (4 real clinics with quoted evidence) and an internships run
  (3 verified postings). A request that left out what the startup does got exactly one question back.
- Real AI, end to end (`scripts/eval-writing.mts`): two real professors found and verified; two different emails, each built on the
  one relevant fact about the owner (a robot arm project) and none of the unrelated ones. Read by Claude, not yet by the owner.

## Interface

| Item | State | Note |
|---|---|---|
| Home: request box, needs-you list, projects, recent results | Done | No statistics or provider names on Home |
| Navigation: Home, Projects, Inbox, Library, Settings | Done | Approvals is a tab of Inbox; `/approvals` still works |
| Library: people, files, memory | Done | Tabs over the existing pages; no second store |
| New project from one sentence or pasted notes, with files | Done | A link in the request is opened and read. A screenshot as the request: No |
| Optional fields editable, plain-language understanding shown | Done | Project Overview; edit in Instructions |
| Save incomplete; readiness only at start | Done | From PR #3, plus a start guard |
| Title, type, plan and targets inferred; question only if needed | Done | AI reading as a job; a rules-based first guess shows at once. The one question has an answer box on the project page |
| Raw request kept apart from the derived plan | Done | `projects.brief` and `projects.understanding` |
| Ask Atlas on every signed-in page, ⌘J, phone full screen | Done | Drag to resize (kept), Wider, Escape closes and returns focus; over the page under 1100 px. Sidebar can be narrow; "New email" needs no project |
| Accessibility (WCAG 2.1 AA basics) | Done | axe-core clean on main pages, light and dark (checked in e2e); skip link; dialogs keep and return focus; 200% zoom without sideways scrolling |
| General chat before any project, scoped context shown | Done | "Looking at: …" line |
| Streaming or honest waiting states, retry | Part | No streaming (answers come from the job queue). Shows the real step (e.g. the web search in progress), waiting for Mac, and "Ask again" only when nobody is answering |
| Chat history list, search, rename, archive, edit, regenerate | Part | "New chat" starts afresh; earlier chats are listed, searchable by content, open read-only, and can be renamed or deleted. No editing or regenerating a message |
| One box for asking, editing and acting; no intent dropdown | Done | The old "Ask / Tell it what to do" switch is removed |
| Project header with status and one next action | Done | |
| Project tabs: Overview, results, Instructions | Done | Old tab links land on the right tab |
| Tracker filters, compact rows, stable URLs, phone layout | Part | Filters by state (bounced and declined separate), search, three orders. Findings and opportunities can be ticked and marked together. No bulk actions on people. Emails to approve: j/k/a/e keys (approve is one email, that version; never sends) |
| Real status and counts, no filler | Done | |

## Memory and personalization

| Item | State | Note |
|---|---|---|
| Editable memory of facts, preferences, links, exclusions | Done | Library › Memory |
| Kinds: fact, preference, example, instruction, exclusion, project-only | Done | "Assumption" is not a stored kind; assumptions live in each project's understanding |
| Source, date, confirmed or not, scope | Part | No confidence value, no document version pinned |
| Import résumé, paste notes; nothing taken from ChatGPT automatically | Done | "Bring it in from ChatGPT": paste saved memories or a chat, or pick chats from the export file (read in the browser), and Atlas extracts facts and preferences to check. Not tried with a real export |
| User chooses what becomes memory | Done | |
| "Remember this", "for this project only", "don't mention that" | Done | Tests and real run |
| Inspect, edit, pause, delete, export; removed items stop being used | Done | |
| Project rule beats general, newer beats older | Part | A newer fact or rule about the same thing (GPA, year, major, school, location, length, tone, sign-off, follow-up wait…) replaces the older one, which is kept and marked "Replaced by a newer one". Rules-based keys; other conflicts are not detected |
| Style from approved examples | Part | Save an approved email as an example; later emails get the two closest, and a draft much longer than the examples is pointed out. No automatic style extraction |
| Task-relevant facts and passages, not the whole résumé | Done | Postgres full-text ranking; résumé passages by word overlap. No embeddings |
| Learn from accept, edit, reject as proposals | Done | Ask Atlas proposes when it infers a preference; an email edited before approval is compared and a habit is proposed; a rejection reason is offered as a rule for that project |
| Typos, shorthand, "him", "this" | Done | Real runs, including the ambiguous case (it asked one question and did nothing) |
| No invented facts about the user | Part | Prompt rules, plus a check that flags a used fact not found in memory or résumé. A warning, not a block |
| "Never mention" enforced | Done | A draft that breaks a rule fails validation and cannot be approved; applies to AI drafts, rewrites, replies and the owner's own edits |
| See what was used | Part | Each draft lists "About them" and "About you". Not a full context dump |

## Research and writing

| Item | State | Note |
|---|---|---|
| Research with sources before drafting | Done | Existing loop |
| Identity, affiliation, email verified on the page | Done | Existing |
| Paper summary and interests checked against the page | Done | An unconfirmed summary or interest is withheld from the writer. Word-overlap check, not a reading of the paper |
| Fit explained from real experiences; strong vs weak | Done | Real run |
| Different recipients get different facts; not a name swap | Done | Retrieval test, and a "Not a copy" check on near-identical drafts |
| Follow-ups and replies may be short | Done | |
| One ask, no flattery, no inflated claims | Part | Prompt rules and existing tone checks |
| Chat rewrites keep what was not mentioned | Done | Real run |
| Revision diff | Done | Word-level, against the previous version |
| Similarity check | Done | |
| Blinded human review against approved examples | No | Emails were read by Claude. The owner has not rated any yet |
| Approval, duplicate prevention, suppression, outbox kept | Done | Untouched |

## Tracking and assistant actions

| Item | State | Note |
|---|---|---|
| One tracker per project, compact columns | Done | Same query feeds the page, the exports and Ask Atlas |
| Rows link to real drafts, replies, evidence | Done | |
| Filter by state | Done | Declined and bounced are not separate filters |
| Global search | Part | ⌘K as before; Ask Atlas searches people, mail and drafts by the words in the question |
| Inbox: relevant conversations, unassigned queue | Done | Reply now comes before project assignment. "Waiting on you" (newest message is a real reply nobody answered, any project) is separate from "couldn't match to a project"; Done/Not done per conversation |
| Follow-ups: snooze, dismiss | Done | On each person, and from Ask Atlas |
| Notes, next step, reminder date | Done | Inline, and from Ask Atlas. No owner field, no bulk edit |
| Never claim an action that did not happen | Done | Replies show only what the backend recorded: done, proposed or failed |
| Assistant actions | Done | remember, never mention, project instruction, change a project's focus (replaces the old one), reminder about anything, rewrite one email, rewrite all unsent (asks first), note, next step, follow up later, no follow-up, mark a result, pause, start (asks first), new project, draft a reply |
| Assistant: research a person, compare opportunities, set a reminder | Part | It looks a person or company up on the web and cites pages, and compares from stored results. It does not add them to a project from chat. Reminders: a date on a person, set on the page or by asking, shown on Home when due |
| "What happened", "who hasn't replied", "find the email" | Done | Real run |
| Cross-workspace safety | Done | Every id re-checked against the workspace; test included |

## Simplification

| Item | State | Note |
|---|---|---|
| Per-project chat tab and per-run instruction path removed | Done | Replaced by Ask Atlas and project rules |
| "Attach if useful" option removed | Done | It never attached anything |
| Unused code | Done | `knip` now reports only the two eval scripts and test helpers |
| Historical docs | Done | Moved to `docs/history/`, kept |
| Template overwrite warning, server-side unsaved drafts | Part | A template asks before replacing typed text. Unsaved form entries stay in the browser, keyed to the workspace and cleared at sign-out |

## Broader uses

| Item | State | Note |
|---|---|---|
| One engine for any kind of contact or listing | Part | Real runs: professor outreach, customer-discovery research, internships, an apartment search, investor outreach (people found; no emails, because no investor published an address; you can now supply one you know). Recruiter project created from "like this but for recruiters" |

## New in 2026-12-06 (cloud session; simulated mail and AI only, nothing checked on real mail yet)

| Item | State | Evidence / gap |
|---|---|---|
| Someone you know (warm intro) | Part | A person shows "You know Dana Lee at Stanford. Ask them for an intro?" when the owner has mail both ways with someone at the same place (address domain or organization) or on a thread with them. While a project runs, Atlas writes that intro ask by itself, next to the direct email (both wait for approval); the person page links to it. "Write it" does the same by hand, and so does Ask Atlas. Only sees mail Atlas keeps; no LinkedIn or coauthor data |
| What gets answers | Part | Home shows one finding (length, question subject, naming their work) only with 10+ first emails a week old, 5+ per side and a 20-point gap, in plain counts. "Do this from now on" saves the rule. Needs real sent mail to mean anything |
| Send without asking (per project) | Paused | Since the email-first pass (2026-12-07): nothing is approved or sent on the owner's behalf. A project that had it on keeps the setting; its emails wait for Send, with a one-time note in Activity. The switch is hidden. Bringing it back needs the owner's decision |
| Bounced email fixed by itself | Part | When an email Atlas sent bounces, Atlas looks for another address for that person (one it has, or one on a public page that it opens and checks itself; never a guessed pattern). If it finds one, the same email is written to it and waits for your OK. If not, the person's next step says "Email bounced". One try per bounced email. The bounced address stays blocked. Tested on simulated mail only |
| Brief when they say yes | Part | A yes reply (meeting, interview, positive) gets a brief: who, how you connect, three questions, links only from Atlas's own research. Shown on Home and above the conversation; "Brief me" on any linked conversation. No calendar times (Gmail is connected without calendar access) |

## Second pass, 2026-12-06 (NEXT_PRODUCT_AUDIT.md; simulated mail and AI only, details and tests per row in NEXT_PROGRESS.md)

| Item | State | Evidence / gap |
|---|---|---|
| "attach my latest resume" attaches it; goal = what was asked; Start waits for the reading | Done | Unit tests; e2e |
| Ask Atlas: a crash never runs an action twice or calls it done early; Yes runs exactly what was shown | Done | Unit tests (crash mid-action, stale Yes) |
| Ask Atlas reads the whole message and older chats that mention the topic; says when a list is cut | Done | Unit tests |
| A private file is private everywhere (prompt, chat, résumé pick, derived facts) | Done | Unit tests |
| Claims in the finished email checked against the record and sources (numbers, "I built…", negation) | Part | Deterministic checks; a made-up number about the owner fails, other doubts warn. No model-based reviewer |
| Follow-ups use the mailbox and thread the first email left from; a reply after the follow-up was written stops it | Done | Unit tests |
| PR #5: intros worded as a possible link; insight is "so far", with a caveat; brief only on a real yes, latest word wins | Done | Unit tests; e2e |
| Home box: one-off requests go to Ask Atlas, ongoing work becomes a project | Part | Rules, not a model |
| Reminders about anything (date, weekly/monthly, Tomorrow / Next week / Done) | Done | Unit; e2e. Server UTC date, no per-user timezone |
| Research projects re-check daily or weekly, tell only when something is new | Part | Research projects only; new = a new URL, no page-diff or price watching |
| Home: what happened since your last visit, and what Atlas is working on | Done | Unit test |
| Report download (Markdown): comparison of confirmed results, quotes apart from Atlas's summary | Part | Built from records; no model-written recommendation; not editable in the app |
| Paid AI calls reserve their cost first, so calls at once can't overshoot the budget | Done | Unit test (10 at once, room for 3 → 3 run) |
| Real Gmail and résumé run | No | Needs the owner on the Mac |

## Also found and fixed during the real runs

- With the Codex CLI sign-in on a Mac that has its own MCP servers in `~/.codex/config.toml`, every research step was stopped as a
  security block. Atlas now switches those servers off for its own runs.
- The rewrite pasted the recipient's paper URL into the email. Now forbidden in the writing rules.
- "Outlook is not connected" was a warning on every email. It is now part of the duplicate check's detail.

## Safety of Ask Atlas (added after two independent reviews)

| Rule | State |
|---|---|
| Nothing the assistant can do sends or approves an email | Done |
| Every id the model names is checked against the workspace; an id that is not an id is refused | Done |
| Something to remember is saved at once only if the owner's own message contains it | Done |
| With mail, a file, web pages or a recent reply line in front of the model, every action waits for a yes, and stays so for the rest of that conversation | Done |
| No web access in a turn that holds mail or a file | Done |
| Outside a project: ChatGPT plan only, never a paid key | Done |
| A file marked private in any project never reaches the model | Done |
| A question is answered once, even if the job is retried | Done |

## Email-first pass, 2026-12-07 (simulated mail and AI only; details in EMAIL_UX_PROGRESS.md)

| Item | State | Evidence / gap |
|---|---|---|
| One email editor everywhere: From/To/Subject, edit in place, ask for changes, one Send with a full confirmation, previous/next, moves on by itself | Done | e2e and a demo walkthrough; Send only to the simulated mailbox |
| Send bound to the version and mailbox on screen; unchecked emails can't be sent; rewrites never overwrite newer edits | Done | Unit tests |
| Gmail copies at send: one already sent from Gmail is recorded, not sent again; one changed in Gmail waits; a signed-out mailbox makes the email wait, not fail; no stale or second copies | Done | Unit tests (`mailbox-safety.test.ts`), simulated mailbox |
| Pages stay current by themselves (only when something changed; never while typing; every tab; says when it can't update) | Done | Unit test, e2e two-tab stage |
| Emails follow their purpose (research position, discussion, job, networking, other); signature exactly once | Done | Unit tests. Real-model quality unrated |
| Project overview: ready, sent, replied first; understanding and activity folded | Done | Screenshots before/after |
| Standalone email and replies without a project | Yes | Migration 0024. A reply in a conversation no project owns, and a one-off email asked for in chat ("write a thank-you to my TA sam@…"), are saved for approval with no project. Same approval, outbox, mailbox, do-not-contact and pause rules. Uses the ChatGPT plan only (no paid AI outside a project). Tests: `standalone.test.ts`, e2e stage |
| The goal counts only emails that can go; a failed check gets one rewrite, then "needs fixing"; run counts and totals kept apart | Done | Unit tests (5 in goal-loop); e2e; smoke. Not seen with a real model yet |
| Fast with a big mailbox and project (2,000 people, 4,000 conversations): every page under half a second; long lists page with the true total | Done | `pnpm perf:seed` + timings in EMAIL_UX_PROGRESS.md (B20); `scale.test.ts`. Migration 0025 (indexes only) |
| Web searches never carry the owner's documents, past emails or never-mention list; an email records the sources it actually uses | Done | `provenance.test.ts`; goal-loop search-safety test |
| Someone already emailed is caught when found and costs no research | Done | goal-loop test (no page fetch, no draft). Two-stage research not done (needs a real-model run) |
| Numbers, years and units in an email checked where they are said; the passing check says what it checked | Part | `provenance.test.ts`. Author vs lab: not yet (needs real examples) |
| ChatGPT-plan research: Codex model list adjusted only when it has the expected shape; `ATLAS_CODEX_CATALOG=shipped` turns it off; a run that can't search says why | Part | `review.test.ts`. Not checked against a real plan sign-in (needs the Mac) |
| Each person in a project has one stage (ready, needs fixing, approved, waiting, follow-up due, replied, declined, bounced, no published address…), with why and what's next; list, filters, counts, exports and Ask Atlas agree | Done | `stage.test.ts`, `followups.test.ts`; e2e |
| A project's activity is one folded line: what Atlas is doing now, this run's people (found, checked, already emailed, not a fit, no address) and emails written, and totals; opened, readable steps with times, and the full log one click further | Done | `goal-loop.test.ts` (F02); e2e |
| Home: Needs you lists each email and reply by name, opening that exact one; Atlas is working; Waiting on others; setup notes only when they block something | Done | e2e (Home: Needs you) |
| A project's emails know what they are for, who they go to, how you know them, what you hope for and a softer ask; read from your request, shown on the project, editable, and your edits are kept | Done | `unit.test.ts`, `next.test.ts` (B01) |
| Ask Atlas names the exact email and version (or conversation, person, file) it is looking at; an answer on its way can be stopped before it does anything; unsent text is kept | Done | `next.test.ts` (F13); e2e |
| A person's page lists every paper Atlas found for them, not only the first | Done | e2e (one person) |
| Go back to an earlier version of an email in one click; it is saved as a new version that needs your OK | Done | e2e (edit another person's email) |
| Change an email's attachments from the editor; it becomes a new version that needs your OK | Done | `next.test.ts`; e2e |
| The main tasks are measured in clicks on the demo (send 3, edit and approve 3, go back a version 3, ask for a rewrite 2, change files 4, one person's page 3, ask about this email 0) | Done | `scripts/task-flows.mjs`; EMAIL_UX_PROGRESS.md |
| "Do the rest like that" in Ask Atlas rewrites the other unsent emails of the same kind with the change just made, skips the ones already rewritten, and asks first | Done | `assistant.test.ts` |
| No page scrolls sideways at 768 px (tablet with sidebar) or 375 px | Done | e2e; Projects fixed (hidden table header label) |
| Acceptance scorecard and final report for the email-first pass | Done | `docs/EMAIL_FIRST_ACCEPTANCE.md` |
| A rewrite keeps the paragraphs you said to leave alone ("dont change the first paragraph", "only change the last paragraph") word for word; if it can't, the email says so | Done | `keep.test.ts` |
| "Clear all the unsent emails" in Ask Atlas: shows the count, asks, clears only unsent ones; sent emails and Gmail copies stay | Done | `standalone.test.ts` |
| Projects list: ⋯ on each row to archive or delete, one confirmation; refused while an email is going out | Done | `delete-project.test.ts`; screenshot |
| Home box asks a few optional questions after Continue (what you want from them, your experience, résumé, what to leave out…), only what the request didn't say | Done | `ask-first.test.ts`; e2e |
| The paid OpenAI API is no longer offered: no key form, no provider choice, no spend limits or price table; a key saved earlier can be removed | Done | typecheck; e2e |
| Research runs in two passes: a light "who" pass, then their own papers only for relevant people you aren't already in touch with | Yes (Dec 8, simulated AI) | `goal-loop.test.ts` "B04 a light first pass…"; real-model tuning waits for the Mac |
| A paper on their lab's page that they didn't write is called their lab's work, never "your paper" | Yes (Dec 8, test pages) | `whose-work.test.ts`, `goal-loop.test.ts` "B05 their lab's paper…" |
| A reply calling off a meeting is recognised; the yes leaves Home, and a new time brings it back | Yes (Dec 8, simulated mailbox) | `unit.test.ts`, `connections.test.ts` |
| Inbox suggests ways to answer a reply (say yes with times, send the résumé, thank them); one click starts it in Ask Atlas | Yes (Dec 8) | e2e "they said yes…" |
| A reply goes to their Reply-To address when they set one, and the email says so before approval | Yes (Dec 8, simulated mailbox) | `standalone.test.ts`; migration 0026 needs the Mac's `./atlas update` |
| "Have I contacted him before?" is answered from everything on record: Atlas sends, the synced mailbox, replies and unsent emails, over all their addresses | Yes (Dec 8) | `history.test.ts` |
| The live site runs the newest code on a current database, with the Mac worker on the same version | Yes (Dec 8) | Read-only: Vercel deployment `e2d330e`, `/api/health` (schema 0025, worker current). The connector's Supabase copy is at 0011; see B21 |
| Email quality eval with a blind rating sheet | Part | `pnpm eval:email`; not run with a real model; not rated by the owner |

## Atlas 2.0, 2026-12-08 (own models and Tasks; fictional sites and data only; details in ATLAS_2_PROGRESS.md)

| What | Works today? | How it was checked |
|---|---|---|
| Atlas's own model service on pinned open weights, offline once downloaded | Yes (this Mac) | `pnpm models`; real runs in `ml/eval/` |
| Settings › Intelligence: choose Auto, Atlas Fast or ChatGPT; what you choose is what runs; never switches by itself | Yes | `intelligence.test.ts`; opened in a browser |
| Atlas Advanced (9B) | No | Pinned, shown as "Not installed yet" |
| Ask Atlas, rewrites, memory import on an Atlas model | Part | Provider path tested; quality with the real 4B model not rated |
| Research on an Atlas model through a separate search service | Part | Off unless `ATLAS_SEARCH_PROVIDER` is set; OpenAlex/Crossref only: finds people and papers, no email addresses; 4 real runs in the search agent's eval |
| A whole Outreach project on Atlas models, start to draft | Part | Ran once on 9 December with Brave search (owner's key in `.env`), local trial database, simulated mailbox: 3 emails written, all waiting for approval, nothing sent. The 4B model's emails still have errors (wrong year, claims an attachment, double sign-off); quality not rated |
| Tasks: say what to do and give a link; Atlas fills the form in its own browser and prepares | Yes (fictional sites) | `tasks.test.ts`; `pnpm tasks:eval` |
| Nothing is submitted, paid, deleted or uploaded without your OK for exactly what is shown | Yes | `tasks.test.ts` (approval tests), `tasks-product.test.ts` |
| Passwords, codes and CAPTCHAs are yours: Atlas stops and waits | Yes (rule); sign-in only on your own computer's visible browser | `tasks.test.ts`; AtlasBench login template |
| A value that is not one of your facts is refused in short fields; required answers it lacks are asked | Yes | `tasks.test.ts` |
| Several links at once: one task each, one page to review and OK each separately | Yes | `tasks-product.test.ts`; opened in a browser |
| Attach a file from Library, only the ones you ticked | Yes | `tasks-product.test.ts` (bytes checked by the site) |
| Files a site sends are kept unopened and offered as downloads | Yes | `tasks-hardening.test.ts` |
| Redirects to private or off-task addresses are not followed | Yes, with one named gap (file-upload posts) | `tasks-hardening.test.ts`; SECURITY.md |
| One account cannot see or act on another's task | Yes (workspace level) | `tasks-isolation.test.ts`. Real multi-tenant sign-up: not built |
| Home box sends browser work to Tasks | Yes | `next.test.ts`; opened in a browser |
| Changing a prepared answer before the OK | Yes | "Change an answer first" on the OK card: the request is refused, Atlas enters the new value and asks again |
| Hosted runner, live view, saved logins, schedules, reusable recipes | No | Container files exist and are untested |
| Screenshot-driven model (Fara 1.5) through the same rules | Part | Runs; slower and less accurate here than the element-list policy (`ml/eval/visual-vs-hybrid-2026-12-08.json`) |
| A model Atlas trained itself | See TRAINING.md | Adapter trained on verified fictional runs; compared with the base in EVAL_REPORT.md |
