import { config } from "../config";
import { db } from "../db/client";
import { redact } from "../security/crypto";
import { runResearch } from "../research/research-loop";
import { defaultSearchProviders, type SearchProvider } from "../research/search";
import type { fetchPublicPage } from "../research/verify";
import { AIProviderError, type AIProvider, type Capabilities, type ConnectionCheck, type ExecuteRequest, type ExecuteResult } from "./types";

/**
 * Atlas's built-in models: open weights served by Atlas's own inference service (services/inference), reached over an
 * OpenAI-compatible HTTP API. No ChatGPT/Codex account is involved. Each entry is pinned to an exact revision, and its
 * name says what it is: an unchanged open model is "powered by", only a model Atlas actually trained may say "derived from".
 */
export interface AtlasModel {
  id: string;
  label: string;
  /** What the inference service loads. */
  repo: string;
  revision: string;
  base: string;
  license: string;
  runtime: string;
  quantization: string;
  modalities: ("text" | "image")[];
  capabilities: AtlasCapability[];
  /** "serving": run and measured on this code. "candidate": pinned, not yet measured here. */
  status: "serving" | "candidate";
}
export type AtlasCapability = "generateText" | "generateStructured" | "plan" | "extract" | "chooseBrowserAction" | "verifyOutcome";

export const ATLAS_MODELS: AtlasModel[] = [
  {
    id: "atlas-fast", label: "Atlas Fast (powered by Qwen3.5-4B)", repo: "mlx-community/Qwen3.5-4B-MLX-4bit",
    revision: "32f3e8ecf65426fc3306969496342d504bfa13f3", base: "Qwen/Qwen3.5-4B@851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a", license: "apache-2.0",
    runtime: "mlx-vlm 0.8.4", quantization: "4-bit MLX", modalities: ["text", "image"],
    capabilities: ["generateText", "generateStructured", "plan", "extract", "chooseBrowserAction", "verifyOutcome"], status: "serving",
  },
  {
    id: "atlas-advanced", label: "Atlas Advanced (powered by Qwen3.5-9B)", repo: "mlx-community/Qwen3.5-9B-MLX-4bit",
    revision: "938d8919941c6e7efd3c7150eff7fe9d12afa631", base: "Qwen/Qwen3.5-9B@c202236235762e1c871ad0ccb60c8ee5ba337b9a", license: "apache-2.0",
    runtime: "mlx-vlm 0.8.4", quantization: "4-bit MLX", modalities: ["text", "image"],
    capabilities: ["generateText", "generateStructured", "plan", "extract", "chooseBrowserAction", "verifyOutcome"], status: "candidate",
  },
];
export const ATLAS_DEFAULT_MODEL = "atlas-fast";

export function atlasModel(id?: string | null): AtlasModel {
  const m = ATLAS_MODELS.find((x) => x.id === (id || ATLAS_DEFAULT_MODEL));
  if (!m) throw new AIProviderError(`"${id}" is not an Atlas model. Choose one of: ${ATLAS_MODELS.map((x) => x.id).join(", ")}.`, "unavailable");
  return m;
}

/** The first {...} JSON value in a model's text, ignoring any thinking block or code fence around it. */
export function extractJson(text: string): unknown {
  const t = text.replace(/<think>[\s\S]*?<\/think>/g, "");
  const start = t.indexOf("{");
  if (start < 0) throw new AIProviderError("The model did not return JSON.", "bad_output");
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try { return JSON.parse(t.slice(start, i + 1)); } catch { break; }
    }
  }
  throw new AIProviderError("The model returned JSON that could not be read.", "bad_output");
}

export type AtlasImage = { mime: "image/png" | "image/jpeg"; base64: string };

const CUT_OFF = "The model's answer was cut off before it finished.";

export class AtlasProvider implements AIProvider {
  readonly id = "atlas" as const;
  /** `search`: the search services research may use (default: what the owner configured; none means no research). */
  constructor(private o: { baseUrl?: string; apiKey?: string; timeoutMs?: number; search?: SearchProvider[]; fetchPage?: typeof fetchPublicPage } = {}) {}
  private get search() { return this.o.search ?? defaultSearchProviders(); }

  private get baseUrl() { return (this.o.baseUrl ?? config.atlasInferenceUrl).replace(/\/$/, ""); }
  private headers() {
    const key = this.o.apiKey ?? config.atlasInferenceKey;
    return { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) };
  }

  getCapabilities(): Capabilities {
    // True only when a search service is set up: the model cannot read the live internet by itself.
    const webSearch = this.search.length > 0;
    return {
      persistentSessions: false, resumeSessions: false, streamingEvents: false, structuredOutput: true, webSearch, interrupt: true,
      usageReporting: "provider_reported_tokens", costReporting: "none", subscriptionBased: false,
      unsupported: webSearch ? [] : ["Web search: a model cannot read the live internet by itself. Research needs a separate search service."],
    };
  }

  async validateConnection(): Promise<ConnectionCheck> {
    try {
      const r = await fetch(`${this.baseUrl}/models`, { headers: this.headers(), signal: AbortSignal.timeout(4000) });
      if (!r.ok) return { ok: false, detail: `Atlas's model service answered ${r.status}.` };
      return { ok: true, detail: "Atlas's model service is running.", models: ATLAS_MODELS.map((m) => m.id) };
    } catch (e) {
      return { ok: false, detail: `Atlas's model service is not running at ${this.baseUrl} (${redact((e as Error).message)}). Start it with pnpm models.` };
    }
  }

  async execute(req: ExecuteRequest & { images?: AtlasImage[]; maxTokens?: number; temperature?: number }): Promise<ExecuteResult> {
    if (!req.webSearch) return this.chat(req);
    // Never research blind: a caller that needs the web must use a search service, not hope the model knows.
    const providers = this.search;
    if (!providers.length) throw new AIProviderError("Atlas's built-in models can't search the web by themselves. This step needs web search.", "unavailable");
    return runResearch(req, { providers, fetchPage: this.o.fetchPage, ask: (o) => this.chat({ ...o, model: req.model, signal: req.signal, webSearch: false }) });
  }

  /** A small model sometimes repeats one phrase until it is cut off. At temperature 0 the same prompt loops again, so the one retry is sampled. */
  private async chat(req: ExecuteRequest & { images?: AtlasImage[]; maxTokens?: number; temperature?: number }): Promise<ExecuteResult> {
    try { return await this.turn(req); } catch (e) {
      if (!(e instanceof AIProviderError && e.message === CUT_OFF) || req.temperature !== undefined) throw e;
      return this.turn({ ...req, temperature: 0.7 });
    }
  }

  /** One model turn: no network beyond Atlas's own model service. */
  private async turn(req: ExecuteRequest & { images?: AtlasImage[]; maxTokens?: number; temperature?: number }): Promise<ExecuteResult> {
    const model = atlasModel(req.model);
    const started = Date.now();
    const user = req.images?.length
      ? [...req.images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${i.base64}` } })), { type: "text", text: req.input }]
      : req.input;
    const signal = AbortSignal.any([AbortSignal.timeout(this.o.timeoutMs ?? 120_000), ...(req.signal ? [req.signal] : [])]);
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST", headers: this.headers(), signal,
        body: JSON.stringify({
          model: model.repo, max_tokens: req.maxTokens ?? 1200, temperature: req.temperature ?? 0, stream: false,
          messages: [{ role: "system", content: `${req.instructions}\n\nAnswer with one JSON object that matches the schema. No other text.` }, { role: "user", content: user }],
          response_format: { type: "json_schema", json_schema: { name: req.schemaName, schema: req.schema } },
        }),
      });
    } catch (e) {
      if (req.signal?.aborted) throw new AIProviderError("Stopped.", "aborted");
      throw new AIProviderError(`Atlas's model service did not answer (${redact((e as Error).message)}). Is it running? pnpm models`, "unavailable");
    }
    if (!res.ok) throw new AIProviderError(`Atlas's model service answered ${res.status}: ${redact((await res.text()).slice(0, 300))}`, res.status === 429 ? "rate_limit" : "unavailable");
    const body = (await res.json()) as { model?: string; choices?: { finish_reason?: string; message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number } };
    const rawText = body.choices?.[0]?.message?.content ?? "";
    const u = body.usage;
    let output: unknown;
    try { output = extractJson(rawText); } catch (e) {
      if (body.choices?.[0]?.finish_reason === "length") throw new AIProviderError(CUT_OFF, "bad_output");
      throw e;
    }
    return {
      output, rawText, sessionId: null,
      // The pinned revision is part of the name, so a run's record says exactly which weights answered.
      // When the service runs with an adapter Atlas trained (ATLAS_ADAPTER), the record says so: it is no longer the unchanged model.
      model: `${model.id}${config.atlasAdapter ? ` + adapter ${config.atlasAdapter}` : ""} (${model.repo}@${model.revision.slice(0, 8)})`,
      usage: u ? { input_tokens: u.prompt_tokens ?? u.input_tokens ?? null, output_tokens: u.completion_tokens ?? u.output_tokens ?? null, cached_tokens: null, reasoning_tokens: null } : null,
      usageSource: u ? "provider_reported" : "unavailable", toolCalls: 0, durationMs: Date.now() - started,
    };
  }
}

let health: { at: number; ok: boolean } | undefined;
/** Is Atlas's own model service answering? Remembered for 30 seconds so pages can ask on every load. Never checked on a hosted site without a configured service. */
export async function atlasModelsOnline(): Promise<boolean> {
  // Hosted, the models run on the owner's Mac: trust what its worker or Tasks runner reported in the last 45 seconds.
  if (config.isHosted && !process.env.ATLAS_INFERENCE_URL) return (await db()`select 1 from worker_heartbeats where last_seen_at > now() - interval '45 seconds' and capabilities->>'models' = 'true' limit 1`.catch(() => [])).length > 0;
  if (health && Date.now() - health.at < 30_000) return health.ok;
  const ok = await fetch(`${config.atlasInferenceUrl.replace(/\/$/, "")}/models`, { signal: AbortSignal.timeout(1500), headers: config.atlasInferenceKey ? { authorization: `Bearer ${config.atlasInferenceKey}` } : {} }).then((r) => r.ok, () => false);
  health = { at: Date.now(), ok };
  return ok;
}
