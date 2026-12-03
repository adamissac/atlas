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
| 06 | High | Gmail draft lifecycle (blind retry, send ignores draft, superseded drafts) | fixed (simulator) | `remediation.test.ts` › F06: ambiguous create reconciled; edit replaces draft; user-edited draft kept; retired after send/reject; sent-from-Gmail recorded. Gmail calls (`drafts.get/delete`, `drafts.list?q=`) still need live verification (F19). Sends use the approved content (`messages.send`), never the Gmail draft's current content, so a Gmail-side edit can't bypass approval. |
| 07 | High | Overlapping runs, no fencing | open | |
| 08 | High | Worker claims every job type; lease owner = hostname | open | |
| 09 | High | Empty batch = done; `seen` name-only, last 200 | open | |
| 10 | High | Candidate marked seen when generation fails | open | |
| 11 | High | Verification: last-name substring; unverified papers sent to writer | open | |
| 12 | High | Per-project mail backfill capped at 200, not resumable | open | |
| 13 | High | Sync skips association for already-stored messages | open | |
| 14 | High | Regenerate/chat/follow-ups bypass usage + budget | open | |
| 15 | High | Codex shared scratch dir, inherited env | open | |
| 16 | High | SSRF via DNS rebinding; unbounded body/cache | open | |
| 17 | High | Allowlist/research-only not applied to drafts, regen, follow-ups | partial | `domain/policy.ts` applied in `createDraft`, mailbox drafts and sends; tests in F17/F18 block. Regeneration path still to route through it. |
| 18 | High | Pause-all leaves drafts queued, follow-up scanner running | open | |
| 19 | High | Gmail and Codex never verified live | blocked | Needs Google OAuth client + sign-in, Codex sign-in |
| 20 | High | Outlook and Sheets missing | open | State clearly in the UI; Outlook only if the university allows Graph |

## Maintainability

| Item | Status |
|---|---|
| Node version (README 22+, engines >=20) | open |
| `lint` is only `tsc` | open |
| CI workflow | open |
| Migration runner has no lock | fixed (advisory lock per migration) |
| Custom pricing in Settings not read by `estimateCost` | open |
| OpenAI adapter uses `store: true` | open |
| Follow-ups don't confirm mailbox freshness | open |
| Stale docs | open |

## Simplification

| Item | Status |
|---|---|
| Nav: Overview, Projects, Inbox, Contacts, Files, Approvals, Activity, Integrations, Settings | open |
| Diagnostics and advanced config moved into Settings | open |
| Single-page project creation (wizard removed) | open |
| Dead code, unused deps, duplicate docs removed | open |

## Live verification (Phase 6)

See the "E2E" section at the end of this file. Each step is filled in only after it was done against real Gmail and Codex.
