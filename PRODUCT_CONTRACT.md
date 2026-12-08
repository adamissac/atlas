# Atlas product contract — assistant first

Baseline reviewed: remediation at be6a6f2785f49899887d46d9266f8a176287811a. CI run 47104382074 succeeded (9 files, 119 tests, build/lint/typecheck). This is a product and source review, not a live browser or account test. This branch is a draft implementation pass; do not deploy before its own CI and browser acceptance tests.

## Direction

Atlas is a persistent AI workspace that turns a human goal into organized, verifiable work. It is not a CRM, an integration dashboard, a prompt-engineering tool, or a clone of ChatGPT. The user can speak naturally, give fragments, ask follow-ups, and correct the assistant while it carries out projects and keeps evidence, drafts, correspondence, tasks and status organized. Keep the current authorized deployment and data intact; no further infrastructure rearchitecture is part of this product pass. Support a future multi-user release by preserving strict workspace scope, but the current repository explicitly documents single-owner mode.

Core product loop: describe goal → understand context and plan → research → verify → produce work → user reviews consequential actions → track results → learn from corrections → continue within limits. Every feature must improve this loop or stay out of the default UI.

## Current audit findings

| Priority | File / evidence | Required outcome |
|---|---|---|
| P0 | project-form.tsx:298-309, actions.ts:79-87 | Title, objective, target, master prompt, attachment and mailbox required even for Save. First patch allows incomplete drafts, objective or prompt as brief, title fallback, optional attachments; start retains readiness checks. Next implement actual AI brief compiler and save/clarify flow. |
| P0 | handlers.ts:93-115 | Chat sees last 20 messages and last 30 people only; no actual email bodies, relevant replies, results, or general workspace query. Add scoped context retrieval, typed actions, conversation state and clear errors; no broad mailbox dump. |
| P0 | project/[id]/page.tsx:330 and handlers.ts:108 | UI filters new while backend inserts pending_answer, hiding permanent changes. Patch accepts both statuses; add idempotent confirmation with state guard and tests. |
| P0 | goal-loop.ts:190-191, 225, 263-280, 380-384 | Temporary instructions selected inside discovery, and filtered by run creation date. Instructions before start can be missed; existing candidate batches can miss new instructions. Apply to all relevant future operations, including writer/regen/follow-up, persist scope and exact revision, clearly distinguish future only vs revise selected drafts. |
| P0 | goal-loop.ts:323, 367-383; verify.ts:229-245 | Paper title/author verification does not establish the correctness of an AI-written summary, yet the summary is included in verified recipient context. Store extracted abstract/evidence and verify each specific claim. Same for role, eligibility, research interests. |
| P0 | drafts.ts:19-84; schemas.ts:127-135; goal-loop.ts:392-402 | Heuristic tone, title substring and length checks do not ensure personalized or accurate prose. Model's profile_facts_used is not checked or persisted by generation. Add structured sentence/claim provenance with factuality checks, relationship-aware relevance, similarity checks and human review. |
| P1 | profile.ts:26-36,54-95 | Profile facts and deterministic resume text parser exist, but no feedback-derived memory, few-shot writing preferences or semantic retrieval. Build editable source-backed memory, corrections, exclusions, retrieval and scope; do not infer unsupported achievements. |
| P1 | prompt.ts:20-21,55-62 | Fixed 12k chars/doc and 30k total truncation can drop crucial details. Use relevant passages, exact version and provenance; distinguish attachment-only/context-only/both/private. |
| P1 | documents.ts:146-163; goal-loop.ts:383,400 | Optional attachment label exists but generation attaches only required files; either implement selection with clear policy and actual bytes or remove misleading option. Do not automatically attach resume to non-outreach research. |
| P1 | project-form.tsx:70-73 | Browser localStorage key not scoped to owner/installation; sensitive unsaved prompts can persist across logout. Use private server drafts or scoped storage, explicit clear, no cross-account inheritance. Template selection overwrites existing objective/prompt/targets without a diff. |
| P1 | project/[id]/page.tsx:15,57-78 | 7 project tabs for outreach; global contacts/approvals/inbox duplicate project data. Consolidate into overview, unified results/tracker, instructions, with contextual detail drawer. Keep canonical records and existing useful deep links. |
| P1 | tracker.ts:4-13,27,41 | Default 28 export columns are excessive for daily view; Gmail thread link uses /u/0 and inbound classification not joined on account. Show actual account, scope thread joins, use compact table and optional columns; exports may keep details. |
| P1 | overview page:59-81 | Home metrics and project subtext are outreach-centric even for research/opportunities. Show next actions, project-type counts, last meaningful result, actionable blockers, not vanity counters. |
| P1 | handler answerChat:93-115; queue | Chat response only after worker handles job; failure may leave user message new. Add request IDs/idempotency, progress, explicit failed/retry/paused states, pagination, no hidden retry duplicates. Chat must not claim mutation without tool result. |
| P1 | project page:354-358 | User must choose Ask a question vs Tell it what to do. Infer conversational intent; safe reads/drafts can execute; meaningful changes show proposed diff and confirmation. |
| P1 | actions.ts:177-188 | Every confirmed change appends prompt text, conflicts accumulate. Use versioned structured instruction patch with preview, replace superseded rules, repeat-confirm idempotency. |
| P1 | drafts.ts:55-59 | Hard 30-word floor can reject legitimate brief follow-ups. Make rules appropriate to message type and user instructions, preserving required factual/recipient checks. |
| P1 | goal-loop.ts:150,267 | Qualified count is not draft count or success outcome; stop/continue should follow user-defined goal and distinguish verified/drafted/replied, no pretending to have obtained replies. |
| P2 | shell.tsx, settings, integrations | Sidebar improved to 7 destinations, but technical status and connection explanations dominate. Move diagnostics into collapsed Settings; show one connection alert only if it blocks work. |
| P2 | README.md, HOSTED.md, CLAUDE.md, STATUS.md, HANDOFF.md, AUDIT.md, RELEASE_AUDIT.md, REMEDIATION.md | Multiple contradictory/historical docs. Keep canonical product contract, concise README, setup, architecture/security, current status; archive historical audit records privately, do not discard valuable evidence or rewrite history. |
| P2 | latest CI | 119 tests genuinely passed but mostly engine/adapter tests. No independent UX quality evaluation, browser side-panel test, multi-user release test or real end-to-end personalized email review by this audit. Add tests below. |

## Interface contract (P0)

- [ ] Home: central natural-language request composer; recent work and Needs you list (replies, drafts, deadlines, genuine blockers).
- [ ] Main navigation: Home, Projects, Inbox, Library, Settings. Approvals as Inbox tab and Home queue, not separate parallel source; preserve convenient direct link.
- [ ] Library: people/relationships, files, saved examples and memory, each accessible in context. If testing shows frequent Contacts use, retain shortcut; no duplication of storage.
- [ ] New project accepts one sentence, notes, pasted text, URL, screenshot or file; no mandatory redundant title/objective/prompt/criteria fields.
- [ ] Optional brief fields remain editable, but Atlas infers missing low-risk values and shows a plain-language understanding preview.
- [ ] Save incomplete without connections/files; require readiness only when running a relevant action. Blank named draft cannot run until goal exists.
- [ ] Generate meaningful title, infer project type, draft plan and targets; only ask a question if important ambiguity remains. Keep raw text and derived plan separate.
- [ ] Chat panel on every authenticated screen, keyboard shortcut, desktop resize/collapse, phone full screen, persisted conversation and selected context.
- [ ] First pass in this branch: project-scoped Ask Atlas side panel shares the existing message store and action; no claim of global assistant or automatic ChatGPT history transfer.
- [ ] Full assistant eventually supports general chat before projects exist, scoped project/selected row/email/file/whole-workspace context, clear user-visible context and opt-in cross-project retrieval.
- [ ] Stream text when provider supports it, show queued/running/blocked state when not; stop/retry and no fake typing or fabricated progress.
- [ ] Chat history list, search, rename/archive/delete, references to actual records, sources, copy, edit and regenerate.
- [ ] One natural language interface for asking, editing, planning, and authorized actions; no manual intent dropdown.
- [ ] Project header: title, goal, status, Start/Pause/Resume, last result and one next action.
- [ ] Project tabs: Overview, Results (tracker), Instructions; relevant mail and detail drawer inside results, global inbox remains.
- [ ] Filters/sorting/search, selection, compact rows, optional spreadsheet columns, keyboard navigation, stable URLs, mobile layout.
- [ ] Display real status and counts; no filler graphs, vanity stats or duplicate notices.

## Memory and personalization contract (P0)

- [ ] Editable personal memory: education, work, experience, skills, projects, interests, preferences, links, signatures and facts not to mention.
- [ ] Distinguish fact, preference, example, instruction, assumption, project-specific context.
- [ ] Store source/version/date/confidence, confirmed/unconfirmed, allowed scope and last correction.
- [ ] Import selected resume/CV/docs, paste notes, optionally import user-selected conversation exports or example emails. No automatic access to personal ChatGPT memory/history via Sign in with ChatGPT.
- [ ] Let user choose what becomes memory; review and correct extracted facts; no unrelated personal data import or raw secrets.
- [ ] "Remember this", "for this project only", "this email only", "don't mention that again"; clarify scope when material.
- [ ] User can inspect, edit, disable, delete and export memory, see what context was used, and remove old facts from future retrieval.
- [ ] Current user correction beats older memory, project constraints beat global preferences for that project; higher-priority safety rules always enforced.
- [ ] Extract general style preferences from explicit feedback and approved examples, not just adjectives: concise, humble, naturally phrased, specific, warm, avoid generic flattery, no stock intro/outro.
- [ ] Retrieve task-relevant experiences and examples, not entire resume/history; rank current facts; do not misattribute accomplishments.
- [ ] Learn from accept/edit/reject only as proposed preferences or explicitly authorized updates; never automatically treat draft claims as facts.
- [ ] Compare original and approved email edits and ask whether a recurring preference should be remembered.
- [ ] Save reusable "research inquiry", "follow-up", "internship", "customer interview" recipes, not rigid mass-mail templates.
- [ ] Support natural typos and shorthand, context-linked pronouns ("him", "that lab"), partial corrections and unfinished requests; never demand perfect prompt engineering.
- [ ] Test ambiguous referents: resolve unique selection; ask one concise question if multiple materially different targets.
- [ ] No invented degree/year/skills/experience, no claiming the user read papers they did not read, no guessing availability or published email.
- [ ] Do not rely on ChatGPT conversation or a massive system prompt as database; retrieve relevant scoped facts on demand.
- [ ] Pin exact context/document versions for reproducibility; explain why specific fact used.

## Research and writing contract (P0)

- [ ] Research a person/company/opportunity before drafting; actual official sources with dates, evidence excerpts and citations.
- [ ] Verify full identity, affiliation, professional email, opportunity status, author/title and the particular research claim; unknown stays unknown.
- [ ] Paper summaries from accessible abstracts/relevant sections; never pretend full text read if unavailable.
- [ ] Explain meaningful fit with one or two real user experiences; separate evidence from interpretation.
- [ ] Select relevant facts by recipient, not all resume bullets; no superficial name swap.
- [ ] Strong vs weak match with concrete reasons; allow "skip" if no meaningful connection.
- [ ] Prior conversation retrieval: check all authorized relevant mail, use actual thread and context; identify existing relationship rather than cold-email again.
- [ ] Distinguish first contact, warm introduction, reply, thank-you, follow-up, referral; respect prior replies/declines/opt-outs.
- [ ] Subject lines specific, natural, accurate; tone and length adapt to context (short follow-ups permitted).
- [ ] Read source-backed recipient facts and current user preferences before writing. Verify each factual claim against stored evidence/profile.
- [ ] One clear ask; polite without excessive praise, desperation or inflated qualifications.
- [ ] Attach files only as requested; correct filename/bytes/version; don't mention attachment absent.
- [ ] Preview From/To/Subject/body/attachments, relevant sources and rationale in compact drawer; edit any allowed field with validation.
- [ ] Chat rewrite requests: shorter, nicer, less formal, remove phrase, add experience, preserve unchanged content and citations internally.
- [ ] Show revision diff and version history; approve exact version, explicit sender binding; edits revoke prior approval.
- [ ] Similarity check across recent drafts; flag near-identical outreach, not force unnatural synonyms.
- [ ] Use verified claims, not model confidence as proof; show why candidate qualified or not.
- [ ] Stop when sufficient high-quality results reached or no more verified leads, not maximize volume.
- [ ] Preserve send approvals, suppression, duplicate prevention, account checks, ambiguous-send reconciliation; no unrestricted bulk unsolicited send.
- [ ] Test with synthetic fixtures and limited draft-only real account test; no unsolicited test send.

## Tracking and assistant actions (P0/P1)

- [ ] Single canonical tracker per project; compact columns default: Name/item, fit, status, last contact/update, next action. Details/extra columns expandable.
- [ ] Contacts and project results link to actual drafts/replies/source evidence, not copies of same data.
- [ ] Filter by pending review, awaiting reply, responded, follow-up due, declined, bounced, completed.
- [ ] Search globally and within project, by name/org/subject/date/status, with source-backed answer.
- [ ] Inbox shows relevant conversations only; project filters, unassigned queue, actual sender, thread history.
- [ ] Separate "Needs me" from "Waiting on someone" from "Working"; one action queue.
- [ ] Reply drafting uses full relevant thread and current instructions; allow human edit and approval.
- [ ] Follow-ups with dates and reasons, no follow-up when already replied/declined/bounced; snooze/dismiss.
- [ ] Mark next action, note, owner, deadline; allow inline edit and bulk non-external organization (tags/archive selected).
- [ ] Never claim external action completed unless confirmed; accurate counts for found/verified/drafted/sent/replied.
- [ ] CSV/XLSX export, useful copy/download, optional formatted brief; no parallel spreadsheet source of truth.
- [ ] Chat controlled tools: read projects/results/drafts/thread/profile, search sources, create draft project, propose instruction update, regenerate selected draft, add note, set reminder, mark status, pause/resume with authorization. Server validates workspace and record IDs; high-impact operations confirm.
- [ ] Chat can answer "what happened since yesterday", "who hasn't replied", "which are best and why", "find the email I sent", "what did I ask you to do", without re-entering context.
- [ ] Chat can propose new work from current record and update UI after real success; never simply says "done" without persisted change.
- [ ] Scope feedback to selected email/project/future global memory, handle old pending work explicitly.
- [ ] Background work checkpoints, user-readable activity, resume after interruptions, no duplicate actions, real provider/budget limit status. Do not imply unlimited execution.

## Expansion without feature bloat (P1/P2)

Reuse a small number of primitives: goal, context, source-backed result, relationship, communication, decision, next action, reminder and artifact. The three existing workflows (research, opportunities, outreach) are useful; evolve them into composable tasks rather than separate applications.

- Student research: faculty fit, papers, contact drafts, replies.
- Job/internship search: verified postings, eligibility/deadlines, tailored application drafts, status and follow-up.
- Founder customer discovery: target users, interview requests, notes, pain-point evidence, synthesis.
- Founder fundraising: investor thesis fit, portfolio/conflicts, intro path, personalized pitch, follow-up status.
- Investor deal sourcing: startup thesis fit, primary evidence, watchlist, meeting prep, diligence brief, unknowns; no automated investment decision.
- Partnerships: partner list, relationship history, mutual fit, proposed intro, next step.
- Company competitive intelligence: product changes, evidence, periodic digest, alerts only for meaningful changes.
- Small business: vendor comparisons, quote/request tracker, customer follow-ups, recurring renewals; avoid a full CRM/accounting suite.
- Everyday: scholarship/house search, travel comparison, event planning, local service quotes, purchase comparison, personal admin, appointment follow-up and reminders. No unnecessary email access for research-only projects.
- Add templates only when a user has repeatable needs; template inputs remain editable and share same UI/engine.
- Support tables and report briefs as results; add monitoring/diff only after persistent tasks are dependable.
- Start with one wedge (high-quality relationship/opportunity research + follow-through). Validate real repeat usage and willingness to pay before expanding.

## Atlas 2.0: two products on Atlas's own models (added 2026-12-08)

- **Outreach** is the existing research-and-email product, unchanged in its promises.
- **Tasks** does work in a browser for the owner: applications, registrations, portal forms, record updates, downloads.
  The owner says what to do and gives a link (or several). Atlas prepares; it never submits, pays, deletes, uploads or
  certifies without the owner's OK for exactly what is shown, and never types a password or code.
- **The result is what the site shows**, never what a model says: a confirmation read from the page, a file that
  arrived, or values read back from the form. When Atlas cannot tell, it says "not sure" and does not retry.
- **Atlas's own models** (pinned open weights on Atlas's own service) are a first-class choice in Settings ›
  Intelligence. ChatGPT stays optional. The choice is never changed for the owner, and a model that cannot do a step
  says so.
- **Only confirmed facts go into forms.** A missing required answer is a question to the owner, not a guess.
- Navigation: Home, Outreach, Tasks, Inbox, Library, Settings.

## Explicit non-goals and cleanup

- No new integration marketplace, enterprise admin dashboard, CRM cloning, drag-and-drop workflow builder, multi-agent zoo, unnecessary provider selection/model controls on every page, fake live metrics, separate analytics, raw logs in main UI, giant onboarding wizard, required master prompt, compulsory attachments, duplicate people/email/ research tables, rigid templates, infinite agent loops, full mailbox copies, automatic sending at scale, paid API fallback, speculative claims of external approval, or unnecessary UI animation.
- Keep one canonical README + product contract, archive historical audits in private docs; do not expose private test reports publicly.
- Keep security controls, exact-version approval, dedupe, outbox, queue, leases, checkpoints, storage integrity, migrations, tests, error handling. These are not visual bloat.
- Before removing routes/components/dependencies, measure references/imports/usage, verify working replacements and deep links, then remove confirmed dead code. Do not drop live data or delete personal state.
- Reuse existing Next.js components and queue; do not add another database/agent framework just for chat. Evaluate official ChatKit only if helpful; custom drawer is sufficient.
- No unsupported embedding of logged-in chatgpt.com or automatic account memory access. Official SIWC explicitly does not grant conversation or other account context. Build own authorized assistant via current provider, or use Responses API/custom ChatKit with explicit costs. User-selected export/import and editable memory are the bridge. Official docs: https://developers.openai.com/siwc/token-sharing-open-source ; https://developers.openai.com/api/docs/guides/chatkit ; https://help.openai.com/en/articles/7260999-exporting-your-chatgpt-history-and-data.

## Product acceptance suite (prioritize before more features)

1. Paste only "find labs working on training optimization, be nice, use the resume I picked" and no title/objective/targets; preview interpreted goal, save and run with correct selected files/mailbox.
2. Save title-only draft without integrations; Start gives specific missing-goal message, not a generic error.
3. "Make it shorter and more humble, don't claim I read their whole paper" modifies selected draft only, preserves true facts, attachment, recipient and source references, clears approval.
4. "Remember I prefer short follow-ups" creates reviewable global preference; future relevant drafts use it, but not unrelated projects.
5. "Don't mention my GPA in this project" overrides profile context for drafts, regen, follow-ups and all pending candidates; test explicit corrections and undo.
6. A verified paper title with unsupported summary never passes factual claim validation; inaccessible URL is not evidence.
7. Two researchers with distinct areas get genuinely different relevant experience references, not generic copy; blinded human quality review compares against approved examples.
8. Ask side chat "why this person", "who replied", "show earlier message" from project tracker and inbox. Relevant data is returned and linked, not hallucinated or truncated away.
9. Chat panel works from Home, Project, Inbox, Files; selected context visible; messages persist and match existing project history; no cross-workspace record leak.
10. Suggested permanent change appears, confirm once, diff/history correct; retries do not append twice.
11. Wrong mailbox/disconnected account never falls back; duplicate blocked; pause and reconnect resume with actual data.
12. Research-only, opportunity, outreach projects show correct type-specific results; no required mailbox for research.
13. Two distinct projects can share confirmed memory but not private project details; no context leakage.
14. A user can navigate to a reply, write a response and see actual status in three interactions or fewer after opening Atlas.
15. Fresh browser/user shows clean state; logout prevents reading previous unsaved brief or messages.
16. Each UI removal has reference checks and browser regression tests; baseline CI and new CI green; actual browser test desktop/mobile and keyboard; no real email sent during tests unless separately approved.

## Implementation order

Phase 1: simplify shell/new-project flow, improve current side-chat (first patch in this branch), fix pending change UI. Phase 2: intent compilation, conversational corrections, memory and relevant context retrieval. Phase 3: evidence-backed drafting and quality evaluation. Phase 4: unified tracker/action inbox and controlled assistant tools. Phase 5: polish/use cases/monitoring based on real user feedback. Keep test suite green and no concurrent changes to live branch without coordination.

## Status of this draft PR

Actual changes: permissive brief normalization and saved incomplete projects; optional attachment requirement removed; start guard for empty brief; project-specific Ask Atlas drawer with authenticated history endpoint and existing project chat action; permanent-change status display fix; regression unit assertions. Not implemented: full AI brief compiler, global chat, persistent learned memory, retrieval/tools, streaming, consolidated pages, quality evaluation or new use cases. Not independently tested on the deployed UI. No production data, credentials, deployment or email modified. Review, run CI and browser tests before merging.
