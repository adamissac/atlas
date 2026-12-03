# Overnight progress

Started 2026-12-03T13:27Z. Deadline 8 hours later. Branch `overnight/assistant-first` (from `remediation` at 75fa94b).
Nothing here is deployed: `remediation` and the production database are not touched tonight. Tests run on the local
`atlas_test` database; browser and real-AI checks on the local `atlas_ui` preview database with fictional owner data and a
simulated mailbox that cannot send.

## Rules for tonight

- No real email, no paid service, no production data change, no deploy of unreviewed work.
- Real AI = the ChatGPT plan through Codex on this Mac. Keep runs few and small.

## Worklist (highest impact first)

- [ ] 1. Independent review of the assistant-first code (security, correctness); fix findings
- [ ] 2. Ask Atlas: answer questions that need the web (research a person or company), with sources
- [ ] 3. Ask Atlas: more actions (mark a result, skip a person, snooze a follow-up), fresh conversation
- [ ] 4. Learn a preference from an email the owner edited before approving (proposed, never automatic)
- [ ] 5. Show what changed between versions of an email
- [ ] 6. Tracker: search, sort, follow-up snooze and dismiss
- [ ] 7. Real-AI checks: ambiguous "him/this", add-a-note re-run, a founder research run, an opportunities run
- [ ] 8. Browser checks of every changed page, desktop and phone
- [ ] 9. Remaining audit findings from PRODUCT_CONTRACT.md (see CHECKLIST.md "Part" and "No" rows)

## Done tonight

(nothing yet)

## Test evidence

(none yet)

## Blockers that need the owner

- Gmail is not connected, so nothing can be checked against a real mailbox (sync, drafts in Gmail, replies).
- No résumé or facts in the real workspace, so real personalization is unchecked there.
- Hosted pages need the owner's Vercel sign-in and Atlas password to view signed in.

## Remaining issues

(see CHECKLIST.md)
