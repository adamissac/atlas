# Status log (shared between Claude sessions)

Newest first. One line per change of direction or finished piece of work; say which session wrote it.

- 2026-12-03 (cloud session 01F3dz8P): Owner wants to open Atlas from their phone. Now: website on Vercel (remediation
  branch URL), data on Supabase, worker on the Mac. Added `./atlas cloud` (one-time move; tested the DB copy between two
  Postgres databases and the file copy against a mock storage server), DB-backed sign-in lockout, pooler URL support,
  migration 0007 (Data API lockdown). Supabase schema verified identical to the app's migrations. Vercel non-secret env
  set. Waiting on the owner to run `./atlas cloud` on the Mac, then redeploy + live check.

- 2026-12-03 (cloud session 01F3dz8P): Owner decided Atlas is single-user on their Mac. Reverted the Supabase Auth
  commit (d4f73df). Local /setup + password login is back. Tests 115/115, lint, build pass. Next: verify the install
  on the owner's Mac and fix whatever doesn't work there.
