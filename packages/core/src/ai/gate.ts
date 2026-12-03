import type { Db } from "../db/client";
import { estimateCost } from "./openai";
import { AIProviderError, type AIProvider, type ExecuteRequest, type ExecuteResult } from "./types";

/**
 * The one door every AI call goes through (research, email writing, regeneration, chat, follow-ups).
 * It enforces the project/workspace budget BEFORE the call and records usage AFTER it, so no path can spend
 * without being counted. Atlas never switches providers on its own: the caller passes the configured one.
 */
export interface AIScope {
  workspaceId: string;
  projectId: string | null;
  runId?: string | null;
  providerId: string;
  budgetUsd?: number;
  tokenBudget?: number;
}

export class BudgetExceededError extends AIProviderError {
  constructor(message: string) {
    super(message, "usage_limit");
    this.name = "BudgetExceededError";
  }
}

export async function budgetStatus(sql: Db, s: AIScope): Promise<string | null> {
  const [u] = s.projectId
    ? await sql`select coalesce(sum(estimated_cost_usd),0)::float as cost, coalesce(sum(coalesce(input_tokens,0)+coalesce(output_tokens,0)),0)::bigint as tokens,
        bool_or(provider = 'openai_api' and estimated_cost_usd is null and usage_source <> 'unavailable') as unpriced
      from usage_records where project_id = ${s.projectId}`
    : [{ cost: 0, tokens: 0, unpriced: false }];
  if (s.providerId === "openai_api") {
    const [ws] = await sql`select settings from workspaces where id = ${s.workspaceId}`;
    const [day] = await sql`select coalesce(sum(estimated_cost_usd),0)::float as cost from usage_records where workspace_id = ${s.workspaceId} and created_at > now() - interval '24 hours'`;
    const [month] = await sql`select coalesce(sum(estimated_cost_usd),0)::float as cost from usage_records where workspace_id = ${s.workspaceId} and created_at > date_trunc('month', now())`;
    const caps = (ws?.settings ?? {}) as { daily_budget_usd?: number; monthly_budget_usd?: number };
    const budget = Number(s.budgetUsd ?? 0);
    if (s.projectId && !(budget > 0)) return "No spending budget set for this project. Set one in the project's advanced settings before using the paid OpenAI API.";
    if (u.unpriced) return "This model's price is unknown, so spending can't be capped. Pick a model with a listed price (Settings › Technical details).";
    if (s.projectId && u.cost >= budget) return `Project budget reached ($${u.cost.toFixed(2)} of $${budget.toFixed(2)}).`;
    if (caps.daily_budget_usd && day.cost >= caps.daily_budget_usd) return `Daily spending cap reached ($${day.cost.toFixed(2)}).`;
    if (caps.monthly_budget_usd && month.cost >= caps.monthly_budget_usd) return `Monthly spending cap reached ($${month.cost.toFixed(2)}).`;
  }
  const tokenBudget = Number(s.tokenBudget ?? 0);
  if (tokenBudget > 0 && Number(u.tokens) >= tokenBudget) return `Token limit reached (${u.tokens} tokens).`;
  return null;
}

export async function recordUsage(sql: Db, s: AIScope, r: ExecuteResult) {
  const cost = s.providerId === "openai_api" ? estimateCost(r.model, r.usage, r.toolCalls) : null;
  await sql`insert into usage_records (workspace_id, project_id, run_id, provider, model, input_tokens, output_tokens, cached_tokens, reasoning_tokens, tool_calls, estimated_cost_usd, usage_source, duration_ms)
    values (${s.workspaceId}, ${s.projectId}, ${s.runId ?? null}, ${s.providerId}, ${r.model}, ${r.usage?.input_tokens ?? null}, ${r.usage?.output_tokens ?? null},
      ${r.usage?.cached_tokens ?? null}, ${r.usage?.reasoning_tokens ?? null}, ${r.toolCalls}, ${cost}, ${r.usageSource}, ${r.durationMs})`;
}

/** Check budget → execute → record usage. Throws BudgetExceededError instead of calling the provider. */
export async function runAI(sql: Db, provider: AIProvider, scope: AIScope, req: ExecuteRequest): Promise<ExecuteResult> {
  const blocked = await budgetStatus(sql, scope);
  if (blocked) throw new BudgetExceededError(blocked);
  const r = await provider.execute({ ...req, workdirKey: req.workdirKey ?? scope.projectId ?? "workspace" });
  await recordUsage(sql, scope, r);
  return r;
}

/** Budget fields of a project's execution config. */
export function projectScope(
  p: { id: string; workspace_id: string; execution_config: { provider: string; budget_usd?: number; token_budget?: number } },
  runId?: string | null,
): AIScope {
  return {
    workspaceId: p.workspace_id, projectId: p.id, runId: runId ?? null, providerId: p.execution_config.provider,
    budgetUsd: p.execution_config.budget_usd, tokenBudget: p.execution_config.token_budget,
  };
}
