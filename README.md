# Atlas

A personal outreach assistant. You create a **project** (an objective, a master prompt, who to find, which of your files to use). A **worker** on your computer researches people, verifies them against their own pages, and writes a personalized email for each, with your résumé attached. Every email waits in **Approvals**. Nothing is sent until you approve that exact version and press Send. Replies sync back and are filed under the right project.

## Start and stop

Requirements: Node 22 (`.nvmrc`), pnpm 10 (`corepack enable`), PostgreSQL 15+ running locally.

```bash
./atlas start      # first run creates .env, migrates, builds; then prints http://localhost:3000
./atlas stop
./atlas status     # what's running
./atlas logs       # follow web + worker logs
```

The web app listens on 127.0.0.1 only. Logs are in `.atlas/logs/`.

Open http://localhost:3000, create your owner account, then follow **Settings › Setup**.

## Connect

| | How | Cost |
|---|---|---|
| **Gmail** | Create your own Google OAuth client (Desktop app, SETUP.md §2), upload its JSON in Integrations, then Connect Gmail | Free |
| **ChatGPT**, the default AI | Integrations › Continue with ChatGPT (open Atlas on this computer) | Your ChatGPT plan's usage |
| **OpenAI API** (optional) | Integrations › paste a key; each project needs a spending limit | Paid per token |

Not implemented: Outlook, Google Sheets sync (use the Excel/CSV export).

To try Atlas with fictional data and no accounts, set `ATLAS_ENABLE_SIMULATED_PROVIDERS=1` in `.env`.

## Stopping outreach

- **Settings › Pause all** stops every project and cancels emails that haven't gone out. **Resume** clears it.
- **Integrations › Disconnect** revokes the Gmail token.

## Development

| Command | What it does |
|---|---|
| `pnpm dev` / `pnpm worker:dev` | Web app and worker with reload |
| `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm build` | Checks (also run in CI) |
| `pnpm db:migrate` | Apply migrations |

Tests need Postgres at `TEST_DATABASE_URL` (default `postgres://postgres@localhost:5432/atlas_test`).

## Docs

- [SETUP.md](SETUP.md): installation, Google OAuth, Codex
- [ARCHITECTURE.md](ARCHITECTURE.md): components, data model, goal loop, outbox
- [SECURITY.md](SECURITY.md): threat model and safeguards
- [REMEDIATION.md](REMEDIATION.md): audit findings, what's fixed and tested, what's verified live, resources created
