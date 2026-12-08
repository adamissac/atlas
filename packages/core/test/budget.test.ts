// NEXT_PRODUCT_AUDIT.md finding 22: paid calls reserve their cost first, so calls at the same time can't overshoot.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { createProject } from "../src/domain/projects";
import { BudgetExceededError, reserveFor, runAI } from "../src/ai/gate";
import type { AIProvider, ExecuteRequest, ExecuteResult } from "../src/ai/types";
import { freshDb } from "./helpers";

let sql: Sql;
let ws: string;
let user: string;

/** Pretends to be the paid API: waits a little, then reports small real usage. Never touches the network. */
class FakePaid implements AIProvider {
  readonly id = "openai_api" as const;
  calls = 0;
  fail = false;
  /** When set, a call that got through waits until this resolves (so every call has been let in or refused first). */
  hold: Promise<void> | null = null;
  getCapabilities() { return { persistentSessions: false, resumeSessions: false, streamingEvents: false, structuredOutput: true, webSearch: true, interrupt: true, usageReporting: "provider_reported_tokens" as const, costReporting: "none" as const, subscriptionBased: false, unsupported: [] }; }
  async validateConnection() { return { ok: true, detail: "fake" }; }
  async execute(): Promise<ExecuteResult> {
    this.calls++;
    if (this.hold) await this.hold;
    await new Promise((r) => setTimeout(r, 50));
    if (this.fail) throw new Error("network down");
    return { output: {}, rawText: "", sessionId: null, model: "gpt-5-mini", usage: { input_tokens: 1000, output_tokens: 500, cached_tokens: 0, reasoning_tokens: 0 }, usageSource: "provider_reported", toolCalls: 0, durationMs: 50 };
  }
}
const req: ExecuteRequest = { instructions: "x".repeat(300), input: "y".repeat(3000), schema: {}, schemaName: "t", webSearch: false };

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "b@example.com", password: "correct horse battery", name: "B" }));
});
afterAll(async () => sql?.end());

describe("finding 22: paid calls can't overshoot the budget together", () => {
  it("ten calls at once with room for three: only three run; each is settled to its real cost", async () => {
    const each = reserveFor(req)!;
    expect(each).toBeGreaterThan(0);
    const p = await createProject(sql, ws, user, { title: "Paid", master_prompt: "x", execution_config: { provider: "openai_api", budget_usd: each * 3.5 } as never });
    const ai = new FakePaid();
    // A call that finishes is settled to its real, smaller cost, which can make room for one more: that is allowed and
    // never overshoots. To test the race itself, no call finishes until all ten were let in or refused.
    let decided = 0;
    let release!: () => void;
    ai.hold = new Promise<void>((r) => { release = r; });
    const scope = { workspaceId: ws, projectId: p, providerId: "openai_api", budgetUsd: each * 3.5 };
    const calls = Array.from({ length: 10 }, () => {
      const c = runAI(sql, ai, scope, req);
      c.catch(() => {}).finally(() => { if (++decided + ai.calls >= 10) release(); });
      return c;
    });
    const watch = setInterval(() => { if (decided + ai.calls >= 10) release(); }, 5);
    const out = await Promise.allSettled(calls);
    clearInterval(watch);
    expect(ai.calls).toBe(3);
    expect(out.filter((o) => o.status === "rejected").every((o) => (o as PromiseRejectedResult).reason instanceof BudgetExceededError)).toBe(true);
    const rows = await sql`select usage_source, estimated_cost_usd::float as c from usage_records where project_id = ${p}`;
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.usage_source === "provider_reported" && r.c < each)).toBe(true);
  });

  it("without holding calls back, more may fit as earlier ones settle lower, but spending never passes the budget", async () => {
    const each = reserveFor(req)!;
    const budget = each * 3.5;
    const p = await createProject(sql, ws, user, { title: "Paid1b", master_prompt: "x", execution_config: { provider: "openai_api", budget_usd: budget } as never });
    const ai = new FakePaid();
    await Promise.allSettled(Array.from({ length: 10 }, () => runAI(sql, ai, { workspaceId: ws, projectId: p, providerId: "openai_api", budgetUsd: budget }, req)));
    expect(ai.calls).toBeGreaterThanOrEqual(3);
    const [{ spent }] = await sql`select coalesce(sum(estimated_cost_usd), 0)::float as spent from usage_records where project_id = ${p}`;
    expect(spent).toBeLessThanOrEqual(budget);
  });

  it("a failed call gives its reservation back", async () => {
    const p = await createProject(sql, ws, user, { title: "Paid2", master_prompt: "x", execution_config: { provider: "openai_api", budget_usd: 5 } as never });
    const ai = new FakePaid();
    ai.fail = true;
    await expect(runAI(sql, ai, { workspaceId: ws, projectId: p, providerId: "openai_api", budgetUsd: 5 }, req)).rejects.toThrow(/network/);
    expect(await sql`select 1 from usage_records where project_id = ${p}`).toHaveLength(0);
  });

  it("an unpriced model is refused before any call", async () => {
    const p = await createProject(sql, ws, user, { title: "Paid3", master_prompt: "x", execution_config: { provider: "openai_api", budget_usd: 5 } as never });
    const ai = new FakePaid();
    await expect(runAI(sql, ai, { workspaceId: ws, projectId: p, providerId: "openai_api", budgetUsd: 5 }, { ...req, model: "mystery-model" })).rejects.toThrow(/price is unknown/);
    expect(ai.calls).toBe(0);
  });
});
