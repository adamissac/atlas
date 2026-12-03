#!/usr/bin/env node
/**
 * First-time setup: creates .env (if missing) with a fresh encryption key, then runs database migrations.
 * Never overwrites existing secrets. Usage: pnpm bootstrap [--database-url postgres://...] [--app-url http://localhost:3000]
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { execFileSync, execSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { userInfo } from "node:os";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(root, ".env");
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

const current = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
const has = (k) => new RegExp(`^${k}=.+`, "m").test(current);
const additions = [];
const add = (k, v, comment) => { if (!has(k)) additions.push(`${comment ? `# ${comment}\n` : ""}${k}=${v}`); };

// Homebrew/Postgres.app on a Mac create a superuser named after your Mac account, not "postgres".
function defaultDb() {
  const user = process.platform === "darwin" ? userInfo().username : "postgres";
  return `postgres://${user}@localhost:5432/atlas`;
}

add("ATLAS_PRODUCT_NAME", "Atlas", "Display name of the app (configurable)");
add("DATABASE_URL", arg("--database-url") ?? process.env.DATABASE_URL ?? defaultDb(), "Postgres connection string (local Postgres or Supabase)");
add("ATLAS_APP_URL", arg("--app-url") ?? "http://localhost:3000", "Public URL of the web app (used for OAuth redirects)");
add("ATLAS_ENCRYPTION_KEY", randomBytes(32).toString("base64"), "32-byte key for encrypting OAuth tokens and API keys. Back it up; losing it means reconnecting integrations.");
add("ATLAS_STORAGE_DRIVER", "local", "local | supabase");
add("GOOGLE_CLIENT_ID", "", "Google OAuth client (see SETUP.md)");
add("GOOGLE_CLIENT_SECRET", "");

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

