#!/usr/bin/env node
/**
 * First-time setup: creates .env (if missing) with a fresh encryption key, then runs database migrations.
 * Never overwrites existing secrets. Usage: pnpm bootstrap [--database-url postgres://...] [--app-url http://localhost:3000]
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { execSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envPath = resolve(root, ".env");
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

const current = existsSync(envPath) ? readFileSync(envPath, "utf8") : "";
const has = (k) => new RegExp(`^${k}=.+`, "m").test(current);
const additions = [];
const add = (k, v, comment) => { if (!has(k)) additions.push(`${comment ? `# ${comment}\n` : ""}${k}=${v}`); };

add("ATLAS_PRODUCT_NAME", "Atlas", "Display name of the app (configurable)");
add("DATABASE_URL", arg("--database-url") ?? process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/atlas", "Postgres connection string (local Postgres or Supabase)");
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

try {
  execSync("pnpm --filter @atlas/core migrate", { cwd: root, stdio: "inherit" });
  console.log("✓ Database migrated");
} catch {
  console.error("✗ Migration failed. Check DATABASE_URL in .env and that Postgres is running.");
  process.exit(1);
}
console.log("\nNext: `pnpm dev` (web app) and `pnpm worker:dev` (worker), then open the app URL to create your owner account.");
