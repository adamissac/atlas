# Email-first pass — progress (December 7, 2026)

Source: the owner's handoff (`START_CLAUDE_HERE.md`, `EMAIL_FIRST_UX_AUDIT.md`, `DESIGN_GUARDRAILS.md`, private email
examples). Branch `claude/brave-heisenberg-lkm53e`, PR into `remediation`.

How things were checked:
- **Unit**: vitest in `packages/core` against a local Postgres. 286 tests.
- **e2e**: `pnpm e2e`, a real browser on the local `atlas_e2e` database, with simulated AI and a simulated mailbox. All 17
  stages pass.
- **Demo**: `pnpm demo`, a fictional workspace on the local `atlas_demo` database. I drove it with Playwright scripts:
  edit, save, ask for changes, previous/next, approve, Send and Skip. Send went to the simulated mailbox, which cannot send.
- **Screens**: `scripts/screens.mjs`.
  - Before set: `docs/screens/before`. After set: `docs/screens/after`.
  - Both sets cover 1440, 1024 and 390 px, light and dark.
  - 1280 and 768 px were checked for sideways scrolling (none) but not committed.

Not done in this pass:
- No real AI call.
- No real Gmail.
- No real email sent.
- No production change.

## Writing (the owner's style, without a template)

| Item | State | Evidence |
|---|---|---|
| B02: no rigid global rules. The purpose decides the shape. | Done | `emailGuide({kind, purpose})` in `domain/prompt.ts`:<br>• common honesty rules<br>• separate guidance for first emails, follow-ups, replies and intro asks<br>• a purpose guide for each of research_position, discussion, job, networking and other<br>Unit tests. |
| B01: the purpose is typed and inferred. | Part | `email_config.purpose`:<br>• `guessPurpose` sets it from the request<br>• the AI reading can change it, but only while it is still Atlas's own guess<br>Not done: no soft-ask, relationship-stage or audience fields. |
| Paper depth plus the owner's earlier style: background, eagerness, reading papers and attending meetings, a low-pressure ask with an advice fallback, gratitude | Part | It is in the research_position purpose guide, worded as style, not as facts.<br>The private examples are not in any prompt or fixture.<br>Whether real output reads well is unrated (see B18). |
| B03: one signature, from one place | Done | Order: `resolveSignature` takes the project, then the profile, then the sender name.<br>`signOff` removes a sign-off or name the model wrote, then adds the signature once. Replies get "Best,".<br>Used by:<br>• first emails<br>• rewrites<br>• follow-ups<br>• intro asks<br>• chat replies<br>Unit tests. The demo email ends with "Best regards, Sam Rivera" exactly once. |
| B16: follow-ups | Done (Dec 8) | Uses the follow-up guide and the days since sending (40–120 words), and now fits what happened:<br>• **new information:** the user's own confirmed, non-private facts added since the first email are offered ("use at most one, only if it matters"); with nothing new, a short polite nudge<br>• the first email is given as data, "don't repeat it; refer to its ask in a phrase"<br>• **out of office:** the return date is read from the auto-reply (`email/away.ts`, deterministic; unreadable → no guess) and the follow-up moves to two days after it (a week after the auto-reply with no date). The person's row says "Away until Dec 18. Follow-up waits until Dec 20"<br>• **bounce:** no follow-up (the sync already called it off; the scan and the send now check too)<br>• a reply of any kind (a yes, a no, an opt-out) calls it off, as before; checked again right before sending<br>• the project settings say the rule in one line under "Follow up after (days, 0 = never)"<br>Tests: `away.test.ts` (11 phrasings), 3 new cases in `followups.test.ts` (bounce, away until a date, back already with new facts and nothing private in the prompt). Not done: the follow-up's wording hasn't had a real-model check yet (needs the owner's Mac). |

## Sending safety

| Item | State | Evidence |
|---|---|---|
| B10: auto-send | Done (paused) | `autosend.ts` approves and queues nothing. A project that had it on keeps the setting; its emails wait, with a one-time note in Activity. The switch is gone from Instructions. Unit tests; e2e stage "send without asking is paused". |
| B09 / F07: Send is bound to the version and mailbox shown | Done | `sendThisVersion`:<br>• refuses if the email changed since it was shown<br>• refuses if the mailbox is not the one shown<br>• `requestSend` re-checks `expectedVersion`<br>Attachment names are part of the content hash. The worker re-checks the approval.<br>Not done: the sender's address is not in the hash; it is bound by account id instead. |
| B13: honest check state | Done | A missing check is "Not checked yet" and can't be sent. The count says how many checks passed. Problems show above the actions. |
| B08: a rewrite never overwrites a newer edit | Done | Compare-and-swap on the base version. A late rewrite is kept as a suggestion with "Use the rewrite instead". Unit tests, including the conflict case. |
| Skip is bound to the version shown | Done | Unit test. |
| B11 / B12: mailbox coverage, and outbox fencing against Gmail-side edits | Done (Dec 8) | Right before an email goes out, Atlas looks at its own Gmail copies of it:<br>• sent from Gmail already → Atlas records that send and does not send again<br>• changed in Gmail → the email waits (still approved) with "Send that one from Gmail, or delete it there"; the copy is kept<br>• deleted in Gmail → nothing stops the send<br>• a copy in a mailbox that needs reconnecting → waits; nothing is sent blind<br>Send-time duplicate check covers the same mailboxes as when the email was written: a signed-out mailbox makes the email wait ("Couldn't check … Reconnect it, then press Send again"), it no longer fails it. A real duplicate still fails.<br>Duplicate check: an Atlas copy is recognised by the message its Gmail draft holds now, not by thread, so another draft the person starts in the same thread still counts as theirs.<br>Saving the Gmail copy: a copy saved while the email changed is removed again; pressing Save again after an unconfirmed save finds the first copy instead of making a second.<br>Email view: one-line notes for "Gmail copy changed in Gmail", "Gmail didn't confirm the copy", and "Not sent yet: …" (it used to say "Sending…" for a held or paused send).<br>Tests: `mailbox-safety.test.ts` (8; 6 fail on the old code). |

## The email workspace (one editor everywhere)

| Item | State | Evidence |
|---|---|---|
| F05: From, To and Subject; edit in place | Done | `components/email-editor.tsx`, used by Inbox and the project person page.<br>• The subject and body are edited directly, with no folds.<br>• Save appears only when the text changed.<br>• While there are unsaved edits, Send is replaced by Save, so what is sent is always the saved version on screen.<br>• A newer version that arrives mid-edit never overwrites the edit, and saving it is refused.<br>• Leaving the page with unsaved text warns. |
| F05: ask for changes | Done | An always-visible box. "Atlas is rewriting…" shows while the job runs; the page refreshes itself until the new version is there. Demo walkthrough; e2e. |
| F06: one primary action | Done | **Send…** opens a confirmation listing From, To, Subject and attachments.<br>Secondary actions: Approve for later, Save to Gmail drafts, Skip (with an optional reason).<br>No key sends. |
| F04: previous/next and auto-advance | Done | "2 of 5" with arrows, plus j/k.<br>After Send, Approve or Skip, the next email opens.<br>The list order stays put while you review.<br>Demo walkthrough: advanced after Approve, Send and Skip. |
| Sticky action bar | Done | Sticky at the bottom (above the phone bar on phones). |
| Ask Atlas no longer squeezes the email | Done | The review list collapses based on the content width, not the window width. With Ask Atlas open at 1440 px, the email gets the full column, with previous/next. Screenshot `review-with-ask-1440-*.png`. |
| Phones | Done | The first email opens directly; the list is one tap away. The subject wraps. No sideways scrolling at 390 px. |
| Sources, history | Done | "Why this person" is open by default. "Every check" and "Version history" (diff plus earlier versions) are folded. |
| Bug found: browsers post line breaks as `\r\n` | Fixed | A saved email differed from what was typed, so the editor stayed "edited". The server now normalizes line breaks. |
| Attachments: change from the editor | No | Shown and openable, but not changeable here. |
| Undo to an earlier version in one click | No | Earlier versions are readable; restoring one means copying it. |

## Project, Home, Ask Atlas

| Item | State | Evidence |
|---|---|---|
| F01: the project overview leads with outcomes | Done | Order:<br>1. the next step, with a primary "Review emails"<br>2. counts: ready, sent, replied, people found<br>3. "N people you had already emailed were left out"<br>4. "Ready for you" (up to 6, each opening the editor)<br>5. "Latest replies"<br>"What Atlas understood" is folded, and open only while new or asking a question. Activity is folded. |
| F02: one activity surface | Part | The separate Activity column is gone; it is folded at the bottom. The one-line run summary in the next-step card stays. |
| F08: counts | Part (replies done Dec 8) | "Ready for your OK" includes approved-but-unsent emails.<br>Replies: an auto-reply or a bounce is never a reply. Fixed in the project's Replied count and "who answered" list, the project list, and Inbox's Replies filter. A person's standing uses their latest real answer, so a real reply followed by an out-of-office note still reads "Replied", and a bounce reads "Bounced" only when nothing real came back. Tests: 3 cases in `followups.test.ts` (all fail on the old code).<br>Not done: the full canonical stage model (separate flags for verified match, no published address, needs correction, and so on). |
| F11: Home | Part | "No résumé yet" no longer shows when a résumé file or confirmed experience exists, and the wording is softer. |
| F13: natural edits in chat | Done | "make it nicer n keep the question, add that im happy to read papers, dont mention my GPA" becomes a rewrite of that exact version. A "dont mention" said in passing is kept even if the model's paraphrase dropped it, and the rewrite is checked against it ("Never mention"). Unit and integration tests. |
| B15: standalone email and replies without a project | Done (owner approved the migration, Dec 8) | Migration `0024_standalone_email.sql`:<br>• `email_drafts.project_id` can be empty (`sent_messages` already allowed it; `outbox_jobs` has no project column)<br>• each draft can carry its own mailbox, `account_id`<br>• a new kind `direct`: a one-off email the owner asked for by name<br>• a check keeps outreach inside projects: only `reply` and `direct` may have no project<br>Behaviour:<br>• Inbox: reply to any conversation; no "pick a project first"<br>• Ask Atlas: "reply…" in a conversation with no project, and the new `write_email` ("write a thank-you to my TA sam@…")<br>• the address must be one the user typed or one already in their records, never one the model made up<br>• the Home box sends "email my…" / "write my…" to Ask Atlas, not into a new project<br>• rewrites ("Ask for changes") work without a project, on the ChatGPT plan only (no paid AI outside a project)<br>Rules kept:<br>• exact-version approval<br>• the outbox<br>• a reply goes from its conversation's mailbox<br>• do-not-contact and pause<br>• a separate daily cap of 25 for emails outside a project<br>Not changed: the one-initial-per-recipient guard (outreach only).<br>Bug found and fixed: a Home-box request didn't appear in an already-open Ask Atlas panel.<br>Tests: `standalone.test.ts` (7), routing cases, e2e stage (typed on Home, reviewed as "No project", sent to the simulated mailbox). The migration was applied to a copy of a 0023 database with data, twice (it is idempotent). |
| F03: freshness | Done (Dec 8) | One change mark for the workspace (`changeMark`, `/api/changes`): a fingerprint of the latest event, email, send, project, person, job, run, message, notification and mail check. Every page polls it from the layout (`LiveRefresh`) and re-reads itself only when it moved, so the counts, rows and sidebar on a page come from the same moment. Compared for equality, never by clock.<br>• never re-renders while you're typing: a field holding text (or typed in a moment ago) holds the update until you leave it, then it lands; an empty box that focused itself doesn't count<br>• paused while the tab is hidden, checked at once when it's shown again; slows to every 30 s when nothing happens; faster while something short runs (the old `AutoRefresh` is now only that pace hint)<br>• the live activity feed nudges a check when a new line arrives, so feed and counts don't disagree<br>• two tabs both catch up<br>• if the server can't be reached: "Not updated since 10:42 · Try now"<br>Tests: `freshness.test.ts` (the mark moves for each kind of change, not for debug lines or another workspace); e2e stage (a change made elsewhere appears without reloading in two tabs, waits while typing, typed text kept). |
| F09: people list | Part (Dec 8) | A person's row and page now follow the email in play: a follow-up or reply waiting for your OK shows as "Follow-up needs your OK" and is the email shown on their page (the first email moves into the timeline).<br>"Your emails with them": every email with the person, oldest first (sent and received, any project or none, emails sent from Atlas that the mailbox hasn't shown yet, and emails not sent yet), each opening in Inbox or Approvals. With a link to all mail with them in Gmail.<br>"Already in touch" now says so and links to that history instead of ending there.<br>The list shows 100 people at a time ("Show 100 more").<br>Tests: 2 cases in `followups.test.ts`, e2e stage on a person with a reply.<br>Not done: filtering and paging in the database (the list is still read whole and filtered in memory, see B20); more than the first publication. |
| F10: Inbox | Part (Dec 8) | Four views: **Needs you** (opens here when anything does), **Drafts** (a reply waiting for your OK), **Waiting on them** (you wrote last; not bounced, not done), **All**. The narrower lists (Unread, Replies, Good news, No project, Needs a look) are one pick away in "Show", next to search and project.<br>Each row says independently whether it needs your answer, has a reply waiting for your OK, needs a look, and its projects (or none); unread stays bold.<br>A conversation's label and "Good news" use the latest real answer, never an auto-reply or bounce after it.<br>No more cap at 200: 100 at a time, "Show 100 more".<br>In a conversation: which mailbox it's in, "Open in Gmail", and **Tomorrow / Next week**: out of your list now, back as a reminder on Home that day, or at once if they write.<br>Reply without a project, mark done, the full thread and inline reply were already there.<br>Tests: 1 case in `followups.test.ts`, e2e stage (opens on Needs you, Next week takes it out and leaves a reminder, the narrower lists are in Show).<br>Not done: a separate unread count in the sidebar. |
| F12 (resizable panel), F14–F17 | No / Part | Not in this pass, except where noted above. |

## Quality

| Item | State | Evidence |
|---|---|---|
| B18: eval suite | Part | `pnpm eval:email` (`scripts/eval-email-quality.mts`):<br>• 10 fictional cases: research position with a paper; a messy edit with "dont mention my GPA"; a paper discussion only; a recruiter; an intro ask; a follow-up; a meeting yes; a thank-you; an extension request; a lab with no paper<br>• the same guidance and sign-off as the app<br>• mechanical checks (`domain/email-rubric.ts`, unit-tested): one signature, one sign-off, length, filler, names the work, asks a question, an ask that fits the purpose, an advice fallback, no forced paper, no invented numbers, leaves out what was excluded<br>• a blind 1–5 rating sheet<br>The simulated writer only checks the plumbing (4 checks fail on its canned text, as they should). |
| Real-model run of the eval | **Blocked** | Needs the ChatGPT plan on the owner's Mac (`EVAL_PROVIDER=codex_local pnpm eval:email`) or an API key with explicit paid consent. Not run. |
| B14: human quality review | **Blocked** | Needs the owner to rate the sheet. No email has been rated by the owner. |

## For the owner

- To use the new writing on the Mac, the worker must update. It does this by itself when GitHub is newer; or run `./atlas restart`.
- Migration 0024 (standalone email) is additive; code from before it works against it unchanged. The Mac's database gets it from `./atlas update` (which backs up first) or `./atlas restart`. The Supabase database is still empty at 0011 (checked Dec 8): `./atlas cloud` brings it to 0024 when the data moves.
- To judge the writing, run `EVAL_PROVIDER=codex_local pnpm eval:email` on the Mac, then fill in the ratings in `docs/eval/email-quality.md`.
