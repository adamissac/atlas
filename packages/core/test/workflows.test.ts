import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import { createProject, getProject, updateProject } from "../src/domain/projects";
import { normalizeUrl } from "../src/domain/normalize";
import { RESULT_COLUMNS, resultRows, toCsv } from "../src/domain/tracker";
import { getTemplate } from "../src/domain/templates";
import { findingOnPage } from "../src/research/verify";
import { startProject } from "../src/workflow/runs";
import { handleJob } from "../src/workflow/handlers";
import type { Job } from "../src/workflow/queue";
import type { Verifier } from "../src/workflow/goal-loop";
import { SimulatedProvider } from "../src/ai/simulated";
import type { AIProvider, ExecuteRequest, ExecuteResult } from "../src/ai/types";

let sql: Sql;
let ws: string;
let user: string;

/** Scripted AI: findings answers come from a queue. */
class Scripted implements AIProvider {
  readonly id = "simulated" as const;
  answers: unknown[] = [];
  calls: { schema: string; input: string }[] = [];
  getCapabilities() { return { persistentSessions: false, resumeSessions: false, streamingEvents: false, structuredOutput: true, webSearch: true, interrupt: true, usageReporting: "none" as const, costReporting: "none" as const, subscriptionBased: false, unsupported: [] }; }
  async validateConnection() { return { ok: true, detail: "scripted" }; }
  async execute(req: ExecuteRequest): Promise<ExecuteResult> {
    this.calls.push({ schema: req.schemaName, input: req.input });
    const output = this.answers.shift() ?? { search_summary: "nothing", exhausted: true, sources_to_explore: [], results: [] };
    return { output, rawText: "", sessionId: null, model: "scripted", usage: null, usageSource: "unavailable", toolCalls: 0, durationMs: 1 };
  }
}
const finding = (n: number, o: Record<string, unknown> = {}) => ({
  title: `Result ${n}`, summary: "s", url: `https://www.example.org/r/${n}`, source_title: "src", evidence: `quoted text for result ${n} here`, confidence: 0.9,
  organization: null, deadline: null, location: null, eligibility: null, ...o,
});
const answer = (results: unknown[], o: { exhausted?: boolean; sources?: unknown[] } = {}) => ({ search_summary: "s", exhausted: o.exhausted ?? false, sources_to_explore: o.sources ?? [], results });
/** Verifier: results whose URL ends in /bad are "not on the page". */
const checks: string[] = [];
const verifier: Verifier = {
  person: async () => { throw new Error("no people in this workflow"); },
  email: async () => { throw new Error("no email in this workflow"); },
  publication: async () => { throw new Error("no publications in this workflow"); },
  finding: async (f) => { checks.push(f.url); return f.url.endsWith("/bad") ? { status: "unverified", detail: "quote not found" } : { status: "verified", detail: "quote found" }; },
};

async function newProject(workflow: "research" | "opportunities", extra: Record<string, unknown> = {}) {
  return createProject(sql, ws, user, {
    workflow, title: `P${Math.random()}`, objective: "o", master_prompt: "find things", targets: { topics: "batteries" },
    execution_config: { provider: "simulated", max_candidates_per_step: 5, max_steps_per_run: 20, mode: "research_and_drafts", ...extra } as never,
  });
}
async function step(projectId: string, provider: AIProvider, v: Verifier | undefined = verifier) {
  const [j] = await sql<Job[]>`update workflow_jobs set status = 'running', locked_by = 'test', attempts = attempts + 1, lease_expires_at = now() + interval '1 minute'
    where id = (select id from workflow_jobs where project_id = ${projectId} and type = 'project.step' and status = 'queued' order by created_at limit 1) returning *`;
  if (!j) return false;
  await handleJob(sql, j, { provider, verifier: v });
  await sql`update workflow_jobs set status = 'succeeded' where id = ${j.id} and status = 'running'`;
  return true;
}
const run = async (p: string) => (await sql`select * from ai_runs where project_id = ${p} order by created_at desc limit 1`)[0];
const items = (p: string) => sql`select * from research_items where project_id = ${p} order by created_at`;

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "wf@example.com", password: "correct horse battery", name: "WF" }));
});
afterAll(async () => sql?.end());

describe("Research and Opportunities projects", () => {
  it("never draft email: mode is forced to research-only and no mailbox work is queued", async () => {
    const p = await newProject("research");
    const proj = await getProject(sql, ws, p);
    expect(proj.workflow).toBe("research");
    expect(proj.execution_config.mode).toBe("research_only");
    await updateProject(sql, ws, p, { execution_config: { mode: "research_and_drafts" } as never });
    expect((await getProject(sql, ws, p)).execution_config.mode).toBe("research_only");
    expect(await sql`select type from workflow_jobs where project_id = ${p}`).toHaveLength(0); // no mailbox backfill
  });

  it("stores sourced findings with Atlas's own check, no people, contacts or drafts", async () => {
    const p = await newProject("research");
    const ai = new Scripted();
    ai.answers.push(answer([finding(1), finding(2, { url: "https://example.org/r/bad" }), { title: "x", url: "not a url" }], { sources: [{ name: "Some Archive", url: "https://example.org/a" }] }));
    await startProject(sql, ws, p);
    await step(p, ai);
    const rows = await items(p);
    expect(rows.map((r) => [r.kind, r.title, r.verification_status])).toEqual([["finding", "Result 1", "verified"], ["finding", "Result 2", "unverified"]]);
    expect(rows[0].data).toMatchObject({ evidence: "quoted text for result 1 here", check: "quote found" });
    expect(ai.calls[0].schema).toBe("research_findings");
    expect(ai.calls[0].input).toContain("VERBATIM quote");
    for (const t of ["project_candidates", "project_contacts", "email_drafts"]) expect(await sql`select 1 from ${sql(t)} where project_id = ${p}`).toHaveLength(0);
    expect(await sql`select 1 from workflow_jobs where type = 'mail.sync' and project_id = ${p}`).toHaveLength(0);
    expect((await sql`select kind, label from discovery_frontier where project_id = ${p}`)[0]).toMatchObject({ kind: "source", label: "Some Archive" });
    expect((await run(p)).checkpoint).toMatchObject({ step: 1, qualified: 1 });
  });

  it("dedupes by normalized URL across steps (no second page fetch) and the next prompt lists what it has", async () => {
    const p = await newProject("research");
    const ai = new Scripted();
    ai.answers.push(answer([finding(7)]), answer([finding(7, { url: "http://example.org/r/7/?utm_source=x#top", title: "Same page again" }), finding(8)]));
    await startProject(sql, ws, p);
    await step(p, ai);
    checks.length = 0;
    await step(p, ai);
    expect((await items(p)).map((r) => r.title)).toEqual(["Result 7", "Result 8"]);
    expect(checks).toEqual(["https://www.example.org/r/8"]);
    expect(ai.calls[1].input).toContain("ALREADY_SEEN_COUNT: 1");
    expect(ai.calls[1].input).toContain("Result 7");
  });

  it("stops when the goal is reached, counting only results Atlas verified", async () => {
    const p = await newProject("research", { max_qualified_total: 2 });
    const ai = new Scripted();
    ai.answers.push(answer([finding(1, { url: "https://example.org/x/bad" }), finding(2)]), answer([finding(3), finding(4)]));
    await startProject(sql, ws, p);
    await step(p, ai);
    expect((await run(p)).status).toBe("running");
    await step(p, ai);
    const r = await run(p);
    expect(r.status).toBe("completed");
    expect(r.stop_reason).toMatch(/Goal reached: 2 verified findings/);
    expect(await items(p)).toHaveLength(3); // stopped before storing result 4
  });

  it("completes when nothing new is left to explore", async () => {
    const p = await newProject("research");
    await startProject(sql, ws, p);
    await step(p, new Scripted()); // default answer: exhausted, no results, no sources
    const r = await run(p);
    expect(r.status).toBe("completed");
    expect(r.stop_reason).toMatch(/Nothing more to find. Ended with 0 of/);
    expect((await sql`select status from projects where id = ${p}`)[0].status).not.toBe("completed"); // not "done" without results
  });

  it("opportunities keep deadline, location and the user's status; bad deadlines become null; export uses result columns", async () => {
    const p = await newProject("opportunities");
    const ai = new Scripted();
    ai.answers.push(answer([
      finding(1, { title: "Fellowship A", organization: "Foundation A", deadline: "2027-03-01", location: "Remote", eligibility: "Undergraduates" }),
      finding(2, { title: "Program B", deadline: "next spring" }),
    ]));
    await startProject(sql, ws, p);
    await step(p, ai);
    expect(ai.calls[0].input).toContain("currently open OPPORTUNITIES");
    const rows = await items(p);
    expect(rows.map((r) => [r.kind, r.user_status, r.data.deadline])).toEqual([["opportunity", "new", "2027-03-01"], ["opportunity", "new", null]]);
    await sql`update research_items set user_status = 'applied' where id = ${rows[0].id}`;
    const out = await resultRows(sql, ws, p);
    expect(out[0]).toMatchObject({ title: "Fellowship A", organization: "Foundation A", deadline: "2027-03-01", user_status: "applied", verification_status: "verified" });
    const csv = toCsv(out, RESULT_COLUMNS).split("\r\n");
    expect(csv[0]).toBe(RESULT_COLUMNS.map(([, l]) => l).join(","));
    expect(csv[1]).toContain("Fellowship A,Foundation A,2027-03-01,Remote");
    expect(await resultRows(sql, "00000000-0000-0000-0000-000000000000", p)).toHaveLength(0); // scoped by workspace
  });

  it("runs end to end with the simulated provider", async () => {
    const p = await newProject("opportunities", { max_candidates_per_step: 2 });
    await startProject(sql, ws, p);
    const sim = new SimulatedProvider();
    for (let i = 0; i < 6 && (await step(p, sim, undefined)); i++);
    expect((await run(p)).status).toBe("completed");
    const rows = await items(p);
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.kind === "opportunity" && r.data.deadline && r.verification_status === "verified")).toBe(true);
  });

  it("marks several results at once, and only this workspace's", async () => {
    const { markResults } = await import("../src/domain/tracker");
    const mine = await sql`select id from research_items where workspace_id = ${ws} and kind in ('finding', 'opportunity') limit 2`;
    const [other] = await sql`insert into workspaces (name) values ('elsewhere') returning id`;
    const theirProject = await createProject(sql, other.id, null, { title: "Theirs", workflow: "research", master_prompt: "x" });
    const [theirs] = await sql`insert into research_items (workspace_id, project_id, kind, title, url) values (${other.id}, ${theirProject}, 'finding', 'Not mine', 'https://example.org/x') returning id`;
    expect(await markResults(sql, ws, [...mine.map((m) => m.id), theirs.id, "not-an-id"], "dismissed")).toBe(mine.length);
    expect((await sql`select user_status from research_items where id = ${theirs.id}`)[0].user_status).not.toBe("dismissed");
    expect((await sql`select count(*)::int as n from research_items where id in ${sql(mine.map((m) => m.id))} and user_status = 'dismissed'`)[0].n).toBe(mine.length);
    expect(await markResults(sql, ws, [], "dismissed")).toBe(0);
  });

  it("templates map to workflows", () => {
    expect(getTemplate("general")?.workflow).toBe("research");
    expect(getTemplate("internship")?.workflow).toBe("opportunities");
    expect(getTemplate("undergrad_research")?.workflow).toBe("outreach");
  });
});

describe("result checks", () => {
  const html = `<html><body><h1>Summer Fellowship 2027</h1><p>Applications close on March 1, 2027. The fellowship is open to undergraduates in any field.</p></body></html>`;
  const f = (evidence: string, title = "Unrelated title") => ({ url: "https://example.org/f", title, evidence });
  it("verified only when the quote is on the page", () => {
    expect(findingOnPage(html, f("Applications close on March 1, 2027.")).status).toBe("verified");
    expect(findingOnPage(html, f("The fellowship is open to undergraduates in any field")).status).toBe("verified");
    expect(findingOnPage(html, f("Applications close on April 30", "Summer Fellowship 2027")).status).toBe("partially_verified");
    expect(findingOnPage(html, f("Applications close on April 30")).status).toBe("unverified");
    expect(findingOnPage(html, f("close")).status).toBe("unverified"); // too short to count as a quote
  });
  it("normalizes URLs for dedupe", () => {
    expect(normalizeUrl("http://WWW.Example.org/a/?utm_source=x&b=2&a=1#frag")).toBe("https://example.org/a?a=1&b=2");
    expect(normalizeUrl("https://example.org/a/")).toBe(normalizeUrl("https://www.example.org/a"));
    expect(normalizeUrl("https://example.org/")).toBe(normalizeUrl("https://example.org"));
  });
});

describe("P1 scheduled re-checks of a research project", () => {
  async function finished() {
    const p = await newProject("research", { target_count: 2 });
    const ai = new Scripted();
    ai.answers.push(answer([finding(901), finding(902)]));
    await startProject(sql, ws, p);
    while (await step(p, ai)) { /* run to the end */ }
    expect((await items(p)).length).toBe(2);
    return { p, ai };
  }
  const due = (p: string) => sql`update projects set monitor_next_at = now() - interval '1 minute' where id = ${p}`;
  const notes = (p: string) => sql`select * from notifications where workspace_id = ${ws} and link like ${`/projects/${p}%`} and kind = 'monitor'`;

  it("nothing new: a run happens, the project says so, and nobody is notified", async () => {
    const { setMonitor, startDueMonitors } = await import("../src/workflow/monitor");
    const { p, ai } = await finished();
    await setMonitor(sql, ws, p, "weekly");
    expect(await startDueMonitors(sql)).toBe(0); // not due yet
    await due(p);
    expect(await startDueMonitors(sql)).toBe(1);
    expect(await startDueMonitors(sql)).toBe(0); // already started: not twice
    ai.answers.push(answer([finding(901)], { exhausted: true })); // only what it already has
    while (await step(p, ai)) { /* */ }
    expect((await getProject(sql, ws, p)).current_step).toMatch(/Checked again: nothing new\. Next check/);
    expect(await notes(p)).toHaveLength(0);
    const [{ monitor_next_at }] = await sql`select monitor_next_at from projects where id = ${p}`;
    expect(new Date(monitor_next_at).getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
  });

  it("something new: it is added and one notification says how many", async () => {
    const { setMonitor, startDueMonitors } = await import("../src/workflow/monitor");
    const { p, ai } = await finished();
    await setMonitor(sql, ws, p, "daily");
    await due(p);
    expect(await startDueMonitors(sql)).toBe(1);
    ai.answers.push(answer([finding(903), finding(904)], { exhausted: true }));
    while (await step(p, ai)) { /* */ }
    expect((await items(p)).length).toBe(4);
    const n = await notes(p);
    expect(n).toHaveLength(1);
    expect(n[0].title).toMatch(/^2 new/);
  });

  it("a paused project, an outreach project, and 'off' are not re-checked", async () => {
    const { setMonitor, startDueMonitors } = await import("../src/workflow/monitor");
    const { p } = await finished();
    await setMonitor(sql, ws, p, "weekly");
    await due(p);
    const { pauseProject } = await import("../src/workflow/runs");
    await pauseProject(sql, ws, p);
    expect(await startDueMonitors(sql)).toBe(0);
    await setMonitor(sql, ws, p, null);
    expect(await startDueMonitors(sql)).toBe(0);
    const o = await createProject(sql, ws, user, { title: "O", master_prompt: "x", execution_config: { provider: "simulated" } as never });
    await expect(setMonitor(sql, ws, o, "weekly")).rejects.toThrow(/research projects/);
  });

  it("'check weekly and tell me when something new shows up' turns it on", async () => {
    const { wantsMonitor } = await import("../src/domain/interpret");
    expect(wantsMonitor("find battery recycling news and check weekly for new ones")).toBe("weekly");
    expect(wantsMonitor("look every day for new internship postings")).toBe("daily");
    expect(wantsMonitor("find 20 battery papers")).toBeNull();
  });
});

describe("P1 a finished report, not only rows", () => {
  it("Markdown report: comparison of confirmed results, quotes kept apart from Atlas's summary, unconfirmed and dismissed set aside", async () => {
    const { projectReport } = await import("../src/domain/tracker");
    const p = await newProject("opportunities", { target_count: 3 });
    const ai = new Scripted();
    ai.answers.push(answer([
      finding(951, { title: "Grant A | spring", organization: "Org A", deadline: "2027-03-01" }),
      finding(952, { title: "Grant B", organization: "Org B" }),
      finding(953, { title: "Grant C", url: "https://www.example.org/r/bad" }),
    ], { exhausted: true }));
    await startProject(sql, ws, p);
    while (await step(p, ai)) { /* */ }
    await sql`update research_items set user_status = 'dismissed' where project_id = ${p} and title = 'Grant B'`;
    const md = await projectReport(sql, ws, p, new Date("2026-12-06T12:00:00Z"));
    expect(md).toMatch(/^# /);
    expect(md).toContain("1 confirmed result, 1 not confirmed, 1 you dismissed (left out).");
    expect(md).toContain("| Grant A \\| spring | Org A | 2027-03-01 | [link](https://www.example.org/r/951) |");
    expect(md).toContain("**The source says:** “quoted text for result 951 here”");
    expect(md).toContain("**Atlas's summary:** s");
    expect(md).not.toContain("Grant B");
    expect(md).toMatch(/## Not confirmed[\s\S]*Grant C/);
  });
});

describe("review fixes: re-checks and reports", () => {
  it("a scheduled check whose job gave up doesn't block the next one", async () => {
    const { setMonitor, startDueMonitors } = await import("../src/workflow/monitor");
    const p = await newProject("research", { target_count: 1 });
    const ai = new Scripted();
    ai.answers.push(answer([finding(971)]));
    await startProject(sql, ws, p);
    while (await step(p, ai)) { /* */ }
    await setMonitor(sql, ws, p, "weekly");
    await sql`update projects set monitor_next_at = now() - interval '1 minute' where id = ${p}`;
    expect(await startDueMonitors(sql)).toBe(1);
    // the job fails for good and nothing closes the run
    await sql`update workflow_jobs set status = 'failed' where project_id = ${p} and status = 'queued'`;
    await sql`update ai_runs set created_at = now() - interval '7 hours' where project_id = ${p} and status = 'queued'`;
    await sql`update projects set monitor_next_at = now() - interval '1 minute' where id = ${p}`;
    expect(await startDueMonitors(sql)).toBe(1);
    expect((await sql`select count(*)::int as n from ai_runs where project_id = ${p} and status = 'failed'`)[0].n).toBe(1);
  });

  it("report text from web pages can't inject links or break the table", async () => {
    const { projectReport } = await import("../src/domain/tracker");
    const p = await newProject("research", { target_count: 1 });
    const ai = new Scripted();
    ai.answers.push(answer([finding(981, { title: "Evil](https://evil.example) ![x](https://evil/p) | col", url: "https://www.example.org/a)![](https://evil/p?c=1)(" })], { exhausted: true }));
    await startProject(sql, ws, p);
    while (await step(p, ai)) { /* */ }
    const md = await projectReport(sql, ws, p);
    expect(md).not.toMatch(/(^|[^\\])!\[/m);
    expect(md).not.toMatch(/(^|[^\\])\]\(https:\/\/evil/m); // only escaped brackets before an evil link
    expect(md).toContain("%29");
  });
});
