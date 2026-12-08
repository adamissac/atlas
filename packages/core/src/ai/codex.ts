import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { config } from "../config";
import type { Db } from "../db/client";
import { CHATGPT_USAGE_URL, chatGPTAccessToken, getChatGPTConnection } from "./chatgpt-auth";
import { parseJsonOutput } from "./schemas";
import { AIProviderError, type AIProvider, type Capabilities, type ExecuteRequest, type ExecuteResult } from "./types";

const run = promisify(execFile);

/**
 * Local Codex worker via the official @openai/codex-sdk (wraps the `codex` CLI, JSONL over stdio).
 * Authentication, checked before every turn (no caching):
 *  1. "Continue with ChatGPT" inside Atlas (Sign in with ChatGPT, chatgpt-auth.ts): Codex runs with its own empty
 *     CODEX_HOME and the OAuth access token in ACCESS_TOKEN, against OpenAI's ChatGPT-plan provider configuration.
 *     If that sign-in exists but is unusable, Atlas stops; it never falls back to another account.
 *  2. Otherwise the Codex CLI's own sign-in on this computer (`codex login` → Sign in with ChatGPT).
 *     Atlas never reads or copies ~/.codex/auth.json.
 *
 * Safety (F15): each project gets its own empty scratch directory; the process gets a minimal environment
 * (no database URL, encryption key, OAuth secrets or OpenAI key); shell, apps, plugins, browser, computer use and
 * MCP servers are switched off, so the agent's only tool is web search. Nothing it reads can change Atlas policy:
 * all persistence happens through Atlas's own validated code paths after the turn completes.
 * Billing (never silent): if Codex is signed in with an API key instead of ChatGPT, Atlas refuses to run it
 * unless ATLAS_CODEX_ALLOW_API_KEY=1 is set, because that usage is billed separately.
 */

/** Environment passed to the Codex CLI. Everything else (DATABASE_URL, ATLAS_*, GOOGLE_*, OPENAI_*) is withheld. */
export function codexEnv(src: NodeJS.ProcessEnv = process.env) {
  const keep = ["HOME", "PATH", "LANG", "LC_ALL", "TERM", "TMPDIR", "USER", "CODEX_HOME", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
    "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"];
  const env: Record<string, string> = {};
  for (const k of keep) if (src[k]) env[k] = src[k]!;
  return env;
}

/** Codex tools Atlas never needs for research. Web search stays on. */
/**
 * Codex's own built-in lookups that only list which tool servers exist. Every server is switched off for Atlas's runs, so they
 * return nothing and touch nothing; the model calls them on its own, and stopping the turn for them failed every research step.
 * Reading a resource, or any other tool, is still stopped.
 */
export function harmlessLookup(item: { type: string; server?: string; tool?: string }) {
  return item.type === "mcp_tool_call" && item.server === "codex" && (item.tool === "list_mcp_resources" || item.tool === "list_mcp_resource_templates");
}

/**
 * The model Atlas asks the ChatGPT plan for when the project names none: the cheapest one Codex lists ("Fast and affordable
 * model for easier tasks"), with light reasoning, so research doesn't eat the plan's usage. The owner asked for this.
 * If the plan refuses it (a listed model can still be refused: gpt-5.5 was), Atlas falls back to the plan's own default,
 * once per process, on the same plan: no other billing. A model set on the project still wins.
 */
export const CODEX_DEFAULT_MODEL: string | undefined = "gpt-6-luna";
export const CODEX_DEFAULT_EFFORT = "low" as const;
let defaultRefused = false;
const isModelRefused = (e: unknown) => /model is not supported|model_not_found|does not exist|not available/i.test((e as Error)?.message ?? "");

/**
 * The plan's models ship as "code_mode_only" + "responses lite": their tools run inside Codex's code runner, and web search is
 * a separate /v1/alpha/search call that a Sign in with ChatGPT token is refused ("authorization error": research found
 * nothing). OpenAI's docs list web search as supported for plan usage through /v1/responses. So Atlas hands Codex its own
 * catalog, unchanged except that those models use the standard request with tools sent directly: then the documented
 * hosted web_search tool is in the request, and no code runner. Taken from the Codex binary in use, cached per binary.
 * Returns undefined when it can't (Codex then behaves as shipped).
 */
/** What the last ChatGPT-plan run used: Codex's catalog adjusted for web search, or Codex as shipped (switched off or unreadable). */
let catalogState: "adjusted" | "shipped" | null = null;
export const codexCatalogState = () => catalogState;

export function planModelCatalog(bin: string | undefined, dir: string): string | undefined {
  try {
    // The owner's switch back to Codex exactly as shipped (for example after a Codex update changes its catalog).
    if (process.env.ATLAS_CODEX_CATALOG === "shipped") return undefined;
    if (!bin) return undefined;
    const st = statSync(bin);
    const out = join(dir, `atlas-models-${st.size}-${Math.round(st.mtimeMs)}.json`);
    if (existsSync(out)) return out;
    const buf = readFileSync(bin);
    const start = buf.indexOf('{\n  "models": [');
    if (start < 0) return undefined;
    // The catalog is one JSON object: find where it ends (braces outside strings).
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = start; i < buf.length && i < start + 20_000_000; i++) {
      const c = buf[i];
      if (inStr) { if (esc) esc = false; else if (c === 0x5c) esc = true; else if (c === 0x22) inStr = false; continue; }
      if (c === 0x22) inStr = true;
      else if (c === 0x7b) depth++;
      else if (c === 0x7d && --depth === 0) { end = i + 1; break; }
    }
    if (end < 0) return undefined;
    const catalog = JSON.parse(buf.subarray(start, end).toString("utf8")) as { models: Record<string, unknown>[] };
    // Only a catalog shaped as expected is touched: every entry an object with a model name. Anything else means this
    // Codex changed its format, and Atlas leaves it as shipped rather than guess.
    if (!Array.isArray(catalog.models) || !catalog.models.length) return undefined;
    if (!catalog.models.every((m) => m && typeof m === "object" && typeof m.slug === "string" && m.slug)) return undefined;
    for (const m of catalog.models) {
      if (m.tool_mode === "code_mode_only") delete m.tool_mode;
      if (m.use_responses_lite) m.use_responses_lite = false;
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(out, JSON.stringify(catalog), { mode: 0o600 });
    return out;
  } catch {
    return undefined;
  }
}

const BLOCKED = "The agent tried to run a local command or tool; the turn was stopped.";
const NO_TOOLS = "IMPORTANT: You have no shell, no files and no tools here. Do not run commands, read or write files, or call any tool. Use web search only, then answer with the JSON.";

export const CODEX_LOCKDOWN = {
  mcp_servers: {},
  features: {
    shell_tool: false, unified_exec: false, apps: false, plugins: false, remote_plugin: false, browser_use: false, browser_use_external: false,
    in_app_browser: false, computer_use: false, memories: false, skill_search: false,
  },
  shell_environment_policy: { inherit: "none" },
  project_doc_max_bytes: 0,
};

/**
 * With the Codex CLI's own sign-in, Codex also starts every MCP server listed in the user's ~/.codex/config.toml.
 * An empty mcp_servers table does not remove them, so the model could reach for one and the turn was stopped as a
 * security block, every time. Each named server is switched off for Atlas's runs; the user's file is not touched.
 */
export function userMcpServersOff(home = process.env.CODEX_HOME || join(homedir(), ".codex")): Record<string, { enabled: false }> {
  try {
    const text = readFileSync(join(home, "config.toml"), "utf8");
    // Bare names, and quoted names made of the same characters. A quoted name with spaces or dots is left alone: if the model
    // reaches for that server the turn is stopped by the tool guard, as before.
    const names = [...text.matchAll(/^\[mcp_servers\.(?:([A-Za-z0-9_-]+)|"([A-Za-z0-9_-]+)")\]/gm)].map((m) => m[1] ?? m[2]);
    return Object.fromEntries(names.map((n) => [n, { enabled: false as const }]));
  } catch {
    return {}; // no config file: nothing to switch off
  }
}

/** OpenAI's documented provider configuration for ChatGPT-plan usage with a Sign in with ChatGPT access token. */
export const CHATGPT_PLAN_PROVIDER = {
  model_provider: "openai_chatgpt_plan",
  model_providers: {
    openai_chatgpt_plan: {
      name: "ChatGPT plan", base_url: "https://api.openai.com/v1", env_key: "ACCESS_TOKEN", wire_api: "responses",
      requires_openai_auth: false, supports_websockets: false,
    },
  },
};

export type CodexAuth =
  | { kind: "chatgpt_signin"; token: string; email?: string }
  | { kind: "codex_cli"; mode: string };

/** Decide how this turn authenticates. Throws (fails closed) for anything Atlas can't confirm is the user's ChatGPT plan. */
export async function resolveCodexAuth(sql: Db | undefined, workspaceId: string | undefined, detect: () => ReturnType<CodexLocalProvider["detect"]>): Promise<CodexAuth> {
  if (sql && workspaceId) {
    const c = await getChatGPTConnection(sql, workspaceId);
    if (c && c.status !== "disconnected") {
      const t = await chatGPTAccessToken(sql, workspaceId);
      return { kind: "chatgpt_signin", token: t.token, email: t.email };
    }
  }
  const d = await detect();
  if (!d.installed) throw new AIProviderError(`Codex isn't available: ${d.detail}`, "unavailable");
  if (!d.loggedIn) throw new AIProviderError("ChatGPT isn't connected. Open Integrations and click Continue with ChatGPT.", "auth");
  if (d.authMode === "ChatGPT") return { kind: "codex_cli", mode: "ChatGPT" };
  if (d.authMode === "API key") {
    if (process.env.ATLAS_CODEX_ALLOW_API_KEY === "1") return { kind: "codex_cli", mode: "API key" };
    throw new AIProviderError("Codex on this computer is signed in with an API key, which is billed separately from ChatGPT. Use Continue with ChatGPT in Integrations, or allow API-key billing explicitly.", "auth");
  }
  throw new AIProviderError("Atlas couldn't confirm how Codex is signed in on this computer, so it won't use it. Use Continue with ChatGPT in Integrations.", "auth");
}

export class CodexLocalProvider implements AIProvider {
  readonly id = "codex_local" as const;
  private workdirRoot = join(config.dataDir, "codex-work");
  constructor(private ctx: { sql?: Db; workspaceId?: string } = {}) {}

  getCapabilities(): Capabilities {
    return {
      persistentSessions: true, resumeSessions: true, streamingEvents: true, structuredOutput: true, webSearch: true, interrupt: true,
      usageReporting: "provider_reported_tokens", costReporting: "none", subscriptionBased: true,
      unsupported: [
        "Remaining ChatGPT-plan usage / reset time is not exposed by the Codex SDK — Atlas shows only per-turn token counts",
        "Pause is implemented by interrupting the current turn; the saved thread id is resumed later",
      ],
    };
  }

  private async binary(): Promise<string | undefined> {
    return config.codexPath || undefined; // undefined → SDK resolves its bundled @openai/codex binary
  }

  /** Detect installation + authentication using the official CLI (`codex --version`, `codex login status`). */
  async detect(): Promise<{ installed: boolean; version?: string; loggedIn: boolean; authMode?: string; detail: string }> {
    const bin = (await this.binary()) ?? (await resolveBundledCodex());
    if (!bin) return { installed: false, loggedIn: false, detail: "Codex CLI not found" };
    let version: string | undefined;
    try {
      version = (await run(bin, ["--version"], { timeout: 15_000 })).stdout.trim();
    } catch (e) {
      return { installed: false, loggedIn: false, detail: `Codex CLI failed to start: ${(e as Error).message.slice(0, 200)}` };
    }
    try {
      const r = await run(bin, ["login", "status"], { timeout: 15_000 });
      const out = (r.stdout + r.stderr).trim();
      return { installed: true, version, loggedIn: true, authMode: /chatgpt/i.test(out) ? "ChatGPT" : /api key/i.test(out) ? "API key" : "unknown", detail: out.replace(/sk-[A-Za-z0-9_-]+/g, "sk-…") };
    } catch (e) {
      const out = String((e as { stdout?: string }).stdout ?? "") + String((e as { stderr?: string }).stderr ?? "");
      return { installed: true, version, loggedIn: false, detail: out.trim() || "Not logged in" };
    }
  }

  async validateConnection() {
    const d = await this.detect();
    if (!d.installed) return { ok: false, detail: d.detail };
    if (!d.loggedIn) return { ok: false, detail: `${d.version}: not authenticated. Run \`codex login\` on the worker machine.` };
    return { ok: true, detail: `${d.version} — ${d.detail}`, account: d.authMode };
  }

  /**
   * A research turn may only search the web. If Codex reaches for a command or tool, that attempt is stopped (nothing ran)
   * and the turn is tried once more with a plain reminder; only a second reach fails the step.
   */
  async execute(req: ExecuteRequest): Promise<ExecuteResult> {
    try {
      return await this.executeOnce(req);
    } catch (e) {
      if (!req.model && !defaultRefused && CODEX_DEFAULT_MODEL && isModelRefused(e) && !req.signal?.aborted) {
        defaultRefused = true; // the plan's own default from now on
        await req.onEvent?.({ type: "agent.retry", message: `Your plan doesn't offer ${CODEX_DEFAULT_MODEL}; using its default model instead.` });
        return this.execute(req);
      }
      if (!(e instanceof AIProviderError && e.message === BLOCKED) || req.signal?.aborted) throw e;
      await req.onEvent?.({ type: "agent.retry", message: "Trying that step again, web search only." });
      return this.executeOnce({ ...req, sessionId: undefined, instructions: `${req.instructions}\n\n${NO_TOOLS}` });
    }
  }

  private async executeOnce(req: ExecuteRequest): Promise<ExecuteResult> {
    const started = Date.now();
    const auth = await resolveCodexAuth(this.ctx.sql, this.ctx.workspaceId, () => this.detect());
    const { Codex } = await import("@openai/codex-sdk");
    const env = codexEnv();
    let cfg: Record<string, unknown> = { ...CODEX_LOCKDOWN, mcp_servers: userMcpServersOff() };
    if (auth.kind === "chatgpt_signin") {
      // Own Codex home: no CLI sign-in, config or history from ~/.codex is used for this account.
      env.CODEX_HOME = join(config.dataDir, "codex-home");
      mkdirSync(env.CODEX_HOME, { recursive: true, mode: 0o700 });
      env.ACCESS_TOKEN = auth.token;
      cfg = { ...CODEX_LOCKDOWN, ...CHATGPT_PLAN_PROVIDER };
      const catalog = planModelCatalog((await this.binary()) ?? (await resolveBundledCodex()), env.CODEX_HOME);
      if (catalog) cfg.model_catalog_json = catalog;
      catalogState = catalog ? "adjusted" : "shipped";
    }
    const codex = new Codex({ codexPathOverride: await this.binary(), env, config: cfg as never });
    const scratch = (req.workdirKey ?? "shared").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 64) || "shared";
    const workingDirectory = join(this.workdirRoot, "projects", scratch);
    mkdirSync(workingDirectory, { recursive: true, mode: 0o700 });
    const opts = {
      model: req.model || (defaultRefused ? undefined : CODEX_DEFAULT_MODEL),
      sandboxMode: "read-only" as const,
      approvalPolicy: "never" as const,
      workingDirectory,
      skipGitRepoCheck: true,
      webSearchMode: (req.webSearch ? "live" : "disabled") as "live" | "disabled",
      modelReasoningEffort: req.model ? req.reasoningEffort : CODEX_DEFAULT_EFFORT, // cheap unless the project picked its own model
    };
    const thread = req.sessionId ? codex.resumeThread(req.sessionId, opts) : codex.startThread(opts);
    const prompt = `${req.instructions}\n\n---\n\n${req.input}\n\nRespond ONLY with JSON matching the provided output schema.`;

    let finalText = "";
    let toolCalls = 0;
    let usage: ExecuteResult["usage"] = null;
    let threadId: string | null = req.sessionId ?? null;
    try {
      // A research turn never needs to run commands or tools. If Codex starts one anyway, stop the turn.
      const guard = new AbortController();
      req.signal?.addEventListener("abort", () => guard.abort(), { once: true });
      const { events } = await thread.runStreamed(prompt, { outputSchema: req.schema, signal: guard.signal });
      for await (const ev of events) {
        if (ev.type === "item.started" && ["command_execution", "mcp_tool_call", "file_change"].includes(ev.item.type) && !harmlessLookup(ev.item)) {
          guard.abort();
          await req.onEvent?.({ type: "security.blocked", message: `Stopped the agent: it tried to use a ${ev.item.type.replace(/_/g, " ")}${ev.item.type === "mcp_tool_call" ? ` (${ev.item.server}.${ev.item.tool})` : ""}, which research turns are not allowed to do.` });
          throw new AIProviderError(BLOCKED, "other");
        }
        if (ev.type === "thread.started") threadId = ev.thread_id;
        else if (ev.type === "item.completed") {
          const it = ev.item;
          if (it.type === "agent_message") finalText = it.text;
          else if (it.type === "web_search") { toolCalls++; await req.onEvent?.({ type: "tool.web_search", message: `Web search: ${it.query}` }); }
          else if (it.type === "command_execution") { toolCalls++; await req.onEvent?.({ type: "tool.command", message: `Command: ${it.command.slice(0, 160)}`, metadata: { status: it.status, exit: it.exit_code } }); }
          else if (it.type === "mcp_tool_call" && harmlessLookup(it)) { /* Codex listing its (switched-off) tool servers: nothing to show */ }
          else if (it.type === "mcp_tool_call") { toolCalls++; await req.onEvent?.({ type: "tool.mcp", message: `Tool ${it.server}.${it.tool}`, metadata: { status: it.status } }); }
          else if (it.type === "todo_list") await req.onEvent?.({ type: "agent.plan", message: it.items.map((t) => `${t.completed ? "✓" : "•"} ${t.text}`).join("\n").slice(0, 600) });
          else if (it.type === "error") await req.onEvent?.({ type: "agent.error", message: it.message.slice(0, 300) });
        } else if (ev.type === "turn.completed") {
          usage = { input_tokens: ev.usage.input_tokens, output_tokens: ev.usage.output_tokens, cached_tokens: ev.usage.cached_input_tokens, reasoning_tokens: ev.usage.reasoning_output_tokens };
        } else if (ev.type === "turn.failed") {
          throw classify(ev.error.message);
        } else if (ev.type === "error") {
          throw classify(ev.message);
        }
      }
    } catch (e) {
      if (e instanceof AIProviderError) throw e;
      if (req.signal?.aborted) throw new AIProviderError("Execution interrupted", "aborted");
      throw classify((e as Error).message);
    }
    let output: unknown;
    try {
      output = parseJsonOutput(finalText);
    } catch {
      throw new AIProviderError("Codex did not return valid structured output", "bad_output");
    }
    return { output, rawText: finalText, sessionId: thread.id ?? threadId, model: req.model || (defaultRefused ? undefined : CODEX_DEFAULT_MODEL) || "chatgpt-plan-default", usage, usageSource: usage ? "provider_reported" : "unavailable", toolCalls, durationMs: Date.now() - started };
  }
}

export function classify(message: string) {
  const m = message || "Codex error";
  // ChatGPT-plan (Sign in with ChatGPT) error codes. OpenAI never switches billing on its own; neither does Atlas.
  if (/subscription_sharing_usage_limit_exceeded/.test(m)) return new AIProviderError(`ChatGPT usage limit reached. Review your plan or Atlas's limit in ChatGPT settings (${CHATGPT_USAGE_URL}), then resume.`, "usage_limit");
  if (/subscription_sharing_user_not_eligible/.test(m)) return new AIProviderError("ChatGPT plan use isn't available for this account, workspace or region. Use another AI option for this project.", "auth");
  if (/subscription_sharing_(usage_unavailable|user_unavailable)/.test(m)) return new AIProviderError("ChatGPT couldn't check usage right now. Atlas will try again shortly.", "rate_limit", 300);
  if (/subscription_sharing_invalid_user|chatpass_v2_/.test(m)) return new AIProviderError("ChatGPT didn't accept this sign-in. Open Integrations and click Continue with ChatGPT.", "auth");
  if (/subscription_sharing_unsupported_capability|subscription_sharing_route_not_supported/.test(m)) return new AIProviderError(`ChatGPT plan use doesn't support part of this request: ${m.slice(0, 300)}`, "other");
  if (/usage limit|plan limit|limit reached|quota/i.test(m)) return new AIProviderError(`Codex usage limit reached: ${m.slice(0, 300)}`, "usage_limit");
  if (/rate.?limit|429|too many requests/i.test(m)) return new AIProviderError(`Codex rate limited: ${m.slice(0, 300)}`, "rate_limit", 300);
  if (/not logged in|unauthori[sz]ed|401|login/i.test(m)) return new AIProviderError(`Codex authentication required: ${m.slice(0, 300)}`, "auth");
  if (/ENOENT|spawn/i.test(m)) return new AIProviderError(`Codex CLI unavailable: ${m.slice(0, 300)}`, "unavailable");
  return new AIProviderError(m.slice(0, 500), "other");
}

async function resolveBundledCodex(): Promise<string | undefined> {
  // Mirrors the SDK's own lookup (sdk → @openai/codex → platform package → vendor/<triple>/bin/codex) so `detect()`
  // checks the exact binary the SDK will run. The SDK is ESM-only, so walk node_modules directories directly.
  try {
    const { createRequire } = await import("node:module");
    const req = createRequire(import.meta.url);
    const find = (name: string, from: string[]) => {
      for (const dir of from) {
        const candidate = join(dir, name);
        if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
      }
      return undefined;
    };
    const up = (dir: string) => { const out: string[] = []; for (let d = dir; ; d = dirname(d)) { out.push(join(d, "node_modules")); if (dirname(d) === d) return out; } };
    const sdk = find("@openai/codex-sdk", req.resolve.paths("@openai/codex-sdk") ?? []);
    if (!sdk) return undefined;
    const cli = find("@openai/codex", up(sdk));
    if (!cli) return undefined;
    const platformPkg = `@openai/codex-${process.platform}-${process.arch}`;
    const plat = find(platformPkg, up(cli));
    if (!plat) return undefined;
    const triple = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "darwin" ? "apple-darwin" : process.platform === "win32" ? "pc-windows-msvc" : "unknown-linux-musl"}`;
    const bin = join(plat, "vendor", triple, "bin", process.platform === "win32" ? "codex.exe" : "codex");
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}
