import type { Db, Sql } from "../db/client";
import { DEFAULT_OPENAI_MODEL, estimateCost } from "./openai";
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

/** Reservations left behind by a crash stop counting after this long. */
const LIVE = "1 hour";

/** `extra`: the cost of the call about to be made (its reservation), so a call that would go over is refused before it runs. */
export async function budgetStatus(sql: Db, s: AIScope, extra = 0): Promise<string | null> {
  const [u] = s.projectId
    ? await sql`select coalesce(sum(estimated_cost_usd) filter (where usage_source <> 'reserved' or created_at > now() - ${LIVE}::interval),0)::float as cost, coalesce(sum(coalesce(input_tokens,0)+coalesce(output_tokens,0)),0)::bigint as tokens,
        bool_or(provider = 'openai_api' and estimated_cost_usd is null and usage_source <> 'unavailable') as unpriced
      from usage_records where project_id = ${s.projectId}`
    : [{ cost: 0, tokens: 0, unpriced: false }];
  if (s.providerId === "openai_api") {
    const [ws] = await sql`select settings from workspaces where id = ${s.workspaceId}`;
    const live = sql`and (usage_source <> 'reserved' or created_at > now() - ${LIVE}::interval)`;
    const [day] = await sql`select coalesce(sum(estimated_cost_usd),0)::float as cost from usage_records where workspace_id = ${s.workspaceId} and created_at > now() - interval '24 hours' ${live}`;
    const [month] = await sql`select coalesce(sum(estimated_cost_usd),0)::float as cost from usage_records where workspace_id = ${s.workspaceId} and created_at > date_trunc('month', now()) ${live}`;
    const caps = (ws?.settings ?? {}) as { daily_budget_usd?: number; monthly_budget_usd?: number };
    const budget = Number(s.budgetUsd ?? 0);
    if (s.projectId && !(budget > 0)) return "No spending budget set for this project. Set one in the project's advanced settings before using the paid OpenAI API.";
    if (u.unpriced) return "This model's price is unknown, so spending can't be capped. Pick a model with a listed price (Settings › Technical details).";
    const over = (spent: number, cap: number) => (extra > 0 ? spent + extra > cap : spent >= cap);
    const next = extra > 0 ? ` The next step could cost up to $${extra.toFixed(2)}.` : "";
    if (s.projectId && over(u.cost, budget)) return `Project budget reached ($${u.cost.toFixed(2)} of $${budget.toFixed(2)}).${next}`;
    if (caps.daily_budget_usd && over(day.cost, caps.daily_budget_usd)) return `Daily spending cap reached ($${day.cost.toFixed(2)} of $${caps.daily_budget_usd.toFixed(2)}).${next}`;
    if (caps.monthly_budget_usd && over(month.cost, caps.monthly_budget_usd)) return `Monthly spending cap reached ($${month.cost.toFixed(2)} of $${caps.monthly_budget_usd.toFixed(2)}).${next}`;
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

/** The most a paid call is expected to cost: its prompt, a full answer, and a few web searches. Null if the price is unknown. */
export const RESERVE_OUTPUT_TOKENS = 8000;
export function reserveFor(req: ExecuteRequest): number | null {
  const model = req.model || DEFAULT_OPENAI_MODEL;
  return estimateCost(model, { input_tokens: Math.ceil((req.instructions.length + req.input.length) / 3), output_tokens: RESERVE_OUTPUT_TOKENS, cached_tokens: 0 }, req.webSearch ? 5 : 0);
}

/**
 * Check budget → execute → record usage. Throws BudgetExceededError instead of calling the provider.
 * A paid call first reserves its likely cost, under a workspace-wide lock, so two calls at once can't both pass the
 * check and overshoot; the reservation is settled to the real figure afterwards, or removed if the call failed.
 */
export async function runAI(sql: Db, provider: AIProvider, scope: AIScope, req: ExecuteRequest): Promise<ExecuteResult> {
  const call = () => provider.execute({ ...req, workdirKey: req.workdirKey ?? scope.projectId ?? "workspace" });
  if (scope.providerId !== "openai_api") {
    const blocked = await budgetStatus(sql, scope);
    if (blocked) throw new BudgetExceededError(blocked);
    const r = await call();
    await recordUsage(sql, scope, r);
    return r;
  }
  const reserve = reserveFor(req);
  if (reserve == null) throw new BudgetExceededError("This model's price is unknown, so spending can't be capped. Pick a model with a listed price (Settings › Technical details).");
  const hold = async (tx: Db) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`atlas-budget:${scope.workspaceId}`}))`;
    const blocked = await budgetStatus(tx, scope, reserve);
    if (blocked) throw new BudgetExceededError(blocked);
    const [row] = await tx`insert into usage_records (workspace_id, project_id, run_id, provider, model, estimated_cost_usd, usage_source)
      values (${scope.workspaceId}, ${scope.projectId}, ${scope.runId ?? null}, ${scope.providerId}, ${req.model || DEFAULT_OPENAI_MODEL}, ${reserve}, 'reserved') returning id`;
    return row.id as string;
  };
  const id = "begin" in sql ? await (sql as Sql).begin(hold) : await hold(sql);
  let r: ExecuteResult;
  try {
    r = await call();
  } catch (e) {
    await sql`delete from usage_records where id = ${id} and usage_source = 'reserved'`;
    throw e;
  }
  const cost = estimateCost(r.model, r.usage, r.toolCalls);
  await sql`update usage_records set model = ${r.model}, input_tokens = ${r.usage?.input_tokens ?? null}, output_tokens = ${r.usage?.output_tokens ?? null},
      cached_tokens = ${r.usage?.cached_tokens ?? null}, reasoning_tokens = ${r.usage?.reasoning_tokens ?? null}, tool_calls = ${r.toolCalls},
      estimated_cost_usd = ${cost ?? reserve}, usage_source = ${cost == null ? "application_estimated" : r.usageSource}, duration_ms = ${r.durationMs}
    where id = ${id}`;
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
