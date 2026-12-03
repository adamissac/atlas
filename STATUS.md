# Status log (shared between Claude sessions)

Newest first. One line per change of direction or finished piece of work; say which session wrote it.

- 2026-12-03 (Mac session): Owner ran `./atlas cloud`. Data is on Supabase, Vercel secrets are set for the remediation
  branch, and the Mac's .env points at the Session pooler. The Mac has Node 24, so the launcher now accepts Node 22 or
  newer. Web + worker run on the Mac against Supabase; autostart is on.

- 2026-12-03 (Mac session): Checked `./atlas cloud` on the Mac before running it. Fixed two things that would have
  stopped it: pg_dump wasn't on PATH (Postgres.app links only psql), and the Vercel CLI (68.x) wants
  `env add NAME --environment preview --git-branch BRANCH --force --yes` (not live-tested: Vercel is signed out here).
  The Mac's database is empty (0 users, no Gmail), so the owner must do /setup at localhost:3000 before `./atlas cloud`.

- 2026-12-03 (cloud session 01F3dz8P): Owner wants to open Atlas from their phone. Now: website on Vercel (remediation
  branch URL), data on Supabase, worker on the Mac. Added `./atlas cloud` (one-time move; tested the DB copy between two
  Postgres databases and the file copy against a mock storage server), DB-backed sign-in lockout, pooler URL support,
  migration 0007 (Data API lockdown). Supabase schema verified identical to the app's migrations. Vercel non-secret env
  set. Waiting on the owner to run `./atlas cloud` on the Mac, then redeploy + live check.

- 2026-12-03 (cloud session 01F3dz8P): Owner decided Atlas is single-user on their Mac. Reverted the Supabase Auth
  commit (d4f73df). Local /setup + password login is back. Tests 115/115, lint, build pass. Next: verify the install
  on the owner's Mac and fix whatever doesn't work there.
