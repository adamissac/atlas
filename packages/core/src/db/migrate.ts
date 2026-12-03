import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { repoRoot } from "../config";
import type { Sql } from "./client";

/**
 * Applies pending migrations. Each migration runs in its own transaction holding a Postgres advisory lock,
 * and re-checks whether it was applied, so a web server and a worker starting together cannot both apply it.
 */
export async function migrate(sql: Sql, dir = resolve(repoRoot(), "supabase/migrations")) {
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(727274)`;
    await tx`create table if not exists atlas_migrations (name text primary key, applied_at timestamptz not null default now())`;
  });
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const ran: string[] = [];
  for (const f of files) {
    const body = readFileSync(resolve(dir, f), "utf8");
    const applied = await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(727274)`;
      const [done] = await tx`select 1 from atlas_migrations where name = ${f}`;
      if (done) return false;
      await tx.unsafe(body);
      await tx`insert into atlas_migrations (name) values (${f})`;
      return true;
    });
    if (applied) ran.push(f);
  }
  return ran;
}
