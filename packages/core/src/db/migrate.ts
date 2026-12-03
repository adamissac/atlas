import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { repoRoot } from "../config";
import type { Sql } from "./client";

export async function migrate(sql: Sql, dir = resolve(repoRoot(), "supabase/migrations")) {
  await sql`create table if not exists atlas_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const applied = new Set((await sql<{ name: string }[]>`select name from atlas_migrations`).map((r) => r.name));
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const ran: string[] = [];
  for (const f of files) {
    if (applied.has(f)) continue;
    const body = readFileSync(resolve(dir, f), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`insert into atlas_migrations (name) values (${f})`;
    });
    ran.push(f);
  }
  return ran;
}
