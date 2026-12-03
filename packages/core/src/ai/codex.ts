import { execFile } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { config } from "../config";
import { parseJsonOutput } from "./schemas";
import { AIProviderError, type AIProvider, type Capabilities, type ExecuteRequest, type ExecuteResult } from "./types";

const run = promisify(execFile);

/**
 * Local Codex worker via the official @openai/codex-sdk (wraps the `codex` CLI, JSONL over stdio).
 * Authentication is whatever the user's own Codex installation uses (`codex login` → Sign in with ChatGPT,
 * or an API key). Atlas never reads or copies ~/.codex/auth.json.
 *
 * Safety: threads run with sandboxMode "read-only", approvalPolicy "never", in an empty per-project scratch
 * directory; the agent can browse/search the web but cannot modify files or reach Atlas credentials. All
 * persistence happens through Atlas's own validated code paths after the turn completes.
 */
export class CodexLocalProvider implements AIProvider {
  readonly id = "codex_local" as const;
  private workdirRoot = join(homedir(), ".atlas", "codex-work");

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

  async execute(req: ExecuteRequest): Promise<ExecuteResult> {
    const started = Date.now();
    const { Codex } = await import("@openai/codex-sdk");
    const codex = new Codex({ codexPathOverride: await this.binary() });
    const workingDirectory = join(this.workdirRoot, "scratch");
    mkdirSync(workingDirectory, { recursive: true });
    const opts = {
      model: req.model || undefined,
      sandboxMode: "read-only" as const,
      approvalPolicy: "never" as const,
      workingDirectory,
      skipGitRepoCheck: true,
      webSearchMode: (req.webSearch ? "live" : "disabled") as "live" | "disabled",
      modelReasoningEffort: req.reasoningEffort,
    };
    const thread = req.sessionId ? codex.resumeThread(req.sessionId, opts) : codex.startThread(opts);
    const prompt = `${req.instructions}\n\n---\n\n${req.input}\n\nRespond ONLY with JSON matching the provided output schema.`;

    let finalText = "";
    let toolCalls = 0;
    let usage: ExecuteResult["usage"] = null;
    let threadId: string | null = req.sessionId ?? null;
    try {
      const { events } = await thread.runStreamed(prompt, { outputSchema: req.schema, signal: req.signal });
      for await (const ev of events) {
        if (ev.type === "thread.started") threadId = ev.thread_id;
        else if (ev.type === "item.completed") {
          const it = ev.item;
          if (it.type === "agent_message") finalText = it.text;
          else if (it.type === "web_search") { toolCalls++; await req.onEvent?.({ type: "tool.web_search", message: `Web search: ${it.query}` }); }
          else if (it.type === "command_execution") { toolCalls++; await req.onEvent?.({ type: "tool.command", message: `Command: ${it.command.slice(0, 160)}`, metadata: { status: it.status, exit: it.exit_code } }); }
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
    return { output, rawText: finalText, sessionId: thread.id ?? threadId, model: req.model || null, usage, usageSource: usage ? "provider_reported" : "unavailable", toolCalls, durationMs: Date.now() - started };
  }
}

function classify(message: string) {
  const m = message || "Codex error";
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
