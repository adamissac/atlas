import postgres from "postgres";
import { config } from "../config";

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export type Sql = postgres.Sql<{}>;
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export type Tx = postgres.TransactionSql<{}>;
export type Db = Sql | Tx;

const g = globalThis as unknown as { __atlasSql?: Sql };

/** Shared connection pool (survives Next.js hot reloads). */
export function db(): Sql {
  // Serverless functions each hold their own pool, so keep it small when hosted.
  if (!g.__atlasSql) g.__atlasSql = createSql(config.databaseUrl, config.isHosted ? 3 : 10);
  return g.__atlasSql;
}

/** Override the shared pool (tests). */
export function setDb(sql: Sql) {
  g.__atlasSql = sql;
}

export function createSql(url: string, max = 10): Sql {
  const isPooler = /pooler\.supabase\.com|:6543\//.test(url);
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url) || url.includes("host=/");
  return postgres(url, {
    max,
    prepare: !isPooler, // transaction poolers do not support prepared statements
    onnotice: () => {},
    transform: { undefined: null },
    ssl: local ? false : "require",
  }) as unknown as Sql;
}
