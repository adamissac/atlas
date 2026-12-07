import type { Db } from "./client";
import { MIGRATIONS, SCHEMA_HEAD } from "./manifest";

export type SchemaStatus = {
  /** Every migration this code needs is applied. */
  ok: boolean;
  /** Migrations this code needs that the database doesn't have yet, in order. */
  missing: string[];
  /** Migrations the database has that this code doesn't know (the database is newer than this code). */
  newer: string[];
  /** Newest migration this code needs. */
  head: string;
  /** Newest migration applied to the database. */
  dbHead: string | null;
};

/** Compares the migrations this code expects (manifest.ts) with the ones recorded in the database. Read-only. */
export async function schemaStatus(sql: Db): Promise<SchemaStatus> {
  const [t] = await sql<{ ok: boolean }[]>`select to_regclass('atlas_migrations') is not null as ok`;
  const applied = t.ok ? (await sql<{ name: string }[]>`select name from atlas_migrations`).map((r) => r.name).sort() : [];
  const have = new Set(applied);
  const known = new Set<string>(MIGRATIONS);
  const missing = MIGRATIONS.filter((m) => !have.has(m));
  const newer = applied.filter((n) => !known.has(n));
  return { ok: missing.length === 0, missing, newer, head: SCHEMA_HEAD, dbHead: applied.at(-1) ?? null };
}

let cached: { at: number; value: SchemaStatus } | null = null;

/** schemaStatus, remembered for a short while so every page view doesn't ask again. Only a passing result is kept. */
export async function cachedSchemaStatus(sql: Db, ttlMs = 60_000): Promise<SchemaStatus> {
  if (cached && Date.now() - cached.at < ttlMs) return cached.value;
  const value = await schemaStatus(sql);
  cached = value.ok ? { at: Date.now(), value } : null;
  return value;
}

/** True when a worker's reported version runs the same database version as this code. */
export function workerMatches(version: string | null | undefined) {
  const m = /schema:(\S+)/.exec(version ?? "");
  return !!m && m[1] === SCHEMA_HEAD; // a worker that reports no schema predates this check, so it is older
}

/** The version string a worker reports in its heartbeat. */
export function workerVersion() {
  const sha = process.env.ATLAS_GIT_SHA || "";
  return `schema:${SCHEMA_HEAD}${sha ? ` git:${sha.slice(0, 7)}` : ""}`;
}

/** Statements that remove or rewrite existing data. A migration may use them only if it says so on purpose. */
const DESTRUCTIVE = /\b(drop\s+(table|column|schema|view|function|type)|truncate|alter\s+table\s+\S+\s+rename|delete\s+from)\b/i;
export const DESTRUCTIVE_OK = "-- atlas: destructive change reviewed";

export function destructiveStatements(body: string): string[] {
  const out: string[] = [];
  if (body.includes(DESTRUCTIVE_OK)) return out;
  for (const raw of body.split("\n")) {
    const line = raw.replace(/--.*$/, "");
    if (DESTRUCTIVE.test(line)) out.push(raw.trim());
  }
  return out;
}
