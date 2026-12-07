// Release safety: the code knows exactly which migrations it needs, and can tell when the database is behind or ahead.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { MIGRATIONS, SCHEMA_HEAD } from "../src/db/manifest";
import { destructiveStatements, schemaStatus, workerMatches, workerVersion } from "../src/db/schema";
import { freshDb } from "./helpers";

const dir = resolve(__dirname, "../../../supabase/migrations");
let sql: Sql;

beforeAll(async () => {
  sql = await freshDb();
});
afterAll(async () => {
  await sql?.end();
});

describe("migration manifest", () => {
  it("lists every migration file, in order", () => {
    expect([...MIGRATIONS]).toEqual(readdirSync(dir).filter((f) => f.endsWith(".sql")).sort());
  });

  it("no migration removes or rewrites data without a reviewed marker", () => {
    for (const f of MIGRATIONS) expect([f, destructiveStatements(readFileSync(resolve(dir, f), "utf8"))]).toEqual([f, []]);
  });

  it("spots destructive statements, and accepts them only when marked as reviewed", () => {
    expect(destructiveStatements("alter table x add column y int;")).toEqual([]);
    expect(destructiveStatements("alter table x drop constraint if exists c;")).toEqual([]);
    expect(destructiveStatements("drop table x;")).toHaveLength(1);
    expect(destructiveStatements("alter table x drop column y;")).toHaveLength(1);
    expect(destructiveStatements("delete from x where true;")).toHaveLength(1);
    expect(destructiveStatements("alter table x rename to z;")).toHaveLength(1);
    expect(destructiveStatements("-- drop table x is only a comment")).toEqual([]);
    expect(destructiveStatements("-- atlas: destructive change reviewed\ndrop table x;")).toEqual([]);
  });
});

describe("schemaStatus", () => {
  it("is current on a fully migrated database", async () => {
    const s = await schemaStatus(sql);
    expect(s).toMatchObject({ ok: true, missing: [], newer: [], head: SCHEMA_HEAD, dbHead: SCHEMA_HEAD });
  });

  it("names what is missing, in order, and what is newer than this code", async () => {
    await sql.begin(async (tx) => {
      await tx`delete from atlas_migrations where name = any(${[MIGRATIONS[18], MIGRATIONS[19]]})`;
      await tx`insert into atlas_migrations (name) values ('9999_from_the_future.sql')`;
      const s = await schemaStatus(tx);
      expect(s.ok).toBe(false);
      expect(s.missing).toEqual([MIGRATIONS[18], MIGRATIONS[19]]);
      expect(s.newer).toEqual(["9999_from_the_future.sql"]);
      throw new Error("rollback");
    }).catch((e) => { if ((e as Error).message !== "rollback") throw e; });
    expect((await schemaStatus(sql)).ok).toBe(true);
  });
});

describe("worker version", () => {
  it("matches only a worker on the same database version", () => {
    expect(workerMatches(workerVersion())).toBe(true);
    expect(workerMatches("schema:0011_intros_briefs.sql git:abc1234")).toBe(false);
    expect(workerMatches("0.1.0")).toBe(false); // workers from before versions were reported are older
  });
});
