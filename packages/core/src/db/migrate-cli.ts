import { config, loadEnv } from "../config";
import { createSql } from "./client";
import { migrate } from "./migrate";

loadEnv();
const sql = createSql(config.databaseUrl, 1);
migrate(sql)
  .then((ran) => console.log(ran.length ? `Applied: ${ran.join(", ")}` : "Database is up to date."))
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => sql.end());
