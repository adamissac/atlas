import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Load the repo-root .env once (Next.js loads its own; the worker and scripts use this). */
let loaded = false;
export function loadEnv() {
  if (loaded) return;
  loaded = true;
  const p = resolve(repoRoot(), ".env");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

export function repoRoot() {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    if (existsSync(resolve(dir, "pnpm-workspace.yaml"))) return dir;
    dir = resolve(dir, "..");
  }
  return process.cwd();
}

function env(name: string) {
  loadEnv();
  return process.env[name] || "";
}

export const config = {
  get productName() { return env("ATLAS_PRODUCT_NAME") || "Atlas"; },
  get databaseUrl() {
    // POSTGRES_URL is what Supabase's Vercel integration sets (transaction pooler).
    const v = env("DATABASE_URL") || env("POSTGRES_URL");
    if (!v) throw new Error("DATABASE_URL is not set. Run `pnpm bootstrap`.");
    return v;
  },
  get appUrl() {
    const v = env("ATLAS_APP_URL") || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
    return (v || "http://localhost:3000").replace(/\/$/, "");
  },
  get encryptionKey() {
    const v = env("ATLAS_ENCRYPTION_KEY");
    if (!v || Buffer.from(v, "base64").length !== 32) {
      throw new Error("ATLAS_ENCRYPTION_KEY must be 32 random bytes, base64-encoded. Run `pnpm bootstrap`.");
    }
    return Buffer.from(v, "base64");
  },
  /** One-time code required to create the owner account. Required on hosted deployments so a stranger can't claim the workspace first. */
  get setupToken() { return env("ATLAS_SETUP_TOKEN"); },
  get isHosted() { return !!process.env.VERCEL || env("ATLAS_HOSTED") === "1"; },
  get storageDriver() { return (env("ATLAS_STORAGE_DRIVER") || (this.isHosted ? "supabase" : "local")) as "local" | "supabase"; },
  /** This installation's private data (Codex home and scratch dirs). */
  get dataDir() { return env("ATLAS_DATA_DIR") || resolve(repoRoot(), ".atlas"); },
  get storageDir() { return env("ATLAS_STORAGE_DIR") || resolve(this.dataDir, "storage"); },
  get googleClientId() { return env("GOOGLE_CLIENT_ID"); },
  get googleClientSecret() { return env("GOOGLE_CLIENT_SECRET"); },
  get supabaseUrl() { return env("SUPABASE_URL").replace(/\/$/, ""); },
  get supabaseServiceKey() { return env("SUPABASE_SECRET_KEY") || env("SUPABASE_SERVICE_ROLE_KEY"); },
  get storageBucket() { return env("ATLAS_STORAGE_BUCKET") || "atlas-documents"; },
  /** Simulated AI/email providers exist for automated tests and local demos only. */
  get simulatedProviders() { return env("ATLAS_ENABLE_SIMULATED_PROVIDERS") === "1"; },
  get codexPath() { return env("CODEX_PATH"); },
  /** Atlas's own model service (services/inference). Set by whoever runs Atlas, never by a browser. */
  get atlasInferenceUrl() { return env("ATLAS_INFERENCE_URL") || "http://127.0.0.1:8484/v1"; },
  get atlasInferenceKey() { return env("ATLAS_INFERENCE_KEY"); },
  /** The name of the adapter the model service was started with (the folder name given as ATLAS_ADAPTER), or "". */
  get atlasAdapter() { return (env("ATLAS_ADAPTER") || "").replace(/\/+$/, "").split("/").pop() ?? ""; },
  get workerToken() { return env("ATLAS_WORKER_ID"); },
  /** Web search for Atlas's built-in models, off unless set: "academic" (OpenAlex + Crossref, no key) or "brave" (needs searchApiKey). */
  get searchProvider() { return env("ATLAS_SEARCH_PROVIDER").toLowerCase(); },
  get searchApiKey() { return env("ATLAS_SEARCH_API_KEY"); },
  /** Optional free OpenAlex key of the owner's; without it searches share a small daily allowance per IP address. */
  get openAlexApiKey() { return env("ATLAS_OPENALEX_API_KEY"); },
};
