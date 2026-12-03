import { redact } from "../security/crypto";
import { parseJsonOutput } from "./schemas";
import { AIProviderError, type AIProvider, type Capabilities, type ExecuteRequest, type ExecuteResult } from "./types";

/**
 * OpenAI Responses API adapter (POST /v1/responses) with the hosted web_search tool and strict JSON-schema
 * structured outputs. Conversation continuity uses previous_response_id.
 * Paid usage: this provider is only used when the project explicitly selects it AND an API key was saved.
 */
export const DEFAULT_OPENAI_MODEL = "gpt-5-mini";

export class OpenAIResponsesProvider implements AIProvider {
  readonly id = "openai_api" as const;
  constructor(private apiKey: string, private baseUrl = "https://api.openai.com/v1") {}

  getCapabilities(): Capabilities {
    return {
      persistentSessions: false, resumeSessions: false, streamingEvents: false, structuredOutput: true, webSearch: true, interrupt: true,
      usageReporting: "provider_reported_tokens", costReporting: "application_estimated", subscriptionBased: false,
      unsupported: ["Remaining account balance is not exposed by the API", "Live token streaming is not used (events are emitted per tool call after each response)"],
    };
  }

  private async req(path: string, init: RequestInit & { signal?: AbortSignal } = {}) {
    let r: Response;
    try {
      r = await fetch(`${this.baseUrl}${path}`, { ...init, headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw new AIProviderError("Execution interrupted", "aborted");
      throw new AIProviderError(`OpenAI network error: ${redact((e as Error).message)}`, "unavailable");
    }
    if (!r.ok) {
      const body = redact(await r.text());
      const retry = Number(r.headers.get("retry-after")) || undefined;
      if (r.status === 401) throw new AIProviderError("OpenAI API key is invalid or revoked", "auth");
      if (r.status === 429 && /insufficient_quota|billing/i.test(body)) throw new AIProviderError("OpenAI API quota exhausted / billing not enabled", "usage_limit");
      if (r.status === 429) throw new AIProviderError("OpenAI rate limit reached", "rate_limit", retry ?? 60);
      if (r.status >= 500) throw new AIProviderError(`OpenAI server error ${r.status}`, "unavailable", 30);
      throw new AIProviderError(`OpenAI API ${r.status}: ${body.slice(0, 400)}`, "other");
    }
    return r.json();
  }

  async validateConnection() {
    try {
      const j = await this.req("/models");
      const models = (j.data as { id: string }[]).map((m) => m.id).filter((id) => /^(gpt|o\d)/.test(id)).sort();
      return { ok: true, detail: `API key valid; ${models.length} models available`, models };
    } catch (e) {
      return { ok: false, detail: (e as Error).message };
    }
  }

  async execute(req: ExecuteRequest): Promise<ExecuteResult> {
    const started = Date.now();
    const model = req.model || DEFAULT_OPENAI_MODEL;
    const body: Record<string, unknown> = {
      model,
      instructions: req.instructions,
      input: req.input,
      // Atlas keeps its own state (discovery queue, checkpoints); nothing needs to be stored at OpenAI.
      store: false,
      text: { format: { type: "json_schema", name: req.schemaName, schema: req.schema, strict: true } },
    };
    if (req.webSearch) body.tools = [{ type: "web_search" }];
    if (req.reasoningEffort && /^(gpt-5|o\d)/.test(model)) body.reasoning = { effort: req.reasoningEffort };

    const j = await this.req("/responses", { method: "POST", body: JSON.stringify(body), signal: req.signal });
    if (j.status && j.status !== "completed") {
      throw new AIProviderError(`Response ${j.status}: ${j.incomplete_details?.reason ?? j.error?.message ?? "incomplete"}`, j.incomplete_details?.reason === "max_output_tokens" ? "bad_output" : "other");
    }
    let toolCalls = 0;
    let text = "";
    for (const item of j.output ?? []) {
      if (item.type === "web_search_call") {
        toolCalls++;
        const q = item.action?.query ?? item.action?.url ?? "";
        await req.onEvent?.({ type: "tool.web_search", message: q ? `Web search: ${q}` : "Web search", metadata: { status: item.status } });
      } else if (item.type === "message") {
        for (const c of item.content ?? []) {
          if (c.type === "output_text") text += c.text;
          if (c.type === "refusal") throw new AIProviderError(`Model refused: ${c.refusal}`, "bad_output");
        }
      }
    }
    let output: unknown;
    try {
      output = parseJsonOutput(text);
    } catch {
      throw new AIProviderError("Model did not return valid structured output", "bad_output");
    }
    const u = j.usage;
    return {
      output, rawText: text, sessionId: j.id ?? null, model: j.model ?? model, toolCalls, durationMs: Date.now() - started,
      usage: u ? { input_tokens: u.input_tokens ?? null, output_tokens: u.output_tokens ?? null, cached_tokens: u.input_tokens_details?.cached_tokens ?? null, reasoning_tokens: u.output_tokens_details?.reasoning_tokens ?? null } : null,
      usageSource: u ? "provider_reported" : "unavailable",
    };
  }
}

/**
 * Default price table (USD per 1M tokens) used ONLY for application-side cost estimates.
 * Editable in Settings → AI pricing; verify against https://openai.com/api/pricing before relying on it.
 */
export const DEFAULT_PRICES: Record<string, { input: number; cached_input: number; output: number }> = {
  "gpt-5": { input: 1.25, cached_input: 0.125, output: 10 },
  "gpt-5-mini": { input: 0.25, cached_input: 0.025, output: 2 },
  "gpt-5-nano": { input: 0.05, cached_input: 0.005, output: 0.4 },
  "gpt-4.1": { input: 2, cached_input: 0.5, output: 8 },
  "gpt-4.1-mini": { input: 0.4, cached_input: 0.1, output: 1.6 },
};
export const WEB_SEARCH_CALL_USD = 0.01;

export function estimateCost(model: string | null, usage: { input_tokens: number | null; output_tokens: number | null; cached_tokens: number | null } | null, toolCalls: number, prices = DEFAULT_PRICES) {
  if (!model || !usage) return null;
  const key = Object.keys(prices).sort((a, b) => b.length - a.length).find((k) => model === k || model.startsWith(k + "-"));
  if (!key) return null;
  const p = prices[key];
  const cached = usage.cached_tokens ?? 0;
  const input = Math.max(0, (usage.input_tokens ?? 0) - cached);
  return (input * p.input + cached * p.cached_input + (usage.output_tokens ?? 0) * p.output) / 1e6 + toolCalls * WEB_SEARCH_CALL_USD;
}
