# Atlas remediation checklist

Branch: `remediation` (based on `audit/lean-workflow-hardening`, PR #1). Nothing here is merged to `main` until the checklist is closed.

Statuses:
- **fixed**: code changed and a regression test proves the behavior.
- **partial**: some of the work is done; what remains is listed.
- **blocked**: needs the user (sign-in, consent, a file) or an outside service.
- **open**: not started.

"Verified live" means it was checked against the real provider (not the simulator), and the note says how.

## Audit patches already on the branch (reviewed)

| Patch | Verdict |
|---|---|
| F01 goal loop uses `getEmailAccount` (has tokens) | Correct. |
| F02 external drafts and lookup failures block outreach | Correct direction. Bug: Atlas's own Gmail draft was matched by message id, which changes when the user edits the draft in Gmail. Now matched by thread and draft id (see F06). |
| F03 send-time check searches live mailboxes | Correct. |
| F04 not found by Message-ID ≠ definitely not sent | Correct, but there was no way out of `uncertain`. Added operator resolution (F04). |
| F05 `recordSent` in a transaction | Correct. Failure-injection test added. |
| F07 one live run, clear `started_at` on resume | Partial. Fencing was missing (see F07). |

## Findings

| # | Sev | Finding | Status | Test / evidence |
|---|---|---|---|---|
| 01 | Crit | Goal loop built providers from rows without tokens | fixed (audit) | `integration.test.ts` › goal loop uses a real account row |
| 02 | Crit | Dedupe treated external drafts and lookup failures as warnings | fixed | `remediation.test.ts` › F02 lookup failure blocks; F06 own edited draft is not a blocker, others are |
| 03 | Crit | Send-time dedupe covered the DB only | fixed (audit) | `integration.test.ts` |
| 04 | Crit | Ambiguous sends resolved by a negative search | fixed | `remediation.test.ts` › F04 (no auto-resend; hand-off after 12 checks; confirm sent / not sent; refuses "not sent" when Gmail shows it) |
| 05 | Crit | `recordSent` non-transactional | fixed | `remediation.test.ts` › F05 (DB trigger injects a failure after the provider accepted) |
| 06 | High | Gmail draft lifecycle (blind retry, send ignores draft, superseded drafts) | fixed, checked live | `remediation.test.ts` › F06: ambiguous create reconciled; edit replaces draft; user-edited draft kept; retired after send/reject; sent-from-Gmail recorded. Sends use the approved content (`messages.send`), never the Gmail draft's current content, so a Gmail-side edit can't bypass approval. Live (temporary draft to your own address, deleted after): create, find-own-draft, list, get, delete, delete-again, never in Sent. Found live: Gmail replaces the Message-ID Atlas sets on drafts, so reconciliation by Message-ID could never match. Atlas now also sets `X-Atlas-Id` (Gmail keeps it) and reconciles by recipient + that header; the simulator now replaces Message-IDs like Gmail, and sync records the real Message-ID of sent mail for reply matching. The sent-mail lookup ran live (correctly found nothing); a real ambiguous send was not produced, since that would need a real send. |
| 07 | High | Overlapping runs, no fencing | fixed | `goal-loop.test.ts` › F07: concurrent Start → 1 run/1 job; stale step after pause→resume writes nothing; one step at a time (lease in checkpoint); time-limit pause resumes with a fresh window |
| 08 | High | Worker claims every job type; lease owner = hostname | fixed | Lease owner is unique per process (`host-pid-random`); a worker with no usable AI provider doesn't claim AI jobs; `ATLAS_WORKER_TYPES` restricts a worker explicitly. Stale writes were already fenced by `locked_by`. |
| 09 | High | Empty batch = done; `seen` name-only, last 200 | fixed | `goal-loop.test.ts` › F09: `discovery_frontier` + `project_candidates` tables; empty batch with sources left continues; normalized identity (name + org aliases) |
| 10 | High | Candidate marked seen when generation fails | fixed | `goal-loop.test.ts` › F10: failed stage retried without rediscovery or re-verification; capped at 3 attempts |
| 11 | High | Verification: last-name substring; unverified papers sent to writer | fixed, checked live | `goal-loop.test.ts` › F11: full name + affiliation required; partial → needs review, no draft; only Atlas-verified papers reach the writer. Live: two Georgia Tech faculty verified against their own pages (name + affiliation + published email) and their papers against arXiv. A page that could not be loaded is retried later instead of being parked in review (`goal-loop.test.ts`). |
| 12 | High | Per-project mail backfill capped at 200, not resumable | fixed | `email/backfill.ts`; `remediation.test.ts` › F12 (450 messages, interrupted mid-page, resumed from saved cursor, nothing stored twice, threads linked for review). Started on project create, query change and mailbox connect. |
| 13 | High | Sync skips association for already-stored messages | fixed | `remediation.test.ts` › F13; also drafts sent from Gmail are reconciled (F06) |
| 14 | High | Regenerate/chat/follow-ups bypass usage + budget | fixed | `ai/gate.ts` `runAI`; `goal-loop.test.ts` › F14 (regen refused before call; chat usage recorded; token limit stops run) |
| 15 | High | Codex shared scratch dir, inherited env | fixed, checked live (2026-12-03) | Per-project scratch dir (0700); minimal env (no DB URL, keys, OAuth/OpenAI secrets); shell/apps/plugins/browser/computer-use/MCP off; turn aborted if Codex starts any command/tool (CLI 0.173 keeps `unified_exec` on regardless of config, so this guard matters); refuses API-key auth unless allowed. `unit.test.ts` › F15. Live: asked to run `ls /` and `uname -a`, the signed-in model reported that no shell tool exists; asked to read `~/.codex/auth.json`, it refused and no token appeared in the output. |
| 16 | High | SSRF via DNS rebinding; unbounded body/cache | fixed | `goal-loop.test.ts` › F16. Direct connections pin the checked address (`safeLookup`); streamed 2 MB cap; 200-entry LRU. When an egress proxy is configured, the proxy resolves DNS (documented). |
| 17 | High | Allowlist/research-only not applied to drafts, regen, follow-ups | fixed | `domain/policy.ts` on agent drafts, edits, regeneration, follow-ups, mailbox drafts, sends; tests in `remediation.test.ts` › F17/F18 |
| 18 | High | Pause-all leaves drafts queued, follow-up scanner running | fixed | `workspaces.outreach_paused` checked before every send, follow-up and step; queued sends return to approved; `remediation.test.ts` › F18 |
| 19 | High | Gmail and Codex never verified live | fixed, verified live (2026-12-03) | Codex: signed in with ChatGPT via the official device login (`codex login --device-auth`, in the dev container, not copied from the Mac); `login status` = "Logged in using ChatGPT"; usage reported by the provider, no API key. Gmail: your own Google OAuth client (scopes: `gmail.readonly`, `gmail.compose`, email), consent in your browser, account `adamissac08@gmail.com` connected; token refresh, `messages.list`, `drafts.create` with a PDF attachment, `drafts.list?q=` and live mailbox duplicate search all exercised. See "Live verification" below. |
| 20 | High | Outlook and Sheets missing | fixed (honest UI) | Integrations says plainly that Outlook and Sheets sync are not implemented and why (school Outlook needs IT approval of a Graph app). Unused Microsoft config removed. Duplicate check already warns that Outlook wasn't searched. No Outlook connector was built. |

## Maintainability

| Item | Status |
|---|---|
| Node version (README 22+, engines >=20) | fixed: `.nvmrc` = 22, `engines.node` = `>=22 <23` |
| `lint` is only `tsc` | fixed: `pnpm lint` runs oxlint (correctness rules, unused vars, React hooks, Next.js) with warnings denied. ESLint was tried first; typescript-eslint doesn't support the repo's TypeScript 7. |
| CI workflow | added: `.github/workflows/ci.yml` (Postgres 16 service; typecheck, lint, test, build). Build verified without a `.env`. |
| Migration runner has no lock | fixed (advisory lock per migration) |
| Custom pricing in Settings not read by `estimateCost` | fixed (Settings shows the built-in table only; message no longer promises custom prices) |
| OpenAI adapter uses `store: true` | fixed (`store: false`; no server-side sessions needed) |
| Follow-ups don't confirm mailbox freshness | fixed (sync must succeed or follow-ups wait) |
| Stale docs | fixed: `DEVELOPMENT_STATE.md` and `IMPLEMENTATION_STATUS.md` removed (contradicted the code: wizard, `/onboarding`, test counts); their content lives here. README/SETUP/CLAUDE.md updated for `./atlas`. |
| Launcher | added: `./atlas start/stop/restart/status/logs` (127.0.0.1 only, pid files in `.atlas/run`, rebuilds only when source changed). Tested: start → health OK → stop leaves no processes. |

## Simplification

| Item | Status |
|---|---|
| Nav: Overview, Projects, Inbox, Contacts, Files, Approvals, Activity, Integrations, Settings | done: one flat list of exactly these nine (`components/shell.tsx`) |
| Diagnostics and advanced config moved into Settings | done: `/agents`, `/automations`, `/analytics`, `/onboarding` removed; Settings has Setup checklist, Pause all / Resume, General, and a folded Diagnostics section (worker, Codex, system check, background jobs, AI usage, prices) |
| Outbox folded into Approvals | done: `/outbox` removed; Approvals › Sent lists sends and upcoming follow-ups; an unconfirmed send shows "It was sent / It wasn't sent" (`resolveSendAction` → `resolveUncertainSend`) |
| Unlinked `/research` page | removed (each project has its own Research tab) |
| Single-page project creation (wizard removed) | done: `projects/new/project-form.tsx`; required: title, objective, who to find, master prompt, documents, AI, email account; everything else under "Advanced" with defaults. Required fields are also enforced in `createProjectAction`. |
| Project page shows research queue and past-email search coverage | done |
| Dead code removed | `analytics()`, `verifyNameOnPage`, `overrideProvider`, `PROVIDER_LABEL`, `setProjectContactStatus`, `emailDomain`, `JobTransitions`, Microsoft config. No unused runtime dependencies found. |
| Duplicate docs | done (see Maintainability) |

## Resources created

| Resource | Where | Notes |
|---|---|---|
| GitHub repo `adamissac/atlas` (private) | GitHub | Source only. Branch `remediation` holds this work; `main` untouched. |
| Postgres databases `atlas`, `atlas_test`, `atlas_sim` | Local Postgres in the temporary cloud dev container | Development and test only; gone when the container is reclaimed |
| Session environment "atlas" | Claude Code cloud environment settings | Allows the OpenAI, arXiv, OpenAlex, Semantic Scholar, DBLP and Georgia Tech hosts (incl. `ic.gatech.edu`, `cc.gatech.edu`) |
| Network secret "Atlas Google OAuth client" | Same environment, host `oauth2.googleapis.com` | The OAuth client secret. Injected by the network proxy; never in `.env`, the repo or the chat |
| Google OAuth client (Desktop/Web, client ID `577951655176-…`) | Your Google Cloud project | Created by you. Used only for your own Gmail |
| Codex sign-in | `~/.codex` in the dev container | Official device login. Remove with `codex logout` |
| Gmail drafts to Harish Ravichandar and Danfei Xu (subjects "Undergraduate research in tactile robot learning", "Spring 2027 undergraduate research in robot imitation learning") | Your Gmail › Drafts | Test output, never sent. Delete them in Gmail (or reject them in Atlas) if you don't want them |

No Supabase, Vercel, Railway or Google Cloud resources were created, changed or deleted by me in this pass.

## Live verification (Phase 6)

Done on 2026-12-03 against your real Gmail (`adamissac08@gmail.com`) and your ChatGPT sign-in for Codex. **No email was sent.** Project: "Undergrad AI research (live test)", Georgia Tech, robot learning.

| # | Step | Result |
|---|---|---|
| 1 | Start Atlas with `./atlas start`, create the owner account | Pass |
| 2 | Upload résumé (PDF) | Pass. Stored privately, attached to the project |
| 3 | Sign in to Codex with ChatGPT | Pass. Official device login; no API key; no invented usage numbers shown |
| 4 | Connect Gmail (OAuth consent in your browser) | Pass |
| 5 | First mail sync | Pass. 0 messages stored: nothing matched the project, so nothing private was kept |
| 6 | Create the project on the single form, start research | Pass |
| 7 | Codex researches with web search | Pass. Found Harish Ravichandar, Danfei Xu, Sonia Chernova (plus two discarded, see bug B2) |
| 8 | Atlas verifies identity, email and paper on the real pages | Pass. Name + affiliation + email on `ic.gatech.edu`; papers on arXiv |
| 9 | Personalized email passes all checks | Pass after fixing bug B1 |
| 10 | Gmail draft with the résumé attached | Pass. Checked in Gmail: label DRAFT only, right recipient, `Adam_IssacResume.pdf` (112,898 bytes). 2 drafts total |
| 11 | Pause mid-research | Pass. Nothing written after the pause |
| 12 | Resume | Pass. Continued from the saved candidate; no new search, no second draft for Harish |
| 13 | Worker killed mid-step (`kill -9`) and restarted | Pass. Step reclaimed when its lease ran out (2 min), finished; no duplicates. The orphaned Codex process exited on its own within ~15 s |
| 14 | Historical correspondence | Pass. Sonia Chernova was skipped because your Gmail already has a message you sent her |
| 15 | Duplicate across projects | Pass. A new project is blocked for Harish by the Atlas draft and by the Gmail draft |
| 16 | Gmail access revoked (invalid refresh token) | Pass. Google said `invalid_grant`; Atlas marked Gmail "Reconnect needed", posted an alert, and blocked outreach because the mailbox couldn't be checked. Real token restored afterwards |
| 17 | Codex usage runs out | Not triggered live (would need to use up your plan). Test: run pauses, progress kept, no switch to the paid API, no made-up reset time |
| 18 | Ambiguous Gmail response | Not triggered live (can't force Gmail to time out). The lookups used to reconcile were run live and fixed (B5). Tests: ambiguous draft create and ambiguous send are reconciled, never blindly retried (F04, F06) |
| 19 | Reply lands in Inbox under the right project | Not verified live: it needs a real reply, which needs a real send. Covered by tests (F13) |
| 20 | Export Excel / CSV | Pass. Both download; signed-out request gets 401 |

Bugs found live and fixed (each with a test):
- **B1** The draft check wanted the paper's full title in the email; the email used its short name ("OmniTacTune"). Short names now count.
- **B2** One claim with a bad link discarded the whole person. Bad claims and paper links are now dropped individually.
- **B3** A profile page blocked by the network parked the person in "needs review" for good. A page that doesn't load is now retried (up to 3 times).
- **B4** Google rejected the token request until the client secret was sent with HTTP Basic auth.
- **B5** Gmail replaces the Message-ID Atlas sets on a draft, so an ambiguous draft create could never be matched and would have produced a second draft. Atlas now matches its own messages by an `X-Atlas-Id` header (see F06).
