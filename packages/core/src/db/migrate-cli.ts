import { config, loadEnv } from "../config";
import { createSql } from "./client";
import { bindInstallation, InstallationError } from "./installation";
import { migrate } from "./migrate";

/** Migrate, then check that this database belongs to this installation (see installation.ts). Exit 2 = refused. */
loadEnv();
const sql = createSql(config.databaseUrl, 1);
(async () => {
  const adopt = process.argv.includes("--adopt");
  // Check ownership before touching a database that already belongs to an installation.
  const [guarded] = await sql`select 1 from information_schema.columns where table_name = 'installation' and column_name = 'key_check'`;
  const first = guarded ? await bindInstallation(sql, { adopt }) : null;
  const ran = await migrate(sql);
  console.log(ran.length ? `Applied: ${ran.join(", ")}` : "Database is up to date.");
  const b = await bindInstallation(sql, { adopt });
  if ((first ?? b).status === "adopted") console.log(`Linked this folder to its existing database (installation ${b.id.slice(0, 8)}).`);
})()
  .catch((e) => {
    console.error(e instanceof InstallationError ? `✗ ${e.message}` : e);
    process.exitCode = e instanceof InstallationError ? 2 : 1;
  })
  .finally(() => sql.end());
