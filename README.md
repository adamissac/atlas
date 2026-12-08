# Atlas

A personal AI assistant with an organized workspace behind it. You say what you want in your own words ("find more profs like the ones we did before and be hella nice"). Atlas reads it, shows what it understood, researches people or opportunities on the public web, checks what it found, and drafts emails that are personal to both sides. Nothing is sent without your approval of that exact email. **Ask Atlas** (⌘J) is on every page: it sees what you are looking at, answers from your real records, remembers what you tell it, and can act inside Atlas. A **worker** on your computer does the AI work with your ChatGPT plan.

## Install and run (macOS)

```bash
git clone --branch remediation https://github.com/adamissac/atlas
cd atlas
./atlas setup      # installs what's missing (asks first), sets up this installation, starts it, opens your browser
```

Then create your owner account and follow **Settings › Setup**, then add your résumé and links in **Library › Memory**. Daily use: `./atlas start`, `./atlas stop`, or `./atlas app` for a double-clickable Atlas.app. All commands: SETUP.md §1.

Everything stays on your computer: the web app listens on 127.0.0.1 only, and each installation has its own database, encryption key and files.

## Connect

| | How | Cost |
|---|---|---|
| **Gmail** | Create your own Google OAuth client (Desktop app, SETUP.md §2), upload its JSON in Settings › Connections, then Connect Gmail | Free |
| **ChatGPT**, the default AI | Settings › Connections › Continue with ChatGPT (open Atlas on this computer) | Your ChatGPT plan's usage |
| **OpenAI API** (optional) | Settings › Connections › paste a key; each project needs a spending limit | Paid per token |

Not implemented: Outlook, Google Sheets sync (use the Excel/CSV export).

To try Atlas with fictional data and no accounts, set `ATLAS_ENABLE_SIMULATED_PROVIDERS=1` in `.env`.

## Stopping outreach

- **Settings › Pause all** stops every project and cancels emails that haven't gone out. **Resume** clears it.
- **Settings › Connections › Disconnect** revokes the Gmail token.

## Development

| Command | What it does |
|---|---|
| `pnpm dev` / `pnpm worker:dev` | Web app and worker with reload |
| `pnpm typecheck` / `pnpm lint` / `pnpm test` / `pnpm build` | Checks (also run in CI) |
| `pnpm db:migrate` | Apply migrations |

Tests need Postgres at `TEST_DATABASE_URL` (default `postgres://postgres@localhost:5432/atlas_test`).

## Atlas 2.0 (in progress, local demo only)

Branch `feature/atlas-intelligence-tasks` adds Atlas's own models (open weights on your Mac, `pnpm models`) and
**Tasks**: Atlas fills in a web form in its own browser and stops for your OK before anything is sent. It works on a
fictional test site today. It is not deployed, not sandboxed for hostile sites, and Outreach still uses ChatGPT.

- [ATLAS_2_PROGRESS.md](ATLAS_2_PROGRESS.md): what is real, what is not, with the evidence
- [RUNBOOK.md](RUNBOOK.md): start, stop, test, stuck tasks, rollback, what needs your approval
- [MODEL_CARD.md](MODEL_CARD.md): exact models, licences and limits
- [SECURITY.md](SECURITY.md#tasks-threat-model-atlas-20): Tasks threat model, including what is not implemented
- [docs/atlas2/HOSTING_COSTS.md](docs/atlas2/HOSTING_COSTS.md): what hosting would cost (nothing was rented)

## Docs

- [SETUP.md](SETUP.md): installation, Google OAuth, Codex
- [ARCHITECTURE.md](ARCHITECTURE.md): components, data model, goal loop, outbox
- [SECURITY.md](SECURITY.md): threat model and safeguards
- [PRODUCT_CONTRACT.md](PRODUCT_CONTRACT.md): what Atlas is meant to be (the source of truth for product decisions)
- [CHECKLIST.md](CHECKLIST.md): each contract item, and whether it works today
- [STATUS.md](STATUS.md): running log between sessions
- `docs/history/`: earlier audits and plans, kept for the record (superseded)
