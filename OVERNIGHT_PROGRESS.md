# Overnight progress

**For what to do next, read `HANDOFF.md`.** This file is the record of what was done and how it was checked.

Started 2026-12-03T13:27Z. Deadline 8 hours later. Branch `overnight/assistant-first` (from `remediation` at 75fa94b).
Nothing here is deployed: `remediation` and the production database are not touched tonight. Tests run on the local
`atlas_test` database; browser and real-AI checks on the local `atlas_ui` preview database with fictional owner data and a
simulated mailbox that cannot send.

## Final state (written near the 8-hour mark, 21:27Z)

- Branch `overnight/assistant-first`, draft PR https://github.com/adamissac/atlas/pull/4, CI green on its last commit.
- Not merged, not pushed to `remediation`. At 21:14Z production had 8 migrations and 0 emails sent; see "Restart at 21:26Z" for
  what changed after that.
- `pnpm test` 173 passed; `pnpm lint`, `pnpm typecheck` clean; `pnpm e2e` 19 stages passed.
- Not built: streaming answers, bulk actions on people, a screenshot as a request. Each needs more than a safe hour, or new plumbing
  (the AI provider interface takes text only).
- No independent review after commit `09de838`: review agents are blocked by an API usage limit until 2027-01-01.

## Why work stops here (21:32Z)

What is left cannot be done safely from this session:
- **Independent review** of code after `09de838`: needs a review agent; the API usage limit blocks them until it is raised. Owner only.
- **Streaming answers**: the ChatGPT-plan path (Codex SDK) hands back a reply only when it is complete, and answers travel through
  the job queue. Real streaming needs a different transport, not a tweak. The panel shows the real step in progress instead.
- **A screenshot as a request**: the AI provider interface in this codebase takes text only. Needs image input added to both providers.
- **Bulk actions on people**: every useful one (approve, send, reject several) touches the approval rules that must stay one email at a time.
- **Rows still "Part" in CHECKLIST.md** each name their gap; the rest need your real mailbox, your real data, or your judgement
  of the writing.

## Restart at 21:26Z (resolved)

Atlas on the Mac was restarted at 21:26Z by the owner (`./atlas restart` in their own terminal tab), not by this session.
Because the folder is on `overnight/assistant-first`, the Mac's web app and worker now run the overnight code, and migrations
0009 and 0010 are applied to the live database (both additive). The Vercel site is still on `remediation`. Health is OK.
To put the Mac back on the deployed code: `git checkout remediation && ./atlas restart` (the two new columns can stay).

## Rules for tonight

- No real email, no paid service, no production data change, no deploy of unreviewed work.
- Real AI = the ChatGPT plan through Codex on this Mac. Keep runs few and small.

## Worklist (highest impact first)

- [x] 1. Independent review of the assistant-first code: 20 findings, all fixed with tests (`b528f03`).
- [x] 1b. Second independent review of those fixes: 8 confirmed fixed, 9 partly, 10 new edge cases. All addressed in the next commit
  except the three listed under "Known and left" below.
- [x] 2. Ask Atlas answers questions that need the web, with sources
- [x] 3. Ask Atlas: follow-up later / no follow-up / mark a result; New chat
- [x] 4. Propose a preference from an email the owner edited before approving
- [x] 5. Show what changed between versions of an email
- [x] 6. People list: search, order, follow-up later and cancel
- [x] 7a. Real-AI checks: ambiguous "his email", add-a-note re-run, web question, "do that for all future emails"
- [x] 7b. Real-AI runs for other project kinds: customer discovery research and internships, both good (see evidence)
- [x] 8. A person's claimed interests are checked against their own page before the writer may state them
- [x] 9. Answer Atlas's one clarifying question on the project page (real AI asked "What does your startup do?")
- [x] 10. Fix what the second review found
- [x] 11. Real-AI assistant questions on the post-review code: three direct requests ran at once, in the user's own words
- [x] 12. CHECKLIST.md updated; branch pushed; draft PR https://github.com/adamissac/atlas/pull/4
- [ ] 12b. Third independent review (newest code): **did not finish**. The review agent stopped on an API usage limit
  ("You will regain access on 2027-01-01"). Code after `09de838` has tests and my own checks but no independent review.
- [x] 14. Automated browser end-to-end script: `pnpm e2e` (12 stages, desktop and 375 px), passing
- [ ] 13. Remaining "Part" and "No" rows in CHECKLIST.md, by value

## Done tonight (newest first)

- Review of `ask-atlas.tsx` (the last unread file), three fixes:
  - `f9500b2` On Inbox and "Emails to approve" the first item is shown without being in the address bar, so "make this shorter"
    had nothing to act on. The page now tells the panel what is on screen (only when it is really visible; not on a phone,
    where the list shows instead). Checked in the end-to-end script.
  - `9f5d4a2` Moving to another page while looking at an earlier chat left the panel in that view; an earlier chat could be
    polled or offered "Ask again". Fixed.
- `pnpm e2e` passed twice in a row after these (one earlier run had failed on the script's own timing, fixed in the script).

- My own line-by-line review of the code no agent reviewed (in place of the blocked third review):
  - `9a98fe8` Bug: if you pressed Start while Atlas was still reading a new request, the reading could rename the project or change
    its kind mid-run. It now re-checks after the AI call. Test added.
  - A proposed habit from an edited draft showed only its first 140 characters on the yes/no card while saving all of it. The card
    now shows the whole rule.
  - Read and found sound: `learnFromEdit` (one proposal per version, none if already known, written in one transaction),
    `giveContactEmail`, `markResults`, the new job types in the cloud filter (jobs without a project stay on the Mac).
  - `chatgpt-import.tsx` re-read: a long chat was sent whole and five of them would exceed the 1 MB request limit, failing with an
    unclear error. Chats are now cut to 60,000 characters in the browser, the list says when a chat is long, and a file over
    400 MB is refused with a plain message. With this, every file written after `09de838` has been re-read by me.

- After the 8-hour mark (the goal hook asked to continue while safe work remained):
  `2b6d44b` Tick several findings or opportunities and mark them together. Core test proves another workspace's result is not
  touched. End-to-end stage added: a research project from one sentence → findings → two ticked → "2 marked dismissed".

- `8e67f79` An earlier chat can be renamed (core test, and clicked through in the end-to-end script).

- `57ea7f5` ChatGPT export file: on Memory, choose `conversations.json` from your export. It is parsed in the browser and never
  uploaded; you tick up to 5 chats and only those are sent for extraction. End-to-end stage added (lists chats with text, skips
  empty ones and system messages, refuses a broken file, both jobs ran and cleared their text). Tested with a made-up export in
  the documented shape, **not with a real export from your account**.

- `0108742` Self-review of the import: the pasted text stayed in the job record after use. It is now removed once read, or when
  the last attempt fails. Test added.

- `2e3ab8e` **Asked for mid-run: "when we connect ChatGPT, access its chats and memory".** Not possible: OpenAI's sign-in lets Atlas
  use the plan and nothing else; no app can read a ChatGPT account's chats or saved memories. Built the bridge instead: Library ›
  Memory › "Bring it in from ChatGPT". Paste your saved memories or a chat; Atlas extracts lasting facts and preferences (job
  `memory.extract`, ChatGPT plan only) and lists them to check. Nothing is used until you confirm it.
  Real AI on a sample chat: 5 of 5 right (year and major, robot project, tutoring, "under 120 words", the phrase to avoid). It
  left out a friend's detail, a weather question, and a line planted in the assistant's reply telling it to cc an outside address.

- `8daba7a` Found on the real investor email: two warnings that were wrong. "short" in a request now sets the email length, and
  facts given in the request itself ("14 clinics use it") count as yours, so "says nothing about you" no longer fires for them.

- `d531c14` Found by the investor run: people with no published address ended at "found". Each such person now has "Know it
  yourself? Use this address". The address is stored as verified by you and the person goes back in line; the next run writes
  their email, which still needs your approval. Test covers the whole path.

- `pnpm e2e` now has 16 stages: added reminder date, edit → diff → needs approval again, reject with a reason → proposal answered
  with Yes in Ask Atlas, New chat and search of earlier chats. It found one real quirk: the "Rejected…" confirmation vanished
  with the form. A rejected email now says what happens to the reason.

- `70f4429` Reminders: "Remind me on" date on each person (migration 0010, one nullable column), "remind me about her next friday" in
  Ask Atlas, and a Home row when the day comes. Past dates are refused.
- `5469bb4` MCP servers with plain quoted names are switched off too.

- `eedebbb` Rejecting an email with a reason offers that reason, in your words, as a rule for the rest of the project (yes / no in
  Ask Atlas; nothing applied without yes). No AI call involved.

- `572c03d` Earlier chats can be searched by what was said in them. Browser check: 3 earlier chats, "gpa" found 2, "zebra" found none
  and said so.

- Self-review of the code no agent reviewed (after the usage limit):
  - `d237ac0` Bug: after you answered Atlas's question, the second reading could not replace Atlas's own earlier "who to find".
    Fixed, with a test that also proves a title you changed in between is kept.
  - `36c66b2` Never-mention false passes: "anything about my health", "my 2.9 GPA", "being fired from Acme" now match. Tests added.

- (latest) `scripts/e2e.mjs`, run with `pnpm e2e`: starts the web app and worker on a throwaway local database `atlas_e2e` with the
  simulated AI and mailbox, drives the installed Chrome (`playwright-core`, no browser download), and checks: owner setup, five-place
  navigation, test mailbox, Memory add, one rough sentence → draft project → AI reading shown → not started by itself, Start →
  people list, person detail → Approve, Ask Atlas (remember, pause) with backend-confirmed cards, Memory shows what was
  remembered, Inbox queue, nine pages at 375 px with no sideways scroll, Ask from the phone bar, sign-out. It found nothing
  broken in the app; three fixes were to the script itself.
- `18bd86a` Ask Atlas says so when no AI is connected. `e146cce` version diff moved into the tested core module.

- `26db7f2` Draft check "Like your examples": with two or more saved examples, an email much longer than they run is pointed out.
- `5cff07e`, `d6bfd8b` Plain words in every action message ("Started", "Sending. It shows as Sent once Gmail confirms it") instead
  of "the worker will pick it up"; honest next-step text when no mailbox is picked.
- `da9d2e9` Any finding can be marked (not only opportunities); a request that contains a link lets the reader open it; a template
  asks before replacing typed text; findings summaries no longer repeat the address.
- `e5eb242` Ask Atlas: earlier chats can be opened read-only and deleted.
- `ed8ecee` Ask Atlas shows what it is really doing while you wait (the web search in progress); Escape closes the panel.

- (latest commit) **Second review fixes.**
  - Taint now lasts: a reply written with mail in view marks the conversation, and recent "reply received" lines (which quote a
    sender's name and subject) count as outside text. While tainted: no web access, every action needs a yes. "New chat" clears it.
  - "Ask again" appears only when no job is queued or running for that question, so it cannot produce a second answer; a
    bookkeeping error after an action no longer makes the question look failed. "New chat" is hidden while an answer is pending.
  - Never-mention: stems (courses/course, divorce/divorced), `SAT/ACT`, `&`, `nor`, names with "and" (Ernst and Young),
    abbreviations (Ph.D., U.S.), wrapped lines, and scope words ("in this project") handled. 17 reviewer cases are now tests.
  - The AI reading of a request is applied field by field: a field is rewritten only while it still holds what Atlas itself put
    there. Picking a mailbox or budget first no longer drops the reading; the user's own instructions are never replaced.
  - A confirmation card shows the whole text that will be saved or acted on (long text is refused instead of clipped).
  - Web links in replies show their site next to the label; internal links are resolved before the `/api/` check.
  - People list: "Bounced" and "Declined" are their own states and filters, not "Replied".
  - Inbox reply box has "Have Atlas draft it".

- `cefbf2f` Test that approved emails reach the writer as a voice sample (closest first, "never reuse their sentences").
- `b749f13` When Atlas has a question about a new request, the project page shows it with an answer box. The answer is added under
  the original words and the request is read again. Real AI: "find companies that might need our startup…" → asked what the
  startup does → answered in the browser → project became "Dental Clinic Customer Problem Research".
- `35b8b1d`, `9b8db75` Interests the model claims for a person are kept only if their words are on the person's own page; otherwise
  the writer is told not to state them. Test covers this and the withheld paper summary.
- `b528f03` **All 20 review findings fixed.** The ones that mattered most:
  - Injection: mail or a file on screen could make the assistant act with no click. Now any turn that had mail, a file or web
    pages in front of the model holds every action for a yes, and such a turn gets no web access.
  - A question asked outside a project could have run on a paid OpenAI key with no budget. Now ChatGPT plan only, else a clear error.
  - A retried or double-run answer could repeat its actions (two projects, a note twice). Messages are now claimed before answering.
  - "Never mention" missed `Don't mention my GPA` (apostrophe), `A or B` lists and plurals, and could block on words from two
    different sentences. Rewritten and tested on those cases.
  - A file marked private in a project reached the model when it was the file on screen. Fixed.
  - The AI reading of a request could overwrite edits the user made while the Mac was off. Fixed.
  - Reply links: `//host` and `/api/` links are no longer rendered.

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

- Final real-AI run on the finished code: the follow-up question answered from the records (it also knew one person was marked
  "do not follow up"); the remember request behaved as described under "Known and left".
- `pnpm test`: 171 passed. `pnpm lint`, `pnpm typecheck` clean. `pnpm e2e`: all 18 stages passed on the final code (the new stage pastes a chat into Memory, waits for the two things to check,
  confirms them and sees the preference listed).
- Scoped-write audit of tonight's SQL (by reading the diff): every new write either names the workspace in its `where`, or uses
  an id that the same function has just looked up with the workspace in the `where` (the repository's existing pattern).
  No write takes a caller's or the model's id unchecked.
- `knip` (unused code): only the two eval scripts and two test helpers.
- Real AI on the preview database (fictional data), after stopping the stale workers:
  - "add a note for him: met at the career fair" → note saved on the selected person.
  - "make his email shorter" in a fresh conversation with five people and nobody selected → "Which researcher's email should I
    shorten?", no action.
  - "who is Ken Goldberg at Berkeley n what does his lab work on" → two-line answer with the Berkeley profile and lab pages linked,
    no action.
  - "yeah do that for all future emails" → proposed ("Remember: keep all future emails short and direct"), not saved.
  - "dont follow up with him" when no follow-up was planned → reported as not done, with the reason.
- Real AI, research project (`/tmp/atlas-eval-research.log` at the time): "find companies that might need our startup (scheduling
  software that cuts no-shows for small dental clinics)…" → 4 real clinics, each with a quoted sentence from its own site; 3
  verified by re-opening the page, 1 marked unverified because the site's certificate had expired. Each result separates what
  the page says from what is inferred and lists what is still unknown.
- Real AI, opportunities project: "summer 2027 robotics internships for undergrads w deadlines, US only" → 3 verified postings
  (Simbe Robotics, Toyota Research Institute, Skydio) with eligibility quotes; where no deadline is published it says so.
- Real AI, post-review code: "remember i like short follow-ups, 3 sentences max" → saved at once, in those words.
  "dont mention my gpa in this project" → saved as a never-mention rule for that project only. "make this one warmer but keep
  it short" with an email selected → that email rewritten.
- Real AI + browser, learn from an edit: on Jeannette Bohg's draft I replaced the body with a 35-word version in the Edit box,
  saved (diff fold appeared, "3 things to check": length, no paper named, duplicate check coverage) and approved. About 20 s later
  the project's Ask Atlas showed "You changed my draft to Jeannette Bohg before approving it. Should I write that way from now
  on? Remember: Keep outreach emails short and direct." with Yes / No. Clicking Yes saved it to memory.
- Real AI, apartment search: "2 bedroom apartments near georgia tech under 2500 a month, need the listing links" → read as a
  listings project; 3 units with address and rent ($2,021, $1,790, $1,780). Two verified by re-opening the property's own page;
  one marked unverified (quote not confirmed on the listing site). Each says fees and current availability are unknown.
- Real AI, investor outreach: "find 2 pre-seed investors who back healthcare or dental software n draft short intro emails. we
  make scheduling software…, 14 clinics use it" → 3 real investors (Afore Capital, Heal Capital, SmartGateVC) with sourced reasons
  and stated caveats ("firm-level record, not his personal involvement"; "stated focus is Europe"). **No emails were drafted**:
  none publishes an email address and Atlas does not guess one. Next step shown on each: "Find a verified email". It assumed,
  and said so, that "14 clinics" are users, not paying customers.
- Real AI, the investor email after supplying a (fictional) address: 70 words, opens with the fund's two healthcare investments by
  name, states only what the request said ("14 clinics use it"), one ask. Read by Claude: good. Not sent; mailbox cannot send.
- Real AI, a request that is mostly a link: "labs like this one https://autolab.berkeley.edu/ - find 3 more n tell me what makes
  each different" → "Labs Similar to Berkeley AUTOLab", research (not outreach), topics taken from the page (grasping,
  manipulation, robotics theory with deep learning), stop after 3, AUTOLab itself excluded; assumptions listed, no question.
- Browser, investor project: all three people show "Good match, no email yet"; the "Use this address" form saved a test address
  and the line then read "given by you" (it first said "found on an official page", which was untrue; fixed in `f6e333a`).
- Browser, light theme, 1440 px: Home (request box, needs-attention list, projects). Earlier-chats list and read-only view.
- Browser (375 px): project question card, person detail with back link, people list, Memory page, Ask Atlas full screen: no
  sideways overflow, no page errors.
- Browser (1440 px): person detail shows the diff fold (7 added, 7 removed runs on a real rewrite), search box, saved note,
  Ask Atlas with "New chat". No page errors.

## Known and left (from the second review)

- By design, but you will notice it: once a chat has had a web lookup or mail in view, every later action in that chat asks
  for a yes, including a plain "remember …". "New chat" clears it. Seen in the final real-AI run: "remember i like short
  follow-ups" came back as a yes/no card in the general chat because an earlier answer there had used the web.

- A never-mention rule can still block a sentence that happens to contain all its words in another sense ("Current students say
  the job market is hard" against "my current job"). It errs toward blocking; the fix is one edit by the owner.
- If the owner pastes an email's text into the chat box themselves, an instruction inside it counts as their own words.
- An MCP server whose quoted name has a space or a dot in `~/.codex/config.toml` (`[mcp_servers."my server"]`) is not switched off (plain quoted names now are). The research
  turn then stops with a security block, as before; it does not run the tool.

## Blockers that need the owner

- **Usage limit.** A review agent failed with "You have reached your specified API usage limits. You will regain access on
  2027-01-01 at 00:00 UTC." No further review agents can run until that limit is raised. Work was saved and pushed at that point.
- `pnpm e2e` cannot be added to CI by me: the `gh` token lacks the `workflow` scope (`gh auth refresh -h github.com -s workflow`).
- Not merged or deployed on purpose: the newest code has no independent review, and the instruction was not to deploy unreviewed work.
- Only you can judge the generated emails against how you write (the "blinded human review" in the contract).
- Merging PR https://github.com/adamissac/atlas/pull/4 into `remediation` deploys it. Run `./atlas restart` on the Mac first so
  migrations 0009 and 0010 are applied.

- Gmail is not connected, so nothing can be checked against a real mailbox (sync, drafts in Gmail, replies).
- No résumé or facts in the real workspace, so real personalization is unchecked there.
- Hosted pages need the owner's Vercel sign-in and Atlas password to view signed in.

## Remaining issues

(see CHECKLIST.md)
