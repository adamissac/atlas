/** Normalized AI execution provider interface. */

export type ProviderId = "atlas" | "codex_local" | "openai_api" | "simulated";

export interface Capabilities {
  persistentSessions: boolean;
  resumeSessions: boolean;
  streamingEvents: boolean;
  structuredOutput: boolean;
  webSearch: boolean;
  interrupt: boolean;
  usageReporting: "provider_reported_tokens" | "none";
  costReporting: "application_estimated" | "none";
  subscriptionBased: boolean;
  unsupported: string[];
}

export interface Usage {
  input_tokens: number | null;
  output_tokens: number | null;
  cached_tokens: number | null;
  reasoning_tokens: number | null;
}

export interface AgentStreamEvent {
  type: string; // e.g. tool.web_search, tool.command, agent.message, agent.reasoning
  message: string;
  metadata?: Record<string, unknown>;
}

export interface ExecuteRequest {
  sessionId?: string | null;
  instructions: string;
  input: string;
  schema: Record<string, unknown>;
  schemaName: string;
  model?: string;
  reasoningEffort?: "minimal" | "low" | "medium" | "high";
  webSearch: boolean;
  signal?: AbortSignal;
  /** Isolation key for providers that use a working directory (Codex): one scratch dir per project. */
  workdirKey?: string;
  onEvent?: (e: AgentStreamEvent) => void | Promise<void>;
}

export interface ExecuteResult {
  output: unknown;
  rawText: string;
  sessionId: string | null;
  model: string | null;
  usage: Usage | null;
  usageSource: "provider_reported" | "unavailable";
  toolCalls: number;
  durationMs: number;
}

export interface ConnectionCheck {
  ok: boolean;
  detail: string;
  account?: string;
  models?: string[];
}

export interface AIProvider {
  readonly id: ProviderId;
  getCapabilities(): Capabilities;
  validateConnection(): Promise<ConnectionCheck>;
  execute(req: ExecuteRequest): Promise<ExecuteResult>;
}

export class AIProviderError extends Error {
  constructor(message: string, public kind: "rate_limit" | "usage_limit" | "auth" | "unavailable" | "bad_output" | "aborted" | "other", public retryAfterSeconds?: number) {
    super(message);
  }
}
