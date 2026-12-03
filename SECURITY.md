# Security

Atlas holds your mailbox access, your documents and your outreach history. These are the safeguards and their limits.

## Secrets

- OAuth tokens and API keys are encrypted at rest with **AES-256-GCM** (`ATLAS_ENCRYPTION_KEY`, 32 random bytes). They are decrypted only inside the server or worker process that uses them and are never sent to the browser.
- `redact()` strips tokens, keys and bearer headers from logs, events and stored error messages.
- `.env*` (except `.env.example`), `.atlas/`, `uploads/` and `private/` are git-ignored.
- Codex credentials stay in `~/.codex` on the worker machine. Atlas only runs `codex login status`; it never reads or copies the credential files.

## Authentication

- One owner account per installation. Passwords use scrypt with a per-user salt, and setup can run only once.
- Sessions: 32-byte random tokens, stored as sha256 hashes, sent as an `httpOnly`, `SameSite=Lax` cookie (`Secure` on HTTPS), 30-day expiry. Login attempts are rate-limited.
- Server actions require a valid session. Every query filters by `workspace_id`.
- Google OAuth uses state + PKCE. The callback checks the granted scopes and the account identity before saving anything.

## Data minimization

- Mail sync stores only messages relevant to your projects, not your whole mailbox.
- Memory (facts, preferences, exclusions, writing examples) lives in `profile_facts`. Only items that are confirmed, enabled
  and not private are ever retrieved for a prompt, and only the ones relevant to the task at hand.
- Agents receive only **confirmed, non-private** profile facts and the extracted text of documents a project marks as context. `internal` documents and private facts are never sent to an AI provider.
- Files live in owner-only local storage (mode 0600) or a **private** Supabase bucket, and are served only through authenticated routes with integrity checks.
- Uploads: 20 MB limit, type detection by magic bytes, allow-listed types, same-origin check.

## Outreach safeguards (enforced in the backend, not the UI)

- Every email requires approval of the exact version. Edits void the approval.
- Duplicate prevention across all projects, plus a database uniqueness constraint.
- Per-project daily send limit (max 50), suppression list, honoring of "do not contact" replies.
- The outbox is idempotent and reconciles ambiguous sends; a timeout never causes a blind resend.
- No bulk-send feature exists.
- Simulated providers (fictional data) are disabled unless `ATLAS_ENABLE_SIMULATED_PROVIDERS=1`.

## AI safety

- **Ask Atlas cannot be steered by what it reads.** It changes data only through a fixed list of typed actions that the
  backend validates against the workspace and runs itself; the model's text never counts as "done". Nothing it can do sends or
  approves an email. Something to remember is saved at once only if the user's own message contains it. In any turn where mail,
  a file or web pages were in front of the model, every action waits for the user's yes, and that turn gets no web access when
  mail or a file is in it. Outside a project it runs on the ChatGPT plan only, never on a paid key.
- A draft that mentions something on the user's "never mention" list fails validation and cannot be approved.
- A fixed execution policy is prepended to every prompt and cannot be overridden by the master prompt. Among other things, it tells the agent to treat web content as untrusted data, never guess email addresses, and never invent facts about you.
- Model output must match strict JSON schemas, and claims are independently re-verified by fetching the cited pages.
- Web fetching blocks private, loopback and link-local addresses (SSRF protection), limits size and time, and follows only safe redirects.
- Atlas never switches from your subscription (Codex) to the paid API on its own. Paid API use requires a key, a project budget and workspace caps.

## Web hardening

Security headers (`X-Frame-Options: DENY`, `nosniff`, strict referrer policy, restrictive permissions policy), CSV formula-injection guards in exports, MIME header-injection guards when building email.

## Known limitations

- Single-user design. Multi-user workspaces would need roles and RLS policies.
- If `ATLAS_ENCRYPTION_KEY` leaks together with a database dump, the stored tokens are exposed. Rotate by disconnecting integrations, changing the key, and reconnecting.
- When deployed publicly, the login page is internet-facing. Use a strong password, and consider putting the app behind Vercel deployment protection or a VPN.

## Reporting

This is a personal project. Review changes to `packages/core/src/security`, `domain/outbox.ts` and `domain/dedupe.ts` with particular care.
