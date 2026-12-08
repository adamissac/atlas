import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createSql, setDb, type Sql } from "../src/db/client";
import { migrate } from "../src/db/migrate";

export const TEST_DB = process.env.TEST_DATABASE_URL || "postgres://postgres@localhost:5432/atlas_test";

export function testEnv() {
  process.env.ATLAS_ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
  process.env.ATLAS_STORAGE_DRIVER = "local"; // whatever .env says: tests never write to the owner's cloud storage
  process.env.ATLAS_STORAGE_DIR = mkdtempSync(join(tmpdir(), "atlas-test-storage-"));
  process.env.ATLAS_DATA_DIR ??= mkdtempSync(join(tmpdir(), "atlas-test-data-"));
  process.env.ATLAS_ENABLE_SIMULATED_PROVIDERS = "1";
  process.env.DATABASE_URL = TEST_DB;
}

export async function freshDb(): Promise<Sql> {
  testEnv();
  const sql = createSql(TEST_DB, 5);
  await sql.unsafe("drop schema public cascade; create schema public;");
  await migrate(sql);
  setDb(sql);
  return sql;
}

/** Build a small but valid single-page PDF containing the given text lines. */
export function makePdf(lines: string[]): Buffer {
  const content = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${l.replace(/[()\\]/g, "")}) Tj T*`).join(" ")} ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
