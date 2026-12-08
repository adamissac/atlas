import type { Db } from "../db/client";
import { config } from "../config";
import { decrypt, encrypt, redact } from "../security/crypto";
import { emitEvent } from "../domain/events";
import { AtlasProvider } from "./atlas";
import { atlasModelFor, resolveGeneral } from "./choice";
import { CodexLocalProvider } from "./codex";
import { OpenAIResponsesProvider } from "./openai";
import { SimulatedProvider } from "./simulated";
import { AIProviderError, type AIProvider, type ProviderId } from "./types";

const g = globalThis as unknown as { __atlasSimProvider?: SimulatedProvider };
export function simulatedProvider() {
  return (g.__atlasSimProvider ??= new SimulatedProvider());
}
/** Tests can inject a provider. */
export async function listAIConnections(sql: Db, workspaceId: string) {
  return sql<{ provider: ProviderId | "chatgpt"; status: string; last_verified_at: Date | null; last_error: string | null; config: Record<string, unknown>; has_secret: boolean }[]>`
    select provider, status, last_verified_at, last_error, config, encrypted_secret is not null as has_secret
    from ai_connections where workspace_id = ${workspaceId}`;
}

export async function saveOpenAIKey(sql: Db, workspaceId: string, apiKey: string) {
  if (!/^sk-[A-Za-z0-9_-]{20,}$/.test(apiKey.trim())) throw new Error("That does not look like an OpenAI API key.");
  const check = await new OpenAIResponsesProvider(apiKey.trim()).validateConnection();
  await sql`insert into ai_connections (workspace_id, provider, encrypted_secret, status, last_verified_at, last_error, config)
    values (${workspaceId}, 'openai_api', ${encrypt(apiKey.trim())}, ${check.ok ? "connected" : "error"}, ${check.ok ? new Date() : null},
      ${check.ok ? null : redact(check.detail)}, ${sql.json({ models: check.models ?? [] })})
    on conflict (workspace_id, provider) do update set encrypted_secret = excluded.encrypted_secret, status = excluded.status,
      last_verified_at = excluded.last_verified_at, last_error = excluded.last_error, config = excluded.config`;
  await emitEvent(sql, { workspaceId, type: check.ok ? "integration.connected" : "integration.error", severity: check.ok ? "info" : "error", message: check.ok ? "OpenAI API key verified" : `OpenAI API key check failed: ${check.detail}` });
  return check;
}

export async function removeAIConnection(sql: Db, workspaceId: string, provider: ProviderId) {
  await sql`delete from ai_connections where workspace_id = ${workspaceId} and provider = ${provider}`;
}

/** Record the result of a real Codex check performed by the worker on the user's machine. */
export async function recordCodexStatus(sql: Db, workspaceId: string, ok: boolean, detail: string, meta: Record<string, unknown>) {
  await sql`insert into ai_connections (workspace_id, provider, status, last_verified_at, last_error, config)
    values (${workspaceId}, 'codex_local', ${ok ? "connected" : "error"}, ${ok ? new Date() : null}, ${ok ? null : detail}, ${sql.json(meta as never)})
    on conflict (workspace_id, provider) do update set status = excluded.status, last_verified_at = coalesce(excluded.last_verified_at, ai_connections.last_verified_at),
      last_error = excluded.last_error, config = excluded.config`;
}

export async function getProvider(sql: Db, workspaceId: string, id: ProviderId): Promise<AIProvider> {
  if (id === "simulated") {
    if (!config.simulatedProviders) throw new Error("Simulated provider is disabled (set ATLAS_ENABLE_SIMULATED_PROVIDERS=1 for tests/demos).");
    return simulatedProvider();
  }
  if (id === "atlas") {
    // A call that names no model runs the one chosen in Settings › Intelligence (Auto: the installed Atlas model), so the choice is what runs.
    const p = new AtlasProvider(), run = p.execute.bind(p);
    p.execute = async (req) => run({ ...req, model: req.model || (await atlasModelFor(sql, workspaceId)) });
    return p;
  }
  if (id === "codex_local") return new CodexLocalProvider({ sql, workspaceId });
  const [c] = await sql`select encrypted_secret from ai_connections where workspace_id = ${workspaceId} and provider = 'openai_api'`;
  if (!c?.encrypted_secret) throw new Error("OpenAI API is not connected. Add an API key in Integrations.");
  return new OpenAIResponsesProvider(decrypt(c.encrypted_secret));
}

/**
 * The "ChatGPT (Codex)" AI option is ready when Atlas's own Continue with ChatGPT sign-in works, or, only when there is
 * no such sign-in, when the Codex CLI on this computer is signed in with ChatGPT. Mirrors resolveCodexAuth().
 */
export function chatGPTStatus(conns: { provider: string; status: string; config?: Record<string, unknown> | null }[]) {
  const own = conns.find((c) => c.provider === "chatgpt" && c.status !== "disconnected");
  if (own) return { status: own.status === "connected" ? "connected" : "error", via: "chatgpt_signin" as const, email: own.config?.email as string | undefined };
  const cli = conns.find((c) => c.provider === "codex_local");
  const cliOk = cli?.status === "connected" && cli.config?.authMode === "ChatGPT";
  return { status: cliOk ? "connected" : cli?.status === "connected" ? "error" : cli?.status ?? "unverified", via: cli ? ("codex_cli" as const) : null, email: undefined };
}

/**
 * The AI for work outside any project (Ask Atlas there, a standalone email). There is no project budget to hold a paid key
 * to, and Atlas never moves to paid AI on its own, so it is the ChatGPT plan only (or the simulated provider in tests),
 * unless the owner chose otherwise in Settings › Intelligence.
 */
export async function noProjectProviderId(sql: Db, workspaceId: string, what = "Ask Atlas"): Promise<ProviderId> {
  // An explicit choice in Settings › Intelligence decides, and throws if it can't run now. Not chosen: as before.
  const chosen = await resolveGeneral(sql, workspaceId);
  if (chosen) return chosen.providerId;
  if (chatGPTStatus(await listAIConnections(sql, workspaceId)).status === "connected") return "codex_local";
  if (config.simulatedProviders) return "simulated";
  throw new AIProviderError(`${what} works on your ChatGPT plan when you are not inside a project, and ChatGPT isn't connected. Connect it in Settings › Connections, or open a project and ask there.`, "unavailable");
}
