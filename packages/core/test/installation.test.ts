import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { migrate } from "../src/db/migrate";
import { bindInstallation, readLocalInstall, writeLocalInstall } from "../src/db/installation";

let sql: Sql;
const newFolder = () => { process.env.ATLAS_DATA_DIR = mkdtempSync(join(tmpdir(), "atlas-install-")); };
async function resetDb() {
  await sql.unsafe("drop schema public cascade; create schema public;");
  await migrate(sql);
}

beforeAll(async () => { sql = await freshDb(); });
beforeEach(async () => { await resetDb(); newFolder(); });
afterAll(async () => { delete process.env.ATLAS_DATA_DIR; await sql.end(); });

describe("one database per installation", () => {
  it("a new installation claims a new database and remembers it", async () => {
    const id = writeLocalInstall();
    expect(await bindInstallation(sql)).toEqual({ id, status: "new" });
    expect(await bindInstallation(sql)).toEqual({ id, status: "ok" }); // restart
    const [row] = await sql`select id, bound_at, key_check from installation`;
    expect(row.id).toBe(id);
    expect(row.key_check).toMatch(/^v1\./);
  });

  it("a second installation pointed at the same database is refused", async () => {
    writeLocalInstall();
    await bindInstallation(sql);
    newFolder();
    writeLocalInstall(); // someone else's folder, same DATABASE_URL
    await expect(bindInstallation(sql)).rejects.toThrow(/belongs to a different Atlas installation/);
  });

  it("a fresh folder can't silently take over an existing database", async () => {
    writeLocalInstall();
    await bindInstallation(sql);
    newFolder(); // a fresh clone with a copied .env and no install.json
    await expect(bindInstallation(sql)).rejects.toThrow(/--adopt/);
    expect(readLocalInstall()).toBeNull();
    const r = await bindInstallation(sql, { adopt: true });
    expect(r.status).toBe("adopted");
    expect(readLocalInstall()?.id).toBe(r.id);
  });

  it("a folder that already ran Atlas before installation ids is linked to its database automatically", async () => {
    await sql`update installation set bound_at = now()`; // database in use, folder has history but no install.json
    mkdirSync(join(process.env.ATLAS_DATA_DIR!, "logs"), { recursive: true });
    writeFileSync(join(process.env.ATLAS_DATA_DIR!, "logs", "worker.log"), "old log\n");
    expect((await bindInstallation(sql)).status).toBe("adopted");
  });

  it("the wrong encryption key is refused before anything reads secrets", async () => {
    writeLocalInstall();
    await bindInstallation(sql);
    const original = process.env.ATLAS_ENCRYPTION_KEY;
    process.env.ATLAS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    try {
      await expect(bindInstallation(sql)).rejects.toThrow(/not the key this database was set up with/);
    } finally {
      process.env.ATLAS_ENCRYPTION_KEY = original;
    }
    expect((await bindInstallation(sql)).status).toBe("ok");
  });
});
