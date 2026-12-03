# Implementation status

Legend: **Done + verified** = implemented and exercised by automated tests and/or the live browser walkthrough. **Done, not verified against the real service** = code complete, but the real external provider has not been exercised yet (it needs credentials only you can supply). **Not implemented** = absent; the UI says so.

## Core platform

| Area | Status | Verification |
|---|---|---|
| Owner account, sessions, login rate limit | Done + verified | Integration test; browser walkthrough |
| Projects (8-step wizard, templates, settings, archive/delete) | Done + verified | Browser walkthrough |
| Master prompt versioning, restore, import/export, saved templates | Done + verified | Integration test; UI |
| File library (upload, magic-byte type check, text extraction PDF/DOCX/TXT/MD, versions, defaults, preview) | Done + verified | Integration test (real PDF); browser upload |
| Résumé → profile facts (pending review → confirm), private facts excluded from AI | Done + verified | Integration test (context privacy); browser walkthrough |
| Global contacts, dedupe, merge, suppression, manual verification | Done + verified | Integration tests |
| Research library with source-backed claims and independent page verification | Done + verified | Unit tests (email detection, obfuscation, SSRF guard); goal-loop test |
| Goal loop: leases, heartbeats, checkpoints, pause/resume without repetition, limits, budgets | Done + verified | Integration tests; live worker run (3 concurrent workers, no duplicates) |
| Duplicate prevention across projects (check + DB constraint under concurrency) | Done + verified | Integration test |
| Draft validation, immutable versions, approval bound to content hash | Done + verified | Integration test; browser approve → send |
| Transactional outbox, ambiguous-send reconciliation, stale in-progress recovery | Done + verified | Integration test with injected timeouts |
| Reply sync, association, rule-based classification, follow-up cancellation | Done + verified | Integration test (simulated mailbox) |
| Unified inbox (filters, search, multi-project assignment, reply → approval queue) | Done + verified | Browser walkthrough |
| Tracker view + CSV/XLSX export | Done + verified | Integration test; HTTP export check |
| Analytics, activity log, notifications, audit trail, automations page | Done + verified | Browser walkthrough (pages render real data) |
| Agent chat, temporary instructions, permanent-change requests (confirm → new prompt version) | Done | Chat answered by the worker via the project's provider. Not exercised against Codex. |
| Usage records (provider-reported vs unavailable), API cost estimates, workspace caps | Done + verified | Integration tests (budget stop); UI |
| Log retention | Done | Runs in the worker every 6 h. No dedicated test. |
| Dark + light themes, ⌘K command palette, live SSE activity feed | Done + verified | Browser walkthrough |
| Setup checklist + diagnostics (`/onboarding`), `/api/health` | Done + verified | Browser walkthrough; curl |

## External providers

| Provider | Status | What remains |
|---|---|---|
| **Gmail** (OAuth PKCE, History sync, search, drafts with attachments, send, revoke) | Done, **not verified against real Gmail** | Needs a Google OAuth client (SETUP.md §2) and your consent. Then: connect, run "Test connection", create a project with a mailbox, and check that a draft (never a send) appears in Gmail with the attachment. |
| **Codex local** (official SDK, read-only sandbox, live web search, structured output, event streaming, limit/auth error mapping) | Done, **not verified with a logged-in account** | Detection is verified: the worker finds the bundled `codex-cli 0.173.0` and correctly reports "Not logged in". Needs `codex login` on your Mac. |
| **OpenAI Responses API** (key validation, web search tool, strict JSON schema, cost estimation) | Done, **not verified with a real key** | Optional and paid. |
| Sign in with ChatGPT for third-party apps | **Not available** | No public OpenAI offering; the Codex CLI login is used instead. |
| Outlook / Microsoft Graph | **Not implemented** | Shown as such in Integrations. |
| Google Sheets sync | **Not implemented** | XLSX/CSV export instead. |
| Custom automation rules | **Not implemented** | The Automations page lists the built-in automations with live status. |
| Supabase storage driver | Done, not verified against a real bucket | Local storage verified. |

## Simulated providers

`ATLAS_ENABLE_SIMULATED_PROVIDERS=1` enables a simulated AI provider (five fictional "Simulated Researcher" candidates at example.edu) and an in-memory simulated mailbox. They exist only for tests and demos, are labeled in the UI, and never contact anyone. The simulated mailbox lives in the worker's memory, so it resets when the worker restarts.

## Tests

`pnpm test`: 35 tests (22 unit, 13 integration) against a scratch Postgres database. All pass. `pnpm typecheck` is clean for all packages, and `pnpm build` succeeds.
