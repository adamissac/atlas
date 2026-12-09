import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createSql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner, login, LOGIN_FAILURE_LIMIT, TooManyAttemptsError } from "../src/domain/auth";

let sql: Sql;
beforeAll(async () => {
  sql = await freshDb();
  await createOwner(sql, { email: "me@example.com", password: "correct horse battery", name: "Me" });
});
afterAll(async () => sql?.end());

describe("hosted single-user safety", () => {
  it("hosted, Atlas's models count as online only while the Mac reports them", async () => {
    const { setDb } = await import("../src/db/client");
    const { atlasModelsOnline } = await import("../src/ai/atlas");
    const { heartbeat } = await import("../src/workflow/queue");
    setDb(sql);
    process.env.ATLAS_HOSTED = "1";
    try {
      expect(await atlasModelsOnline()).toBe(false);
      await heartbeat(sql, { workerId: "mac-tasks", hostname: "mac", mode: "tasks", version: "t", capabilities: { browser: true, models: true }, activeJobs: 0 });
      expect(await atlasModelsOnline()).toBe(true);
      await sql`update worker_heartbeats set last_seen_at = now() - interval '2 minutes' where worker_id = 'mac-tasks'`;
      expect(await atlasModelsOnline()).toBe(false);
    } finally { delete process.env.ATLAS_HOSTED; }
  });

  it("every public table has row level security enabled", async () => {
    const off = await sql`select tablename from pg_tables where schemaname = 'public' and not rowsecurity`;
    expect(off.map((r) => r.tablename)).toEqual([]);
  });

  it("locks sign-in after repeated failures, counted in the database", async () => {
    for (let i = 0; i < LOGIN_FAILURE_LIMIT; i++) expect(await login(sql, "me@example.com", "wrong password")).toBeNull();
    await expect(login(sql, "me@example.com", "correct horse battery")).rejects.toBeInstanceOf(TooManyAttemptsError);
    await sql`update audit_logs set created_at = now() - interval '16 minutes' where action = 'login.failed'`;
    expect(await login(sql, "me@example.com", "correct horse battery")).toBeTruthy();
  });

  it("keeps at most 3 connections per process on Supabase's session pooler", () => {
    const o = (u: string) => (createSql(u, 10) as unknown as { options: { max: number } }).options.max;
    expect(o("postgres://u:p@aws-2-us-east-1.pooler.supabase.com:5432/postgres")).toBe(3);
    expect(o("postgres://u:p@aws-2-us-east-1.pooler.supabase.com:6543/postgres")).toBe(10);
  });

  it("accepts a Supabase pooler URL with its extra query parameters", async () => {
    const s = createSql("postgres://u:p@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x", 1);
    const o = (s as unknown as { options: { prepare: boolean; connection?: Record<string, unknown> } }).options;
    expect(o.prepare).toBe(false);
    expect(o.connection?.supa).toBeUndefined();
    await s.end();
  });
});
