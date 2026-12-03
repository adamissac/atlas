import { config, loadEnv } from "../config";
import { createSql } from "../db/client";
import { LocalStorage, SupabaseStorage } from "./index";

/**
 * One-time copy of uploaded files from this Mac (.atlas/storage) to the private Supabase bucket, used by
 * `./atlas cloud`. Reads the list of files from DATABASE_URL. Safe to run again (overwrites with the same bytes).
 */
loadEnv();
const sql = createSql(config.databaseUrl, 1);
(async () => {
  if (!config.supabaseUrl || !config.supabaseServiceKey) throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY are needed.");
  const from = new LocalStorage(config.storageDir);
  const to = new SupabaseStorage(config.supabaseUrl, config.supabaseServiceKey, config.storageBucket, true);
  const rows = await sql<{ storage_key: string; mime_type: string }[]>`select storage_key, mime_type from document_versions`;
  let copied = 0;
  const missing: string[] = [];
  for (const r of rows) {
    let data: Buffer;
    try { data = await from.get(r.storage_key); } catch { missing.push(r.storage_key); continue; }
    await to.put(r.storage_key, data, r.mime_type);
    copied++;
  }
  console.log(`Copied ${copied} of ${rows.length} files.`);
  if (missing.length) console.log(`Not found on this Mac (skipped): ${missing.length}`);
})()
  .catch((e) => {
    console.error(`✗ ${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => sql.end());
