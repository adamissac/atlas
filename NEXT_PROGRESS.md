# NEXT_PROGRESS — work on NEXT_PRODUCT_AUDIT.md

Spec: `NEXT_PRODUCT_AUDIT.md` (branch `audit/proactive-workspace`, PR #6). Started 2026-12-06 in a cloud session.
Baseline: `remediation` after PR #5 (intros, insight, brief), #7 (send without asking), #8 (bounce fix).

Evidence kinds: **code** (implemented), **unit** (vitest on a local test database, simulated AI), **e2e** (browser run against
a local database, simulated AI and mailbox), **real AI** (a real model call), **real mail** (owner's Gmail), **human** (owner
judged the output). Nothing here was checked on real mail or by the owner unless it says so.

| # | Finding | Status | What was done | Evidence | Still open |
|---|---|---|---|---|---|
| 1 | "Attach my resume" must attach it | Done | `wantsResumeAttached` (attach vs. read vs. "don't attach"), AI reading field `attach_resume`; the newest résumé (or one uploaded with the request) becomes a required attachment; a résumé uploaded later fills a project that asked before there was one; project page and chat say which file | unit `next.test.ts` P0-1 (5) | real résumé + Gmail draft (owner) |
| 2 | Goal = what was asked for | Done | `countDelivered`: an email-writing project is done when N people have a checked email (pending, approved or sent; not rejected); qualified people with no email no longer count and are drained, not capped out; step limit / nothing-left stops say "X of N" with reasons (no published email, already contacted, needs your check) and leave the project paused, never "completed" | unit `goal-loop.test.ts` P0-2 (2), `workflows.test.ts` | |
| 3 | Start races the reading | Done | `requestStart`: while the reading is pending, Start is saved (`start_when_ready`) and work begins right after it, under a row lock both sides take; "…and start" in the request starts by itself; an open question waits for the answer; Start after the reading = go with the best guess | unit `next.test.ts` P0-3 (5) | |
