/**
 * Runs before every hosted build (apps/web `build`), so new code never goes live on a database it doesn't fit.
 *
 *   1. No database for this deployment: a preview may build without one; a production build may not.
 *   2. The encryption key must open this database's key check (otherwise this is the wrong database or the wrong key).
 *   3. Up to date: continue.
 *   4. Missing migrations:
 *      - any that remove or rewrite data (drop, truncate, rename, delete) stop the build unless marked as reviewed;
 *      - without ATLAS_AUTO_MIGRATE=1 on this deployment the build stops and lists them;
 *      - with it, every table is first copied into a backup schema (atlas_backup_<time>, newest 3 kept), then the
 *        migrations run in order (each in its own transaction, under the same lock the worker uses) and are re-checked.
 *
 * Locally (no VERCEL) it does nothing unless run with --check, which only reports. Exit 1 = the build must stop.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadEnv, repoRoot } from "../config";
import { decrypt } from "../security/crypto";
import { createSql, type Sql } from "./client";
import { migrate } from "./migrate";
import { destructiveStatements, schemaStatus } from "./schema";

const KEEP_BACKUPS = 3;
const MAX_BACKUP_BYTES = 300 * 1024 * 1024;
const checkOnly = process.argv.includes("--check");
const say = (m: string) => console.log(`[atlas release] ${m}`);
class Stop extends Error {}

async function backup(sql: Sql) {
  const [size] = await sql<{ bytes: string }[]>`select coalesce(sum(pg_total_relation_size(format('%I.%I', schemaname, tablename)::regclass)), 0)::text as bytes
    from pg_tables where schemaname = current_schema()`;
  if (Number(size.bytes) > MAX_BACKUP_BYTES) {
    throw new Stop(`The database is ${Math.round(Number(size.bytes) / 1e6)} MB, too big for an automatic copy. Take a backup by hand (pg_dump), then redeploy with ATLAS_SKIP_BACKUP=1.`);
  }
  const name = `atlas_backup_${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
  const tables = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(727274)`;
    await tx.unsafe(`create schema ${name}`);
    const ts = await tx<{ t: string }[]>`select tablename as t from pg_tables where schemaname = current_schema() order by 1`;
    const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
    for (const { t } of ts) await tx.unsafe(`create table ${name}.${q(t)} as table ${q(t)}`);
    // Keep backups out of Supabase's Data API (no-op on a plain Postgres).
    await tx.unsafe(`do $$ begin if exists (select 1 from pg_roles where rolname = 'anon') then
      revoke all on schema ${name} from anon, authenticated; end if; end $$`);
    return ts.length;
  });
  const old = await sql<{ n: string }[]>`select nspname as n from pg_namespace where nspname like 'atlas\\_backup\\_%' order by nspname desc offset ${KEEP_BACKUPS}`;
  for (const { n } of old) await sql.unsafe(`drop schema ${n} cascade`);
  say(`Backed up ${tables} tables to schema ${name} (keeping the newest ${KEEP_BACKUPS}).`);
  return name;
}

async function main() {
  loadEnv();
  if (!process.env.VERCEL && !checkOnly) return;
  const production = process.env.VERCEL_ENV === "production";
  const url = process.env.DATABASE_URL;
  if (!url) {
    if (production) throw new Stop("This production deployment has no DATABASE_URL. Add the database settings to the Production environment first.");
    say("No DATABASE_URL for this deployment; skipping the database check (the site will say it isn't set up).");
    return;
  }
  const sql = createSql(url, 1);
  try {
    const [inst] = await sql<{ key_check: string | null }[]>`select key_check from installation limit 1`.catch(() => [] as { key_check: string | null }[]);
    if (inst?.key_check) {
      if (!process.env.ATLAS_ENCRYPTION_KEY) throw new Stop("This deployment has a database but no ATLAS_ENCRYPTION_KEY, so it couldn't read saved sign-ins. Add it next to DATABASE_URL.");
      let ok = false;
      try { ok = decrypt(inst.key_check) === "atlas-key-check"; } catch { ok = false; }
      if (!ok) throw new Stop("ATLAS_ENCRYPTION_KEY doesn't open this database's key check: this deployment points at the wrong database or has the wrong key. Nothing was changed.");
    }
    const before = await schemaStatus(sql);
    if (before.newer.length) say(`Note: the database has migrations this code doesn't know (${before.newer.join(", ")}): it is newer than this code.`);
    if (before.ok) {
      say(`Database is up to date (${before.dbHead}).`);
      return;
    }
    say(`Database is at ${before.dbHead ?? "nothing"}; this code needs: ${before.missing.join(", ")}`);
    const dir = resolve(repoRoot(), "supabase/migrations");
    for (const f of before.missing) {
      const bad = destructiveStatements(readFileSync(resolve(dir, f), "utf8"));
      if (bad.length) throw new Stop(`${f} removes or rewrites data (${bad[0]}). It needs a person to review it and mark it "-- atlas: destructive change reviewed".`);
    }
    if (checkOnly) return;
    if (process.env.ATLAS_AUTO_MIGRATE !== "1") {
      throw new Stop("Automatic database updates are off for this deployment (ATLAS_AUTO_MIGRATE is not 1), so this build stops here and the current site stays up. Turn them on, or run ./atlas update on the Mac, then redeploy.");
    }
    if (process.env.ATLAS_SKIP_BACKUP !== "1") await backup(sql);
    const ran = await migrate(sql, dir);
    const after = await schemaStatus(sql);
    if (!after.ok) throw new Stop(`Still missing after migrating: ${after.missing.join(", ")}`);
    say(`Applied ${ran.length ? ran.join(", ") : "nothing (another process already had)"}. Database is at ${after.dbHead}.`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((e) => {
  console.error(`[atlas release] ✗ ${e instanceof Stop ? e.message : (e as Error).stack ?? e}`);
  process.exitCode = 1;
});
