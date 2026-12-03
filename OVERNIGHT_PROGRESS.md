# Overnight progress

Started 2026-12-03T13:27Z. Deadline 8 hours later. Branch `overnight/assistant-first` (from `remediation` at 75fa94b).
Nothing here is deployed: `remediation` and the production database are not touched tonight. Tests run on the local
`atlas_test` database; browser and real-AI checks on the local `atlas_ui` preview database with fictional owner data and a
simulated mailbox that cannot send.

## Rules for tonight

- No real email, no paid service, no production data change, no deploy of unreviewed work.
- Real AI = the ChatGPT plan through Codex on this Mac. Keep runs few and small.

## Worklist (highest impact first)

- [ ] 1. Independent review of the assistant-first code (security, correctness); fix findings — review running
- [x] 2. Ask Atlas answers questions that need the web, with sources
- [x] 3. Ask Atlas: follow-up later / no follow-up / mark a result; New chat
- [x] 4. Propose a preference from an email the owner edited before approving
- [x] 5. Show what changed between versions of an email
- [x] 6. People list: search, order, follow-up later and cancel
- [x] 7a. Real-AI checks: ambiguous "his email", add-a-note re-run, web question, "do that for all future emails"
- [ ] 7b. Real-AI runs for other project kinds (a research run, an opportunities run)
- [ ] 8. Check that what a profile says a person works on is really on their page before the writer may use it
- [ ] 9. Browser pass over every changed page, desktop and phone, after the review fixes
- [ ] 10. Remaining "Part" and "No" rows in CHECKLIST.md

## Done tonight (newest first)

- `0bda0b3` Ask Atlas: web source links open in a new tab; generic words ("email", "shorter") no longer drive the record
  search (they made it ask about people from another project); pronouns stay inside the current project.
- `0add3d6` Ask Atlas can look things up on the web and cites pages. New actions: follow up later, no follow-up, mark a result.
  Safety: anything to remember is saved at once only if the user's own message contains it; otherwise it is proposed. After a
  turn in which the model read web pages, every action waits for a yes.
- `9c15189` People list has search and ordering; follow-up "Later (1 week)" and "Don't follow up" on each person; "New chat" in
  Ask Atlas (earlier messages kept, hidden, no longer sent to the model; migration 0009); Home rows for pending answers open the
  right conversation.
- `4f…` (commit "Propose a preference from an edited draft…") When the owner rewrites an AI draft and approves it, Atlas asks whether
  to remember the habit (job `draft.learn`; a proposal, never automatic). Draft review shows a word-level diff against the
  previous version. The owner's own edits and replies are now checked against their never-mention rules too.

## Found while testing tonight

- Five preview workers from earlier runs were still alive and answering with old code (killing the shell wrapper left the node
  process running). They are stopped; the preview worker is now started with `exec` so one kill ends it. The production worker
  (pid in `.atlas/run/worker.pid`) was never touched.

## Test evidence

- `pnpm test`: 147 passed (26 in `assistant.test.ts`). `pnpm lint`, `pnpm typecheck` clean. Last run after `0bda0b3`.
- Real AI on the preview database (fictional data), after stopping the stale workers:
  - "add a note for him: met at the career fair" → note saved on the selected person.
  - "make his email shorter" in a fresh conversation with five people and nobody selected → "Which researcher's email should I
    shorten?", no action.
  - "who is Ken Goldberg at Berkeley n what does his lab work on" → two-line answer with the Berkeley profile and lab pages linked,
    no action.
  - "yeah do that for all future emails" → proposed ("Remember: keep all future emails short and direct"), not saved.
  - "dont follow up with him" when no follow-up was planned → reported as not done, with the reason.
- Browser (1440 px): person detail shows the diff fold (7 added, 7 removed runs on a real rewrite), search box, saved note,
  Ask Atlas with "New chat". No page errors.

## Blockers that need the owner

- Gmail is not connected, so nothing can be checked against a real mailbox (sync, drafts in Gmail, replies).
- No résumé or facts in the real workspace, so real personalization is unchecked there.
- Hosted pages need the owner's Vercel sign-in and Atlas password to view signed in.

## Remaining issues

(see CHECKLIST.md)
