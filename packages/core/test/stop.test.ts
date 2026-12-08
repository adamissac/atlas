import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import { createProject, listProjects } from "../src/domain/projects";
import { describeStop, stopBadge } from "../src/workflow/stop";
import { startProject, stopRun } from "../src/workflow/runs";

// F17: each way a run ends reads as what it is, with one fitting action, and never as raw error text.
const v = (status: string, reason: string, type: string | null) => describeStop({ status, stop_reason: reason }, type)!;

describe("describeStop", () => {
  it("tells done, nothing left and a limit apart", () => {
    expect(v("completed", "Goal reached: 10 people.", "run.completed")).toMatchObject({ kind: "goal_reached", tone: "ok", action: "results" });
    const left = v("completed", "No more people to find. Ended with 3 of 10 people. Of the others found: 4 already contacted.", "run.exhausted");
    expect(left).toMatchObject({ kind: "nothing_left", tone: "neutral", action: "instructions", title: "No more people to find." });
    expect(left.detail).toMatch(/already contacted/);
    expect(v("completed", "Stopped at the step limit with 2 of 10 people. Start again to continue.", "run.limit")).toMatchObject({ kind: "step_limit", action: "resume" });
  });

  it("names limits, disconnections and pauses without inventing quota", () => {
    expect(v("paused", "Daily budget of $1.00 reached", "budget.reached")).toMatchObject({ kind: "budget", action: "settings" });
    const usage = v("paused", "ChatGPT usage limit reached. Progress is saved; resume when you have usage again.", "provider.rate_limited");
    expect(usage).toMatchObject({ kind: "usage_limit", action: "resume" });
    expect(`${usage.title} ${usage.detail}`).not.toMatch(/\d+ (left|remaining)/);
    expect(v("paused", "The project's mailbox a@b.c needs reconnecting.", "provider.disconnected")).toMatchObject({ kind: "disconnected", title: "The mailbox needs reconnecting.", action: "connections" });
    expect(v("paused", "Codex sign-in expired", "provider.disconnected")).toMatchObject({ title: "The AI needs reconnecting." });
    expect(v("paused", "Project is not active", "project.paused")).toMatchObject({ kind: "paused_by_you" });
    expect(v("paused", "All outreach is paused. Resume it in Settings.", "project.paused")).toMatchObject({ kind: "all_paused", action: "settings" });
    expect(v("cancelled", "Cancelled by user", "run.cancelled")).toMatchObject({ kind: "cancelled", action: null });
  });

  it("a real error is an error, without the raw message", () => {
    const e = v("paused", "Paused after repeated errors: ECONNRESET at socket.ts:42 token=abc", "run.error");
    expect(e).toMatchObject({ kind: "error", tone: "err", action: "resume" });
    expect(`${e.title} ${e.detail}`).not.toMatch(/ECONNRESET|socket|token/);
    expect(v("failed", "something odd", null)).toMatchObject({ kind: "error", tone: "err" });
  });

  it("nothing to say when the run has no reason", () => {
    expect(describeStop({ status: "completed", stop_reason: null }, null)).toBeNull();
  });
});

describe("stopBadge", () => {
  const b = (status: string, run: string, type: string | null, reason = "x. y") => stopBadge(status, { status: run, stop_reason: reason, stop_type: type });
  it("a paused project that ran out of people doesn't read as paused by you", () => {
    expect(b("paused", "completed", "run.exhausted", "No more people to find. Ended with 2 of 10 people.")).toEqual({ label: "Nothing more found", tone: "neutral" });
    expect(b("paused", "paused", "provider.rate_limited")?.label).toBe("Usage limit");
    expect(b("paused", "paused", "run.error")).toEqual({ label: "Stopped: errors", tone: "err" });
  });
  it("leaves the plain status when the owner paused it, or when it's running or done", () => {
    expect(b("paused", "paused", "project.paused", "Project is not active")).toBeNull();
    expect(b("active", "running", null)).toBeNull();
    expect(b("completed", "completed", "run.completed", "Goal reached: 3 people.")).toBeNull();
  });
});

describe("listProjects knows how the last run stopped", () => {
  let sql: Sql;
  beforeAll(async () => { sql = await freshDb(); });
  afterAll(async () => sql?.end());
  it("returns the kind of the latest run's stop", async () => {
    const { userId, workspaceId } = await createOwner(sql, { email: "stop@example.com", password: "correct horse battery", name: "Owner" });
    const id = await createProject(sql, workspaceId, userId, { title: "Stops", master_prompt: "x", execution_config: { provider: "simulated" } as never });
    const runId = await startProject(sql, workspaceId, id);
    const [run] = await sql`select * from ai_runs where id = ${runId}`;
    await stopRun(sql, run as never, "completed", "No more people to find. Ended with 0 of 10 people.", "run.exhausted", "warning", false);
    const [p] = await listProjects(sql, workspaceId);
    expect(p.status).toBe("paused");
    expect(p.run_stop_type).toBe("run.exhausted");
    expect(stopBadge(p.status, { status: p.run_status, stop_reason: p.run_stop_reason, stop_type: p.run_stop_type })?.label).toBe("Nothing more found");
  });
});
