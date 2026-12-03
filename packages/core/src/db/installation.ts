import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "../config";
import { decrypt, encrypt } from "../security/crypto";
import type { Db } from "./client";

/**
 * One Atlas installation = one folder (.atlas/install.json) + one database + one encryption key.
 * bindInstallation() runs at every start, after migrations, and refuses to continue when the database belongs to a
 * different installation or the key doesn't match, so two installations can never share data by accident.
 */
const KEY_CHECK = "atlas-key-check";

export class InstallationError extends Error {}

export const installFile = () => resolve(config.dataDir, "install.json");

export function readLocalInstall(): { id: string; created_at?: string } | null {
  const f = installFile();
  if (!existsSync(f)) return null;
  const j = JSON.parse(readFileSync(f, "utf8"));
  return typeof j.id === "string" ? j : null;
}

export function writeLocalInstall(id: string = randomUUID()) {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(installFile(), JSON.stringify({ id, created_at: new Date().toISOString() }, null, 2) + "\n", { mode: 0o600 });
  return id;
}

/** Signs that this folder already ran Atlas before installation ids existed (so adopting its database is expected). */
function usedBefore() {
  return ["logs/web.log", "logs/worker.log"].some((f) => existsSync(resolve(config.dataDir, f)));
}

export async function bindInstallation(sql: Db, o: { adopt?: boolean } = {}) {
  await sql`insert into installation default values on conflict do nothing`;
  const [row] = await sql<{ id: string; bound_at: Date | null; key_check: string | null }[]>`select id, bound_at, key_check from installation`;
  const local = readLocalInstall();

  if (row.key_check) {
    let ok = false;
    try { ok = decrypt(row.key_check) === KEY_CHECK; } catch { ok = false; }
    if (!ok) {
      throw new InstallationError("ATLAS_ENCRYPTION_KEY in .env is not the key this database was set up with. Restore the .env you used before (Atlas can't read saved sign-ins without it), or point DATABASE_URL at a new database.");
    }
  }

  if (config.isHosted) {
    // Hosted: one shared database by design, so the local-folder binding doesn't apply. The key check above still
    // makes sure the web app and the worker use the same encryption key.
    if (!row.key_check) await sql`update installation set key_check = ${encrypt(KEY_CHECK)}, bound_at = coalesce(bound_at, now())`;
    return { id: row.id, status: "hosted" as const };
  }
  if (!row.bound_at) {
    // First start of this database: claim it for this folder.
    const id = local?.id ?? row.id;
    await sql`update installation set id = ${id}, bound_at = now(), key_check = coalesce(key_check, ${encrypt(KEY_CHECK)})`;
    if (!local) writeLocalInstall(id);
    return { id, status: "new" as const };
  }
  if (local && local.id !== row.id) {
    throw new InstallationError(`This database belongs to a different Atlas installation (${row.id.slice(0, 8)}), not this folder's (${local.id.slice(0, 8)}). Each installation needs its own database: set DATABASE_URL in .env to a new database name, or start Atlas from the folder that owns this one.`);
  }
  if (!local) {
    if (!o.adopt && !usedBefore()) {
      throw new InstallationError("This folder has no Atlas installation id, but the database already belongs to an installation. If this really is your own existing Atlas database, run: ./atlas start --adopt");
    }
    writeLocalInstall(row.id);
  }
  if (!row.key_check) await sql`update installation set key_check = ${encrypt(KEY_CHECK)}`;
  return { id: row.id, status: local ? ("ok" as const) : ("adopted" as const) };
}
