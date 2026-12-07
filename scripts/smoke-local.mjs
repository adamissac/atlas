// The release rehearsal, on an isolated local database (never real data):
//   1. a database stopped at an older migration (SMOKE_FROM, default 0006_project_workflows.sql) with fictional data,
//   2. the same release step a hosted build runs (back up, migrate in order, re-check),
//   3. the production build of the website plus the worker, with the simulated AI and mailbox,
//   4. the signed-in smoke test of all six places, Ask Atlas included,
//   5. a check that the fictional data is all still there.
//   pnpm smoke:local         (SMOKE_FROM=0011_intros_briefs.sql to start elsewhere; SMOKE_SKIP_BUILD=1 to reuse a build)
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DB = process.env.SMOKE_DATABASE_URL || "postgres://postgres:postgres@localhost:5432/atlas_smoke";
if (!/@(localhost|127\.0\.0\.1)[:/].*\/atlas_smoke$/.test(DB)) throw new Error("refusing: SMOKE_DATABASE_URL must be a local database named atlas_smoke");
const FROM = process.env.SMOKE_FROM || "0006_project_workflows.sql";
const PORT = 3233, URL_ = `http://localhost:${PORT}`, PASSWORD = "smoke-test-password-1";
const data = mkdtempSync(join(tmpdir(), "atlas-smoke-"));
const env = { ...process.env, DATABASE_URL: DB, ATLAS_ENABLE_SIMULATED_PROVIDERS: "1", ATLAS_DATA_DIR: data, ATLAS_STORAGE_DRIVER: "local",
  ATLAS_STORAGE_DIR: join(data, "storage"), ATLAS_APP_URL: URL_, ATLAS_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"), ATLAS_HOSTED: "", VERCEL: "", SMOKE_PASSWORD: PASSWORD };
const psql = (url, ...args) => execFileSync("psql", [url, "-qAt", "-v", "ON_ERROR_STOP=1", ...args], { encoding: "utf8" }).trim();
const say = (s) => console.log(`· ${s}`);

say(`database at ${FROM}, with fictional data`);
const admin = DB.replace(/\/atlas_smoke$/, "/postgres");
psql(admin, "-c", "drop database if exists atlas_smoke");
psql(admin, "-c", "create database atlas_smoke");
psql(DB, "-c", "create table atlas_migrations (name text primary key, applied_at timestamptz not null default now())");
for (const f of readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort()) {
  psql(DB, "-1", "-f", `supabase/migrations/${f}`);
  psql(DB, "-c", `insert into atlas_migrations (name) values ('${f}')`);
  if (f === FROM) break;
}
execFileSync("node", ["--import", "tsx", "../../scripts/seed-old-db.mts"], { cwd: "packages/core", env, stdio: "inherit" });
const counts = () => psql(DB, "-c", "select (select count(*) from users)||','||(select count(*) from projects)||','||(select count(*) from contacts)||','||(select count(*) from email_drafts)||','||(select count(*) from draft_versions)||','||(select count(*) from email_messages)||','||(select count(*) from profile_facts)||','||(select count(*) from documents)");
const before = counts();

say("release step (as on a hosted build)");
execFileSync("pnpm", ["-s", "release"], { cwd: "packages/core", env: { ...env, VERCEL: "1", VERCEL_ENV: "preview", ATLAS_AUTO_MIGRATE: "1" }, stdio: "inherit" });

if (process.env.SMOKE_SKIP_BUILD !== "1") {
  say("production build");
  execFileSync("npx", ["next", "build"], { cwd: "apps/web", env, stdio: "ignore" });
}
say("start the website and the worker");
const procs = [
  spawn("npx", ["next", "start", "-p", String(PORT)], { cwd: "apps/web", env, stdio: "ignore", detached: true }),
  spawn("node", ["--import", "tsx", "src/index.ts"], { cwd: "apps/worker", env, stdio: "ignore", detached: true }),
];
const stop = () => procs.forEach((p) => { try { process.kill(-p.pid); } catch { /* gone */ } });
process.on("exit", stop);
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${URL_}/api/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 1000)); }

say("signed-in smoke test");
let code = 0;
try {
  execFileSync("node", ["scripts/smoke.mjs"], { env: { ...env, SMOKE_URL: URL_, SMOKE_EMAIL: "owner@example.test", SMOKE_PASSWORD: PASSWORD, SMOKE_ASK: "1" }, stdio: "inherit" });
} catch { code = 1; }

const after = counts();
const kept = after.split(",").every((n, i) => Number(n) >= Number(before.split(",")[i]));
console.log(`${kept ? "✓" : "✗"} fictional data kept through the upgrade (before ${before}, after ${after})`);
stop();
process.exit(code || (kept ? 0 : 1));
