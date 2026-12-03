# Sign in with ChatGPT in hosted Atlas

Checked against OpenAI's docs (developers.openai.com/siwc, …/token-sharing-open-source, …/codex-app-server,
…/request-client-id, …/preview-limitations), December 2026.

## What the docs allow today

- Plan-based inference ("Continue with ChatGPT", scope `chatgpt.tokens.use.direct`) is documented for
  **open-source and locally hosted apps** only: "If you're interested in offering it in a paid or remotely hosted
  app, complete the interest form."
- Client IDs for other uses: "currently offered to a select group of commercial partners. To join the waitlist,
  complete the Sign in with ChatGPT interest form" (https://openai.com/form/sign-in-with-chatgpt-interest/).
- The documented redirect is an HTTP loopback on `127.0.0.1` with dynamic client registration. There is no
  documented HTTPS redirect or server-side, multi-user token holding.

So a hosted multi-tenant Atlas **cannot** use users' ChatGPT plans until OpenAI approves it. Atlas does not work
around this (no shared Codex logins, copied auth files, cookies or backend-api endpoints).

## What hosted Atlas does instead

- **Supported now:** each user connects their own OpenAI API key (encrypted, per workspace) and must set a spending
  cap before any paid call. Atlas never switches a user to paid API on its own.
- **ChatGPT card:** shown as "Not available yet for hosted Atlas (awaiting OpenAI approval)", with no button that pretends to work.
- The local SIWC implementation (`packages/core/src/ai/chatgpt-auth.ts`) stays in the code and tests. If OpenAI
  approves hosted use with an HTTPS redirect, it is the starting point. Each user's tokens would then drive an
  isolated per-user Codex app-server process (own `CODEX_HOME`, own `ACCESS_TOKEN`).

## Blocker: owner action

Submit the interest form as the app owner. Suggested answers:

- **Product:** Atlas, a hosted research and outreach assistant. Users run long research projects; the agent searches the web,
  verifies sources, and drafts emails that the user approves before anything is sent.
- **Why ChatGPT plans:** users already pay for ChatGPT and want their plan, not a separate API bill, to cover their own
  research runs. Each user signs in with their own account; tokens are never shared between users.
- **Hosting:** Vercel (web), Railway (workers), Supabase (Postgres, encrypted token storage). Tokens are stored
  encrypted per user, refreshed server-side, and revoked on disconnect or account deletion.
- **Usage pattern:** background agent runs with per-project step/time limits; users can pause or stop any time.
- **Scale:** early testing with a small group of users.
