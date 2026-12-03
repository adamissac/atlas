# Setup

## 1. Local installation (MacBook)

```bash
brew install node@22 pnpm postgresql@16   # or use Postgres.app
brew services start postgresql@16
git clone --branch remediation https://github.com/adamissac/atlas && cd atlas
./atlas start                             # first run: installs, writes .env (0600), creates the "atlas" database, migrates, builds
```

Setup never overwrites existing `.env` values. Back up `ATLAS_ENCRYPTION_KEY`; without it, stored OAuth tokens and API keys cannot be decrypted (you would just reconnect them).

Run:

```bash
./atlas start       # web app (127.0.0.1:3000) + worker in the background
./atlas stop
```

For development with reload, use `pnpm dev` and `pnpm worker:dev` in two terminals instead.

To keep both running in the background on macOS (they restart at login and on crash):

```bash
scripts/launchd.sh install     # builds, then installs com.atlas.web and com.atlas.worker
scripts/launchd.sh status
scripts/launchd.sh uninstall
```

Logs: `~/Library/Logs/Atlas/`.

## Separate installations

Atlas supports one owner per installation, not multiple users sharing a server. Each person must use their own OS account, independent database, .env, encryption key, file storage and Codex sign-in. Never share another person's .env, database dump, .atlas directory or Codex credentials. On separate computers the default database name is fine; on the same machine use distinct database names and ports and matching OAuth redirect URLs. The repository is private until the owner grants access.

## 2. Gmail (Google OAuth client)

Each person uses their own Google app, so nobody's mail goes through anyone else's. Google doesn't let tools create Gmail OAuth clients automatically, so this is a one-time manual step (about 5 minutes, free). Integrations → Gmail shows the same steps with links:

1. Open https://console.cloud.google.com/ and create a project (any name).
2. Enable the **Gmail API** (APIs & Services → Library).
3. **Google Auth Platform → Get started:** app name "Atlas", your email, audience **External**. Leave publishing status as **Testing**.
4. **Audience → Test users:** add your own Gmail address.
5. **Clients → Create client →** type **Desktop app** → **Download JSON**.
6. In Atlas: **Integrations → Gmail →** choose that file → **Save client** → **Connect Gmail**, and approve every permission on Google's screen.

The client is stored encrypted in your Atlas database; there's nothing to put in `.env`. A Desktop app client uses a `http://127.0.0.1` redirect, so there is no redirect URL to register. (A **Web application** client also works if it lists `http://localhost:3000/api/oauth/google/callback`; `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` in `.env` still work as a fallback.)

Notes:
- In **Testing** mode Google shows an "unverified app" warning (expected for your own app) and **expires refresh tokens after 7 days**. Atlas marks the account "Reconnect needed", pauses projects that use it (it never switches to another mailbox), and shows a **Reconnect** button. Publishing the app to Production with restricted Gmail scopes requires Google's security verification, which isn't practical for a personal tool.
- Scopes: `gmail.readonly` lets Atlas find relevant mail (replies, prior contact with a recipient). `gmail.compose` lets it create drafts and send the emails you approve. Atlas never deletes, archives or relabels your messages. The only thing it deletes is an older Gmail draft it created itself, and only if you haven't edited it.

## 3. ChatGPT (default AI, uses your own ChatGPT plan)

Open Atlas at **http://127.0.0.1:3000** (or localhost), go to **Integrations → ChatGPT → Continue with ChatGPT**, sign in to your ChatGPT account (Plus or Pro) in the browser and allow Atlas to use your plan. You come back to Atlas signed in, with your account shown.

- This is OpenAI's *Sign in with ChatGPT* for open-source apps that run locally. Each Atlas installation registers itself the first time; nobody else's account, key or configuration is involved.
- Research runs through the Codex engine bundled with Atlas, using your sign-in. Atlas keeps the tokens encrypted in its own database and renews them on its own.
- Usage counts against your ChatGPT plan (on Plus, the 5-hour limit is shared with every app that uses your plan). Atlas doesn't show remaining usage because OpenAI doesn't provide it; **Manage usage** opens ChatGPT settings. When you reach a limit, the project pauses and you resume it later. Atlas never switches to paid API billing on its own.
- **Sign out** revokes the sign-in at OpenAI and deletes the tokens. You can also disconnect Atlas in ChatGPT settings.

Already use the Codex CLI? If you never click Continue with ChatGPT, Atlas uses the CLI's own sign-in on this computer (`npx @openai/codex login`), but only when it is signed in with ChatGPT; an API-key login is refused (it would be billed separately). Once you sign in inside Atlas, only that account is used, and if it stops working Atlas pauses instead of falling back.

## 4. OpenAI API (optional, paid)

**Integrations → OpenAI API →** paste a key from https://platform.openai.com/api-keys. Atlas verifies it (lists models) and stores it encrypted. A project uses it only if you choose "OpenAI API" as its provider **and** set a spending budget. Workspace-wide daily and monthly caps are in **Settings**.

## 5. Supabase (optional hosted database and storage)

1. Create a free project at https://supabase.com.
2. Run `pnpm db:migrate` with `DATABASE_URL` set to the project's **pooler** connection string; this applies all migrations in order.
3. Storage: create a **private** bucket named `atlas-documents`, then set:
   ```
   ATLAS_STORAGE_DRIVER=supabase
   SUPABASE_URL=https://<ref>.supabase.co
   SUPABASE_SERVICE_ROLE_KEY=...       # server/worker only
   ```
Row Level Security is enabled on every table with no policies, so the anon/public API key can read nothing. Only the server and worker, which connect with the database URL, have access.

## 6. Deploying the web app (optional)

The web app is a standard Next.js app (`apps/web`) and needs `DATABASE_URL`, `ATLAS_ENCRYPTION_KEY`, `ATLAS_APP_URL`, `ATLAS_SETUP_TOKEN`, the Google variables and, for files, Supabase storage. Local disk storage is not suitable on serverless hosts.

When hosted, the setup page asks for `ATLAS_SETUP_TOKEN` before creating the owner account, so a stranger who finds the URL first can't claim it. Uploads on Vercel are limited to about 4 MB per request.

- **Vercel:** import the repo, set root directory `apps/web`, add the environment variables, then add `https://<your-app>/api/oauth/google/callback` to the Google client's redirect URIs.
- **Worker:** keep it on your Mac (required for Codex with your ChatGPT login). A cloud worker (e.g. Railway, `pnpm worker:start`, `ATLAS_WORKER_MODE=cloud`) can only use the OpenAI API provider.

Both the deployed app and your local worker must use the same `DATABASE_URL` and `ATLAS_ENCRYPTION_KEY`.

## 7. Verifying the installation

- **Settings › Setup** shows what's connected; **Settings › Diagnostics** checks the database, encryption key, storage, OAuth configuration, worker and Codex sign-in.
- `/api/health` returns `{"ok":true,"database":"up","worker":"online|offline"}`.
- `pnpm test` runs the test suite against a scratch database (`atlas_test`).
