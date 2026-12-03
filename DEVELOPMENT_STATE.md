# Development state

_Last updated: 2026-12-03_

## Current state

- Monorepo: `apps/web` (Next.js 16.5 / React 19.3 / Tailwind 4), `apps/worker` (Node 22 + tsx), `packages/core` (all domain logic), `supabase/migrations/0001_init.sql`.
- All planned screens are built, type-check cleanly, and pass `next build`. 35 tests pass.
- Verified end to end in a real browser (Playwright) against the running web app and worker with simulated providers: setup → simulated mailbox → résumé upload → import and confirm profile facts → wizard → agent run (research → verification → 5 personalized drafts with the PDF attached → mailbox drafts) → approve → send → outbox success → every page rendered with no console errors or 5xx responses → XLSX/CSV export → light theme.

## Resources created

| Resource | Where | Notes |
|---|---|---|
| Postgres databases `atlas`, `atlas_test` | Local Postgres inside the development container | Development only, not on your machine |
| GitHub repository | Public repo on the owner's GitHub account | Source code only; no secrets, `.env`, uploads or personal files |

**No cloud resources were created.** Nothing was created, changed or deleted in Supabase, Vercel, Railway or Google Cloud. Existing accounts were only inspected read-only and left untouched.

## Decisions waiting on you

1. **Hosted database:** use a personal Supabase org, not a shared one; members of a shared org could see your mailbox tokens and résumé. Options: a new personal Supabase org (free tier), or run fully locally on your Mac (works today; no cloud needed).
2. **Google OAuth client:** must be created by you in Google Cloud Console (SETUP.md §2).
3. **Codex login:** `npx @openai/codex login` on your Mac.

## Known gaps / next steps

- Real-provider verification of Gmail, Codex and OpenAI (see IMPLEMENTATION_STATUS.md). The first real Gmail test should create a **draft only**.
- Outlook (Microsoft Graph), Google Sheets sync, and custom automation rules are not implemented.
- Reply classification is rule-based. An optional AI classifier could improve "unclassified" replies.
- The web build warns that `@openai/codex-sdk` can't be resolved from `apps/web`. This is expected: only the worker runs Codex.
- `/api/events` polls the database every 1.5 s per open tab. Fine for one user; switch to LISTEN/NOTIFY if this ever becomes multi-user.
