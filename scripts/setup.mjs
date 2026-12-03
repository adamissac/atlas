#!/usr/bin/env node
/**
 * First-time setup: gives this folder its own installation id (.atlas/install.json), creates .env (if missing) with a
 * fresh encryption key and its own database name, creates that database, then runs migrations.
 * Never overwrites existing secrets. Usage: pnpm bootstrap [--database-url postgres://...] [--app-url http://localhost:3000]
 */
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { execFileSync, execSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { userInfo } from "node:os";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(root, ".env");
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

const current = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";

// A brand-new folder gets its own installation id. (A folder that already has .env keeps its database; the start-up
// check links them, see packages/core/src/db/installation.ts.)
const installPath = resolve(root, ".atlas/install.json");
let installId = existsSync(installPath) ? JSON.parse(readFileSync(installPath, "utf8")).id : null;
if (!installId && !current) {
  installId = randomUUID();
  mkdirSync(resolve(root, ".atlas"), { recursive: true, mode: 0o700 });
  writeFileSync(installPath, JSON.stringify({ id: installId, created_at: new Date().toISOString() }, null, 2) + "\n", { mode: 0o600 });
  console.log(`✓ New Atlas installation ${installId.slice(0, 8)}`);
}
const has = (k) => new RegExp(`^${k}=.+`, "m").test(current);
const additions = [];
const add = (k, v, comment) => { if (!has(k)) additions.push(`${comment ? `# ${comment}\n` : ""}${k}=${v}`); };

// Homebrew/Postgres.app on a Mac create a superuser named after your Mac account, not "postgres".
// Each installation gets its own database name, so two installations on one computer never share data.
function defaultDb() {
  const user = process.platform === "darwin" ? userInfo().username : "postgres";
  const name = installId ? `atlas_${installId.replace(/-/g, "").slice(0, 8)}` : "atlas";
  return `postgres://${encodeURIComponent(user)}@localhost:5432/${name}`;
}

add("ATLAS_PRODUCT_NAME", "Atlas", "Display name of the app (configurable)");
// Deliberately not taken from the shell environment: a new installation must never pick up someone else's database.
add("DATABASE_URL", arg("--database-url") ?? defaultDb(), "Postgres connection string (this installation's own database)");
const port = /^[0-9]{2,5}$/.test(process.env.ATLAS_PORT ?? "") ? process.env.ATLAS_PORT : "3000";
add("ATLAS_PORT", port, "Port of the web app (127.0.0.1 only)");
add("ATLAS_APP_URL", arg("--app-url") ?? `http://localhost:${port}`, "URL of the web app (used for OAuth redirects)");
add("ATLAS_ENCRYPTION_KEY", randomBytes(32).toString("base64"), "32-byte key for encrypting OAuth tokens and API keys. Back it up; losing it means reconnecting integrations.");
add("ATLAS_STORAGE_DRIVER", "local", "local | supabase");

if (additions.length) {
  writeFileSync(envPath, (current && !current.endsWith("\n") ? current + "\n" : current) + additions.join("\n") + "\n");
  chmodSync(envPath, 0o600);
  console.log(`✓ ${current ? "Updated" : "Created"} .env (${additions.length} new setting(s); existing values untouched)`);
} else console.log("✓ .env already complete");

// First run on a local Postgres: create the database if it's missing (ignored if it exists).
const dbUrl = (readFileSync(envPath, "utf8").match(/^DATABASE_URL=(.+)$/m) ?? [])[1] ?? "";
try {
  const parsed = new URL(dbUrl);
  if (["localhost", "127.0.0.1"].includes(parsed.hostname)) {
    const name = decodeURIComponent(parsed.pathname.slice(1));
    if (/^[a-zA-Z0-9_-]+$/.test(name)) {
      parsed.pathname = "/postgres";
      execFileSync("createdb", ["--maintenance-db", parsed.toString(), "--", name], { stdio: "ignore" });
    }
  }
} catch { /* database already exists, or createdb unavailable; migration will report errors */ }

try {
  execSync("pnpm --filter @atlas/core migrate", { cwd: root, stdio: "inherit" });
  console.log("✓ Database migrated");
} catch {
  console.error("✗ Migration failed. Check DATABASE_URL in .env and that Postgres is running.");
  process.exit(1);
}

