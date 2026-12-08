# Setup

## 1. Install on your Mac

```bash
git clone --branch remediation https://github.com/adamissac/atlas
cd atlas
./atlas setup
```

`./atlas setup` checks for Homebrew, Node 22, pnpm and Postgres 16, offers to install what's missing (it asks first), starts Postgres, then does everything else: installs dependencies, gives this folder its own installation id, writes `.env` (owner-only, with a new encryption key and a database name of its own, like `atlas_1a2b3c4d`), creates and migrates that database, builds the app, starts the web app and the worker, and opens Atlas in your browser. You never edit `.env`.

If Homebrew isn't installed, setup prints the one command from https://brew.sh to install it.

Everyday use, all from the `atlas` folder:

| Command | What it does |
|---|---|
| `./atlas start` / `stop` / `restart` | start or stop the web app and the worker (one command, no extra terminals) |
| `./atlas status`, `./atlas doctor`, `./atlas logs` | what's running, a dependency check, live logs |
| `./atlas app` | creates **Atlas.app** in `~/Applications`; double-click it to start Atlas and open it |
| `./atlas autostart on` / `off` | start Atlas when you log in (a launch agent for this folder only) |
| `./atlas backup` | saves a compressed copy of the database in `.atlas/backups` |
| `./atlas update` | backs up, pulls the latest code, reinstalls, migrates and restarts (refuses if you changed code locally) |
| `./atlas uninstall` | stops Atlas and removes autostart and Atlas.app; **keeps your data** |
| `./atlas uninstall --delete-data` | also deletes the database, uploads and `.env`, after you type the database name; saves a final backup in your home folder first |

The web app listens on 127.0.0.1 only, so nothing outside your computer can reach it. Back up `.env` along with any database backup: without its `ATLAS_ENCRYPTION_KEY`, saved sign-ins can't be read (you would reconnect them).

For development with reload, use `pnpm dev` and `pnpm worker:dev` instead.

## Separate installations

Atlas is one owner per installation, not a shared server. Each person installs their own copy (their own folder, database, encryption key, files, Gmail and ChatGPT sign-ins) and never needs anyone else's credentials, Google Cloud project or data. Atlas enforces this: each database is bound to the folder that created it, and Atlas refuses to start against a database that belongs to another installation, or with a different encryption key. Two installations on one computer get different database names automatically; give the second one another port (`ATLAS_PORT=3001 ./atlas setup`).

## 2. Gmail (Google OAuth client)

Each person uses their own Google app, so nobody's mail goes through anyone else's. Google doesn't let tools create Gmail OAuth clients automatically, so this is a one-time manual step (about 5 minutes, free). Integrations → Gmail shows the same steps with links:

1. Open https://console.cloud.google.com/ and create a project (any name).
2. Enable the **Gmail API** (APIs & Services → Library).
3. **Google Auth Platform → Get started:** app name "Atlas", your email, audience **External**. Leave publishing status as **Testing**.
4. **Audience → Test users:** add your own Gmail address.
5. **Clients → Create client →** type **Desktop app** → **Download JSON**.
6. In Atlas: **Settings › Connections › Gmail ›** choose that file → **Save client** → **Connect Gmail**, and approve every permission on Google's screen.

The client is stored encrypted in your Atlas database; there's nothing to put in `.env`. A Desktop app client uses a `http://127.0.0.1` redirect, so there is no redirect URL to register. (A **Web application** client also works if it lists `http://localhost:3000/api/oauth/google/callback`; `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` in `.env` still work as a fallback.)

Notes:
- In **Testing** mode Google shows an "unverified app" warning (expected for your own app) and **expires refresh tokens after 7 days**. Atlas marks the account "Reconnect needed", pauses projects that use it (it never switches to another mailbox), and shows a **Reconnect** button. Publishing the app to Production with restricted Gmail scopes requires Google's security verification, which isn't practical for a personal tool.
- Scopes: `gmail.readonly` lets Atlas find relevant mail (replies, prior contact with a recipient). `gmail.compose` lets it create drafts and send the emails you approve. Atlas never deletes, archives or relabels your messages. The only thing it deletes is an older Gmail draft it created itself, and only if you haven't edited it.

## 3. ChatGPT (default AI, uses your own ChatGPT plan)

Open Atlas at **http://127.0.0.1:3000** (or localhost), go to **Settings › Connections › ChatGPT › Continue with ChatGPT**, sign in to your ChatGPT account (Plus or Pro) in the browser and allow Atlas to use your plan. You come back to Atlas signed in, with your account shown.

- This is OpenAI's *Sign in with ChatGPT* for open-source apps that run locally. Each Atlas installation registers itself the first time; nobody else's account, key or configuration is involved.
- Research runs through the Codex engine bundled with Atlas, using your sign-in. Atlas keeps the tokens encrypted in its own database and renews them on its own.
- Usage counts against your ChatGPT plan (on Plus, the 5-hour limit is shared with every app that uses your plan). Atlas doesn't show remaining usage because OpenAI doesn't provide it; **Manage usage** opens ChatGPT settings. When you reach a limit, the project pauses and you resume it later. Atlas never switches to paid API billing on its own.
- **Sign out** revokes the sign-in at OpenAI and deletes the tokens. You can also disconnect Atlas in ChatGPT settings.

Already use the Codex CLI? If you never click Continue with ChatGPT, Atlas uses the CLI's own sign-in on this computer (`npx @openai/codex login`), but only when it is signed in with ChatGPT; an API-key login is refused (it would be billed separately). Once you sign in inside Atlas, only that account is used, and if it stops working Atlas pauses instead of falling back.

## 4. OpenAI API (optional, paid)

**Settings › Connections › OpenAI API ›** paste a key from https://platform.openai.com/api-keys. Atlas verifies it (lists models) and stores it encrypted. A project uses it only if you choose "OpenAI API" as its provider **and** set a spending budget. Workspace-wide daily and monthly caps are in **Settings**.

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

## 8. Atlas 2.0: Atlas's own models and Tasks (optional, local, in progress)

Needs an Apple-silicon Mac, `uv`, Chrome, and about 4 GB of disk (3 GB of weights, 1 GB Python environment).

```bash
pnpm models          # first run downloads the pinned weights; then serves on 127.0.0.1:8484, offline
pnpm tasks:slice     # second terminal: a real model fills a fictional job form in a real browser
```

`pnpm tasks:slice` uses only a local database named `atlas_tasks_dev` and refuses any other. To run the Tasks runner
yourself, always put a local `DATABASE_URL` in front of `pnpm tasks:worker`: without one it uses the database in
`.env`. Everything else, including the container files for a hosted setup (untested), is in [RUNBOOK.md](RUNBOOK.md).
