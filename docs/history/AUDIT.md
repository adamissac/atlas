# Atlas independent audit and simplification plan

**Baseline:** main at 81bdf99e9de3e4c21297626c8fb30240ae2581b2. Static review of the repository; no real mailbox or provider was exercised by this review. Claude's development notes report 35 passing tests and a simulated Playwright walkthrough, not real Gmail/Codex validation. Do not deploy the audit branch or enable real sending until the tests below pass.

## Product definition

Atlas is a single-user project-oriented research workspace, not a general enterprise marketing CRM. The essential loop is: create project → enter master prompt and target criteria → select actual documents → connect authenticated Codex and Gmail → research qualified candidates with evidence → check prior correspondence → generate individually personalized drafts → review/approve authorized messages → track actual sends and replies → resume without duplicates. A project inbox and spreadsheet-like tracker are essential. Continue research within configured limits; stop on provider exhaustion, disconnection, user pause, or exhausted qualified opportunities. No unrestricted bulk sending or hidden paid-provider fallback.

## Changes on this audit branch

- Fix real Gmail credential lookup: the account list deliberately omits encrypted tokens, so the goal loop now fetches the complete authorized account before constructing a provider.
- Treat existing external mailbox drafts as duplicate blockers, distinguish Atlas's own drafts by provider message ID, and fail closed on a connected mailbox search error.
- Recheck connected mailbox history immediately before an initial send. Recheck suppression for replies/follow-ups and account connectivity; enforce configured recipient domain allowlist and research-only mode at send time.
- Serialize send request limit checks per project by locking its row.
- Keep real ambiguous send results uncertain until mailbox reconciliation finds the sent message; don't resend merely because a search returns no result. Transactionally record accepted sends and treat failure to record a provider-accepted send as uncertain.
- Make Start idempotent for already-active runs; serialize project startup, check workspace ownership on pause/cancel, reset the elapsed runtime window on resume, cap candidate processing and check cancellation/budget between candidates.
- Reduce top-level navigation to nine destinations. Move advanced settings and diagnostics behind Settings; retain existing routes and data. Add regression assertions for the external-draft blocker.

## Critical / high-priority findings

| ID | Severity | Evidence in baseline | Fix / acceptance |
|---|---|---|---|
| 01 | Critical | workflow/goal-loop.ts:247 passes a listEmailAccounts row to providerFor; email/accounts.ts:15 explicitly omits encrypted_tokens, while :61 decrypts it. Mock accounts bypass decryption. | Patched. Test the real Gmail path with an authorized account; also exercise encrypted-token lookup with a fake HTTP transport. |
| 02 | Critical | domain/dedupe.ts:73-80 treats external drafts and mailbox lookup failures as warnings. Existing manual drafts can be duplicated. | Patched, with regression assertions. Test three pre-existing Gmail drafts, account lookup failure, alias and unrelated draft. |
| 03 | Critical | domain/outbox.ts:173 only checks Atlas DB at actual send, despite checking live mail when originally drafting. | Patched. Create an external sent email between draft and approval and verify Atlas refuses a new initial message. |
| 04 | Critical | domain/outbox.ts:155-168 treats a negative Message-ID search as definite absence. Gmail indexing and provider behavior do not establish exactly-once delivery. | Patched to fail closed on uncertain real sends. Add operator-facing reconciliation state and manual resolution procedure; verify post-commit failures. |
| 05 | Critical | domain/outbox.ts:82-105 originally records sent status, thread and follow-up in separate writes; DB failure after an accepted provider send could leave inconsistent records. | Patched transaction and accepted-send handling. Inject failures between provider success and commit. |
| 06 | High | domain/outbox.ts:139-150 blindly retries Gmail draft creation; duplicate drafts are called harmless. send() uses messages/send instead of consuming a Gmail draft, so old mirrored drafts may remain. | Use one canonical draft lifecycle: reconcile ambiguous draft creates via unique message ID, version-match exact content and attachments, reconcile manually sent Gmail drafts, and retire only Atlas-owned superseded drafts. Never silently delete unrelated user drafts. |
| 07 | High | workflow/runs.ts:31 timestamps initial queue keys; repeated Start can create overlapping steps. :20 does not clear runtime checkpoint, so exhausted runtime immediately pauses again. | First fix patched. Add regression tests for concurrent start, resume after runtime limit, pause then immediate resume. Introduce run generation/fencing token for old workers. |
| 08 | High | apps/worker/src/index.ts:15-17,84 claims every job type regardless of MODE or authenticated provider; WORKER_ID defaults to hostname. Cloud/local workers may contend; duplicate same-host processes share lease identity. | Route jobs by actual provider capability, assign each process unique lease owner ID, retain a stable display name only, fence stale writes. Prefer one local worker for initial release. |
| 09 | High | workflow/goal-loop.ts:185 treats an empty batch or model exhausted flag as project completion; cp.seen is name-only and only the last 200 names are sent to the model. | Persistent institution/lab frontier, normalized contact identity, separate new/no-new/retry/exhausted states, multi-query coverage. Avoid repeatedly spending quota on the same people. |
| 10 | High | workflow/goal-loop.ts:172-173,266-271 marks candidate seen even if draft generation fails nonfatally. | Persist candidate stage separately from discovery; retry generation without rediscovery. |
| 11 | High | research/verify.ts:85-89 only checks last-name substring; goal-loop.ts:207 accepts partially verified identity; publications are inserted unverified at :224 but the writer gets them under RECIPIENT (verified research) at :262. | Verify person + affiliation + email context, paper title/authorship and relevant claims against official sources; mark claims independently. No paper-specific pitch based on unverifiable findings. |
| 12 | High | goal-loop.ts:130 merely queues mail sync before research; email/sync.ts:53-60 caps each history search at 200, :75-85 incremental relevance ignores project search queries. New project may miss older correspondence after cursor exists. | Explicit initial/project backfill, paginate with resumable cursors; reconcile drafts/sent history before outreach; expose coverage by account and query. Include older research correspondence, not unrelated personal mail. |
| 13 | High | email/sync.ts:100-111 returns on existing message before replaying association and reply side effects; writes are separate. Historical sends are not reliably assigned to project. | Transactional message ingestion and deterministic thread mapping; allow idempotent reprocessing; map historical project search hits to review queue; handle Gmail draft sent outside Atlas. |
| 14 | High | workflow/handlers.ts:52-105 uses direct provider.execute for regenerate/chat without shared usage accounting and spending checks; follow-ups also call it. goal-loop.ts:47-63 checks costs only before batches, and unknown costs can pass before first usage entry. | One execution/budget gate for all AI calls, bounded output, reservation/concurrency controls, accurate accounting for failures and unknown pricing. Do not advertise exact hard monetary cap without enforcing it. |
| 15 | High | ai/codex.ts:70-82 uses one shared scratch directory and read-only sandbox; read-only does not guarantee filesystem confidentiality or remove inherited environment / existing MCP capabilities. | Use per-project scratch, least-privileged OS process and explicit restricted environment/configuration; disable unrelated MCP servers; test that credentials and other projects' files are inaccessible. Validate actual authentication mode; API-key login must not be presented as subscription-only. |
| 16 | High | research/verify.ts:25-40 resolves DNS separately from fetch; DNS rebinding possible. :50 buffers entire response before truncation; unbounded cache. | Enforce network egress policy or pin validated resolved addresses, reject special-use IPv4/IPv6 ranges, stream bounded responses, bound cache, enforce redirect and timeout policy. |
| 17 | High | projects.ts:30 allows recipient domain configuration; before audit it wasn't enforced at actual send. Research-only mode applied to goal-loop drafting but other paths could send. | Send checks patched; apply same policy to draft creation, regeneration, follow-up and manual reply path. Test config changes between approval and send. |
| 18 | High | actions.ts:385-391 pause-all cancels pending outbox rows but leaves associated drafts queued; handlers.ts follow-up scanner remains scheduled. In-flight work can still commit after pause. | Durable workspace/project stop flag, cancel or reconcile pending and uncertain jobs, restore reviewable draft state; fence worker writes. Do not claim a message already submitted can be recalled. |
| 19 | High | Gmail and Codex are unverified, according to DEVELOPMENT_STATE.md. Google OAuth client not configured; no hosted resources created. | On the actual Mac, authenticate using official Codex login, configure dedicated Google OAuth client through authorized browser/CLI, verify real account, create a real draft with actual PDF, inspect Gmail. No external test send. |
| 20 | High | Outlook and Google Sheets are missing; tracker export exists but no persistent external spreadsheet sync. | Treat Postgres tracker as canonical; implement Sheets upsert if requested. Gmail-only coverage must be explicit until university Outlook OAuth is approved. |

Paths in the table are relative to packages/core/src except where an apps/ path or documentation is named.

## Simplification

Keep the three-part architecture (Next.js UI, Postgres, persistent Node worker); it is already simpler than the originally proposed collection of packages. For a personal Mac-first tool, avoid Vercel/Railway/Supabase cloud services until remote access or always-on execution is required. Postgres itself is appropriate for concurrency and transactional outbox; don't migrate to a spreadsheet as source of truth.

Keep: projects, master prompt, personal facts, documents, agent console, source-backed research, contacts, tracker, approval, actual mailbox, dedupe, suppression, durable queue, checkpoints, audit trail, tests, OAuth and credential encryption.

Simplify: eight-step wizard to a single project form with title, goal/master prompt, files, target criteria, provider, account and Start; advanced limits collapsed. Merge duplicated project/global research and contact displays by sharing components. Keep the canonical tracker in project; do not maintain independent spreadsheets as parallel truth. Put outbox into Approvals/Inbox and diagnostics in Settings. Analytics and automation pages are not launch blockers; don't build custom scheduler UI, multi-user roles, cloud worker or additional providers before live Codex+Gmail works. Simulated providers are useful tests, not real functionality; disable in production. Remove unused UI code/routes only after route-reference and usage checks; avoid dropping tables or deleting user data. No destructive main-branch edits.

## More maintainability issues

- README says Node 22+, package engines say >=20. Pin supported runtime and test the Mac launcher.
- package.json lint script only type-checks. Use real linting or rename command.
- No committed CI workflow or Playwright end-to-end test in the inspected tree; documented browser walkthrough is not a reproducible test suite. Add CI with Postgres service, frozen lockfile, typecheck, unit/integration, build and mock browser tests.
- Setup script generates config and runs migrations but does not provision database or configure Google OAuth. Provide one local launcher and diagnostic; don't require unnecessary cloud signup.
- Migration runner reads applied migration list without a lock; simultaneous app/worker startup can race. Add migration advisory lock or single migration entrypoint.
- Settings says users can configure pricing but inspect whether custom pricing is actually read by estimateCost. Avoid misleading UI.
- The OpenAI adapter sets store:true and passes previous_response_id. Explain data retention and minimize personal document context, especially when required attachment is not meant as model context.
- Single-user auth/RLS is reasonable for local use, but do not expose raw DB access or assume owner/service-role connections enforce RLS. Audit every workspace relationship and account/thread selection.
- Follow-up generation should verify mailbox freshness, delivery and existing replies before drafting; pause on failed sync instead of swallowing errors. Restrict follow-up claims to actual context.
- Correct stale documentation: simulated mailbox resets at restart; real provider not tested; do not claim exact-once or fully verified research. Recheck official supported Codex authentication before release.

## Required validation before release

1. Frozen install, real lint/typecheck, tests, build, committed Playwright test.
2. Local Postgres migration and clean setup; restart web and worker.
3. Official Codex login; confirm actual ChatGPT authentication vs API key, start real web research, store sources and resume.
4. Connect Gmail; search full relevant history and three existing drafts; validate coverage and no duplicate initial drafts.
5. Upload actual résumé privately and generate a source-backed real Gmail draft with exact PDF bytes. Verify through Gmail UI. Do not send to an external recipient in testing.
6. Exercise duplicate external draft, manually sent message after approval, expired OAuth, rate limits, concurrent start, pause/resume, restart, provider timeout before/after acceptance, failed DB write after send, suppression, allowlist, research-only, pending outbox cancellation, budget enforcement for chat and follow-ups.
7. Verify reply-to-project routing using simulated provider and an authorized self-test, not unsolicited outreach.
8. Verify tracker/export accuracy, no orphan Gmail drafts, real inbox filters, no secret leakage, actual worker-offline display.
9. Enable real outreach only after authorized user review and scope/limits are configured.

## Status

This branch contains a first hardening pass and navigation simplification, not a completed production release. No real external email was sent and no infrastructure changed. Tests have not been independently run in this audit environment. Review and run the checks before merging. The remaining findings above are explicit engineering tasks.
