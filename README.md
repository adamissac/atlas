# Atlas

A personal AI workflow and outreach platform. You define **projects** (an objective, a master prompt, target criteria, your files and limits). A durable **worker** runs each project's goal loop: it researches candidates, verifies them against primary sources, writes individually personalized emails with your real attachments, and puts every email in an **approval queue**. Nothing is sent until you approve that exact version and click send. Replies are synced, associated with the right project and classified.

The product name is configurable (`ATLAS_PRODUCT_NAME`).

## Quick start (local)

Requirements: Node 22+, pnpm 10+, PostgreSQL 15+ (or a Supabase project).

```bash
pnpm install
pnpm bootstrap          # creates .env with a fresh encryption key, runs migrations
pnpm dev                # web app on http://localhost:3000
pnpm worker:dev         # in a second terminal: the worker that runs agents and sends approved mail
```

Open http://localhost:3000, create your owner account, and follow the setup checklist (`/onboarding`).

To try everything without real accounts, add `ATLAS_ENABLE_SIMULATED_PROVIDERS=1` to `.env`: a simulated AI provider and mailbox with fictional data become available. They never contact anyone.

## What you need to connect for real use

| | How | Cost |
|---|---|---|
| **Gmail** | Create a Google OAuth client (SETUP.md §2), then Integrations → Connect Gmail | Free |
| **Codex (default AI)** | On the worker machine: `codex login` (uses your ChatGPT plan), then Integrations → Check now | Included in your ChatGPT plan's Codex limits |
| **OpenAI API (optional)** | Integrations → paste an API key; set a per-project budget | Paid per token |

## Commands

| Command | What it does |
|---|---|
| `pnpm bootstrap` | Create/complete `.env` and migrate the database |
| `pnpm dev` / `pnpm build` / `pnpm start` | Web app |
| `pnpm worker:dev` / `pnpm worker:start` | Worker |
| `pnpm db:migrate` | Apply migrations |
| `pnpm test` | Unit + integration tests (needs Postgres; uses `TEST_DATABASE_URL`, default `postgres://postgres@localhost:5432/atlas_test`) |
| `pnpm typecheck` | Type-check all packages |
| `scripts/launchd.sh install` | macOS: run web app + worker in the background at login |

## Stopping everything

- **Pause all workflows:** Settings → *Pause all workflows* (pauses every project and cancels sends that haven't started).
- **Stop the worker:** Ctrl-C, or `scripts/launchd.sh uninstall`. Queued work waits safely in the database.
- **Revoke Gmail:** Integrations → Disconnect (revokes the token), or https://myaccount.google.com/permissions.

## Documentation

- [SETUP.md](SETUP.md): installation, Google OAuth, Codex, deployment
- [ARCHITECTURE.md](ARCHITECTURE.md): components, data model, goal loop, outbox
- [SECURITY.md](SECURITY.md): threat model and safeguards
- [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md): what works, what's verified, what's missing
- [DEVELOPMENT_STATE.md](DEVELOPMENT_STATE.md): resources created, current state, next steps
