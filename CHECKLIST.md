# Implementation checklist for PRODUCT_CONTRACT.md

Updated 2026-12-03. One line per contract item: **Done** (works and was checked), **Part** (works with a named gap), **No** (not built).
"Checked" means automated tests, plus a real run where it says so. Real runs used the preview database with fictional owner data,
the ChatGPT plan on the owner's Mac, the public web, and a simulated mailbox that cannot send. No real email was sent.

## How it was checked

- `pnpm test`: 144 tests (23 new in `packages/core/test/assistant.test.ts`, 1 new for the Codex MCP fix). `pnpm typecheck`, `pnpm lint` clean.
- Browser, 1440 px and 375 px: Home request box → project → "What Atlas understood"; project list and detail; Ask Atlas panel.
- Real AI, rough requests: "find more profs like the ones we did before and be hella nice" became a project that copied the earlier
  project's schools and topics, set the tone to "very warm and friendly", and listed its three assumptions.
- Real AI, Ask Atlas (`scripts/eval-assistant.mts`), 9 questions: 8 right on the first run (follow-up ranking, why this person, remember,
  who replied, what happened, create a project "like this but for recruiters", find an email, pause). The ninth (add a note) hit a SQL
  bug, now fixed, not re-run with the real AI.
- Real AI, end to end (`scripts/eval-writing.mts`): two real professors found and verified; two different emails, each built on the
  one relevant fact about the owner (a robot arm project) and none of the unrelated ones. Read by Claude, not yet by the owner.

## Interface

| Item | State | Note |
|---|---|---|
| Home: request box, needs-you list, projects, recent results | Done | No statistics or provider names on Home |
| Navigation: Home, Projects, Inbox, Library, Settings | Done | Approvals is a tab of Inbox; `/approvals` still works |
| Library: people, files, memory | Done | Tabs over the existing pages; no second store |
| New project from one sentence or pasted notes, with files | Done | URL or screenshot as the request itself: No |
| Optional fields editable, plain-language understanding shown | Done | Project Overview; edit in Instructions |
| Save incomplete; readiness only at start | Done | From PR #3, plus a start guard |
| Title, type, plan and targets inferred; question only if needed | Done | AI reading as a job; a rules-based first guess shows at once |
| Raw request kept apart from the derived plan | Done | `projects.brief` and `projects.understanding` |
| Ask Atlas on every signed-in page, ⌘J, phone full screen | Done | Desktop resize: No |
| General chat before any project, scoped context shown | Done | "Looking at: …" line |
| Streaming or honest waiting states, retry | Part | No streaming (answers come from the job queue). Shows working, waiting for Mac, failed with "Ask again" |
| Chat history list, search, rename, archive, edit, regenerate | No | One conversation per project plus one general conversation |
| One box for asking, editing and acting; no intent dropdown | Done | The old "Ask / Tell it what to do" switch is removed |
| Project header with status and one next action | Done | |
| Project tabs: Overview, results, Instructions | Done | Old tab links land on the right tab |
| Tracker filters, compact rows, stable URLs, phone layout | Part | Filters by state. No sorting, text search, bulk select or keyboard navigation |
| Real status and counts, no filler | Done | |

## Memory and personalization

| Item | State | Note |
|---|---|---|
| Editable memory of facts, preferences, links, exclusions | Done | Library › Memory |
| Kinds: fact, preference, example, instruction, exclusion, project-only | Done | "Assumption" is not a stored kind; assumptions live in each project's understanding |
| Source, date, confirmed or not, scope | Part | No confidence value, no document version pinned |
| Import résumé, paste notes; nothing taken from ChatGPT | Done | Pasted lines wait for confirmation. No parser for ChatGPT export files |
| User chooses what becomes memory | Done | |
| "Remember this", "for this project only", "don't mention that" | Done | Tests and real run |
| Inspect, edit, pause, delete, export; removed items stop being used | Done | |
| Project rule beats general, newer beats older | Part | Stated to the AI in that order; conflicts are not detected by code |
| Style from approved examples | Part | Save an approved email as an example; later emails get the two closest. No automatic style extraction |
| Task-relevant facts and passages, not the whole résumé | Done | Postgres full-text ranking; résumé passages by word overlap. No embeddings |
| Learn from accept, edit, reject as proposals | Part | Ask Atlas proposes when it infers a preference. Edits to drafts are not compared |
| Typos, shorthand, "him", "this" | Done | Real runs. Two-candidate ambiguity case not tested |
| No invented facts about the user | Part | Prompt rules, plus a check that flags a used fact not found in memory or résumé. A warning, not a block |
| "Never mention" enforced | Done | A draft that breaks a rule fails validation and cannot be approved |
| See what was used | Part | Each draft lists "About them" and "About you". Not a full context dump |

## Research and writing

| Item | State | Note |
|---|---|---|
| Research with sources before drafting | Done | Existing loop |
| Identity, affiliation, email verified on the page | Done | Existing |
| Paper summary checked against the page | Done | New: an unconfirmed summary is withheld from the writer. Word-overlap check, not a reading of the paper |
| Fit explained from real experiences; strong vs weak | Done | Real run |
| Different recipients get different facts; not a name swap | Done | Retrieval test, and a "Not a copy" check on near-identical drafts |
| Follow-ups and replies may be short | Done | |
| One ask, no flattery, no inflated claims | Part | Prompt rules and existing tone checks |
| Chat rewrites keep what was not mentioned | Done | Real run |
| Revision diff | No | Version list only |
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
| Inbox: relevant conversations, unassigned queue | Done | Reply now comes before project assignment |
| Follow-ups: snooze, dismiss | No | |
| Notes, next step | Done | Inline, and from Ask Atlas. No owner or deadline fields, no bulk edit |
| Never claim an action that did not happen | Done | Replies show only what the backend recorded: done, proposed or failed |
| Assistant actions | Done | remember, never mention, project instruction, rewrite one email, rewrite all unsent (asks first), note, next step, pause, start (asks first), new project, draft a reply |
| Assistant: research a person, compare opportunities, set a reminder | No | It answers from stored records; it does not start new web research from chat |
| "What happened", "who hasn't replied", "find the email" | Done | Real run |
| Cross-workspace safety | Done | Every id re-checked against the workspace; test included |

## Simplification

| Item | State | Note |
|---|---|---|
| Per-project chat tab and per-run instruction path removed | Done | Replaced by Ask Atlas and project rules |
| "Attach if useful" option removed | Done | It never attached anything |
| Unused code | Done | `knip` now reports only the two eval scripts and test helpers |
| Historical docs | Done | Moved to `docs/history/`, kept |
| Template overwrite warning, server-side unsaved drafts | No | Unsaved form entries are now keyed to the workspace and cleared at sign-out |

## Broader uses

| Item | State | Note |
|---|---|---|
| One engine for any kind of contact or listing | Part | Prompts no longer assume a university. Real-AI check: recruiter project created from "like this but for recruiters". No full real run for founders, investors or apartments |

## Also found and fixed during the real runs

- With the Codex CLI sign-in on a Mac that has its own MCP servers in `~/.codex/config.toml`, every research step was stopped as a
  security block. Atlas now switches those servers off for its own runs.
- The rewrite pasted the recipient's paper URL into the email. Now forbidden in the writing rules.
- "Outlook is not connected" was a warning on every email. It is now part of the duplicate check's detail.
