import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import { createProject, updateProject } from "../src/domain/projects";
import { connectSimulatedAccount } from "../src/email/accounts";
import { startProject, pauseProject } from "../src/workflow/runs";
import { handleJob } from "../src/workflow/handlers";
import { RetryLater, type Job } from "../src/workflow/queue";
import { MAX_CANDIDATE_ATTEMPTS, repairable, type Verifier } from "../src/workflow/goal-loop";
import { followProject } from "../src/workflow/follow";
import { setProjectDocuments, uploadDocument } from "../src/domain/documents";
import { remember } from "../src/domain/memory";
import { AIProviderError, type AIProvider, type ExecuteRequest, type ExecuteResult } from "../src/ai/types";
import { BudgetExceededError } from "../src/ai/gate";
import { createDraft, type Validation } from "../src/domain/drafts";
import { clearPageCache, fetchPublicPage, pageCacheSize, safeLookup, textMentionsPerson, pageText } from "../src/research/verify";

let sql: Sql;
let ws: string;
let user: string;
let accountId: string;
const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };

function cand(name: string, org = "Georgia Institute of Technology", email: string | null = `${name.split(" ").pop()!.toLowerCase()}@gatech.edu`) {
  return {
    full_name: name, organization: org, department: "School of Computing", role: "Professor",
    profile_url: `https://www.cc.gatech.edu/people/${name.replace(/\W+/g, "-").toLowerCase()}`, email, email_source_url: email ? `https://www.cc.gatech.edu/people/${name.replace(/\W+/g, "-").toLowerCase()}` : null,
    research_interests: ["robot learning"], publications: [{ title: "A Real Paper Title", url: "https://arxiv.org/abs/0000.00001", year: 2025, venue: "ICML", summary: "summary" }],
    claims: [], relevance_score: 90, alignment_rationale: "fits", eligibility_notes: null, remote_notes: null, opportunity_type: "speculative",
  };
}

/** A scripted AI provider: research answers come from a queue; email generation can be made to fail. */
class Scripted implements AIProvider {
  readonly id = "simulated" as const;
  research: unknown[] = [];
  emailFailures = 0;
  /** Bodies the writer returns, in order, before falling back to the default one. */
  bodies: string[] = [];
  searches = 1; // web searches each research turn reports; 0 = the model had no web search
  calls: { schema: string; input: string }[] = [];
  /** What the closer look at one person finds (B04), keyed by name; default: one paper. */
  people: Record<string, unknown> = {};
  getCapabilities() { return { persistentSessions: false, resumeSessions: false, streamingEvents: false, structuredOutput: true, webSearch: true, interrupt: true, usageReporting: "none" as const, costReporting: "none" as const, subscriptionBased: false, unsupported: [] }; }
  async validateConnection() { return { ok: true, detail: "scripted" }; }
  async execute(req: ExecuteRequest): Promise<ExecuteResult> {
    this.calls.push({ schema: req.schemaName, input: req.input });
    let output: unknown;
    if (req.schemaName === "research_candidates") output = this.research.shift() ?? { search_summary: "nothing", exhausted: true, sources_to_explore: [], candidates: [] };
    else if (req.schemaName === "personalized_email") {
      if (this.emailFailures-- > 0) throw new AIProviderError("model returned garbage", "other");
      output = { subject: "Undergraduate research question", body: this.bodies.shift() ?? "Dear Professor, I have a question about your research area. ".repeat(6), personalization_points: [], profile_facts_used: [], rationale: "r" };
    } else if (req.schemaName === "research_person") {
      const name = req.input.match(/PERSON: (.+)/)?.[1] ?? "";
      output = this.people[name] ?? { research_interests: ["robot learning"], publications: [{ title: `Paper by ${name}`, url: "https://arxiv.org/abs/0000.00002", year: 2025, venue: "ICRA", summary: "s" }], claims: [], alignment_rationale: "their own work fits" };
    } else output = { reply: "ok", suggested_permanent_change: null };
    return { output, rawText: "", sessionId: null, model: "scripted", usage: { input_tokens: 100, output_tokens: 50, cached_tokens: 0, reasoning_tokens: 0 }, usageSource: "provider_reported", toolCalls: req.schemaName === "research_candidates" ? this.searches : 0, durationMs: 1 };
  }
  count(schema: string) { return this.calls.filter((c) => c.schema === schema).length; }
}

const allVerified: Verifier = {
  person: async () => ({ status: "verified", detail: "ok" }),
  email: async () => ({ status: "verified", detail: "ok" }),
  publication: async () => ({ status: "verified", detail: "ok" }),
};

async function newProject(extra: Record<string, unknown> = {}) {
  return createProject(sql, ws, user, {
    title: `P${Math.random()}`, master_prompt: "find robotics professors",
    email_config: { account_id: accountId } as never,
    execution_config: { provider: "simulated", max_candidates_per_step: 2, max_steps_per_run: 20, ...extra } as never,
  });
}
/** Claim the oldest queued step job of one project and run it (what the worker does). */
async function claimStep(projectId: string) {
  const [j] = await sql<Job[]>`update workflow_jobs set status = 'running', locked_by = 'test', attempts = attempts + 1, lease_expires_at = now() + interval '1 minute'
    where id = (select id from workflow_jobs where project_id = ${projectId} and type = 'project.step' and status = 'queued' order by created_at limit 1) returning *`;
  return j ?? null;
}
async function runStep(projectId: string, provider: AIProvider, verifier: Verifier = allVerified, job?: Job | null) {
  const j = job ?? (await claimStep(projectId));
  if (!j) return false;
  await handleJob(sql, j, { provider, verifier });
  await sql`update workflow_jobs set status = 'succeeded' where id = ${j.id} and status = 'running'`;
  return true;
}
const run = async (projectId: string) => (await sql`select * from ai_runs where project_id = ${projectId} order by created_at desc limit 1`)[0];
const research = (candidates: unknown[], o: { exhausted?: boolean; sources?: unknown[] } = {}) => ({ search_summary: "s", exhausted: o.exhausted ?? false, sources_to_explore: o.sources ?? [], candidates });

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "loop@example.com", password: "correct horse battery", name: "Loop" }));
  accountId = await connectSimulatedAccount(sql, ws, "loop@simulated.test");
});
afterAll(async () => sql?.end());

describe("F07 one run, one step at a time, fenced by generation", () => {
  it("concurrent Start clicks create one run and one step job", async () => {
    const p = await newProject();
    await Promise.all([startProject(sql, ws, p), startProject(sql, ws, p), startProject(sql, ws, p)]);
    expect((await sql`select 1 from ai_runs where project_id = ${p}`).length).toBe(1);
    expect((await sql`select 1 from workflow_jobs where project_id = ${p} and type = 'project.step' and status = 'queued'`).length).toBe(1);
  });

  it("a step queued before pause → resume does nothing; the new one continues", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Ada Lovelace")]));
    await startProject(sql, ws, p);
    const stale = await claimStep(p);
    await pauseProject(sql, ws, p);
    await sql`update workflow_jobs set status = 'running' where id = ${stale!.id}`; // a worker had already claimed it
    await startProject(sql, ws, p);
    await runStep(p, ai, allVerified, stale);
    expect(ai.calls).toHaveLength(0);
    expect((await run(p)).step_count).toBe(0);
    await runStep(p, ai);
    expect((await run(p)).step_count).toBe(1);
    expect(ai.count("research_candidates")).toBe(1);
  });

  it("two step jobs of the same run never execute at the same time", async () => {
    const p = await newProject();
    await startProject(sql, ws, p);
    const r = await run(p);
    await sql`update ai_runs set checkpoint = checkpoint || ${sql.json({ step_owner: "another-job", step_owner_until: Date.now() + 60_000 })} where id = ${r.id}`;
    const j = await claimStep(p);
    await expect(handleJob(sql, j!, { provider: new Scripted(), verifier: allVerified })).rejects.toBeInstanceOf(RetryLater);
  });

  it("a run paused by its time limit resumes with a fresh window", async () => {
    const p = await newProject({ max_runtime_minutes: 1 });
    const ai = new Scripted();
    await startProject(sql, ws, p);
    const r = await run(p);
    await sql`update ai_runs set checkpoint = checkpoint || ${sql.json({ started_at: new Date(Date.now() - 5 * 60_000).toISOString() })}, status = 'running' where id = ${r.id}`;
    await runStep(p, ai);
    expect((await run(p)).status).toBe("paused");
    ai.research.push(research([cand("Grace Hopper")]));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    expect((await run(p)).step_count).toBe(1);
  });
});

describe("F09 persistent discovery frontier", () => {
  it("an empty batch with sources left is not 'done'; exhaustion needs an empty frontier", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Alan Turing")], { sources: [{ kind: "institution", name: "MIT", url: null }, { kind: "lab", name: "Robot Learning Lab", url: null }] }));
    ai.research.push(research([])); // focus MIT: nothing new
    ai.research.push(research([])); // focus lab: nothing new
    ai.research.push(research([], { exhausted: true }));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    expect((await sql`select label from discovery_frontier where project_id = ${p} order by label`).map((r) => r.label)).toEqual(["MIT", "Robot Learning Lab"]);
    await runStep(p, ai);
    expect((await run(p)).status).toBe("running"); // no new people, but a source remains
    expect(ai.calls.at(-1)!.input).toMatch(/FOCUS THIS STEP ON: (MIT|Robot Learning Lab)/);
    await runStep(p, ai);
    await runStep(p, ai);
    expect((await run(p)).status).toBe("completed");
    expect((await sql`select status from discovery_frontier where project_id = ${p}`).every((r) => r.status === "exhausted")).toBe(true);
  });

  it("a run whose AI can't search the web stops after two blind steps and says why", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.searches = 0;
    for (let i = 0; i < 5; i++) ai.research.push(research([], { sources: [{ kind: "institution", name: `Uni ${i}`, url: null }] }));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    expect((await run(p)).status).toBe("running");
    await runStep(p, ai);
    const r = await run(p);
    expect(r.status).toBe("paused");
    expect(r.stop_reason).toMatch(/couldn't search the web/);
    expect(ai.count("research_candidates")).toBe(2);
  });

  it("the same person is recognised across name and affiliation spellings", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Dr. Jane Doe", "Georgia Tech", null), cand("Jane Doe", "Georgia Institute of Technology", null)]));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    expect((await sql`select 1 from project_candidates where project_id = ${p}`).length).toBe(1);
    // and the next research prompt tells the agent who is already known
    ai.research.push(research([]));
    await runStep(p, ai);
    expect(ai.calls.at(-1)!.input).toContain("ALREADY_SEEN_COUNT: 1");
    expect(ai.calls.at(-1)!.input).toContain("Dr. Jane Doe");
  });
});

describe("someone you know, without being asked", () => {
  it("a person the owner can reach through someone they know gets an intro ask queued, alongside the direct email", async () => {
    const { upsertContact } = await import("../src/domain/contacts");
    const { contactId: kim } = await upsertContact(sql, ws, { fullName: "Kim Known", email: "kim@gatech.edu" });
    const [t] = await sql`insert into email_threads (workspace_id, account_id, provider_thread_id, subject) values (${ws}, ${accountId}, 'kim-1', 'Lunch') returning id`;
    await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, subject, body_text, sent_at) values
      (${ws}, ${accountId}, ${t.id}, 'kim-a', 'outbound', 'loop@simulated.test', ${["kim@gatech.edu"]}, 'Lunch', 'Lunch?', now() - interval '2 days'),
      (${ws}, ${accountId}, ${t.id}, 'kim-b', 'inbound', 'kim@gatech.edu', ${["loop@simulated.test"]}, 'Re: Lunch', 'Sure.', now() - interval '1 day')`;
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Ada Byron")]));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    const [j] = await sql`select payload from workflow_jobs where project_id = ${p} and type = 'intro.draft'`;
    expect(j.payload.connectorId).toBe(kim);
    expect((await sql`select 1 from email_drafts where project_id = ${p} and kind = 'initial'`).length).toBe(1); // the direct email is still written
  });
});

describe("P0-2 the goal is the emails asked for, not people found", () => {
  it("people with no published address do not count; the run keeps looking and says what fell short", async () => {
    const p = await newProject({ max_qualified_total: 2, max_steps_per_run: 3 });
    const ai = new Scripted();
    ai.research.push(research([cand("No Mail One", "Georgia Institute of Technology", null), cand("No Mail Two", "Georgia Institute of Technology", null)], { sources: [{ kind: "institution", name: "Stanford", url: null }] }));
    ai.research.push(research([cand("Has Mail", "Stanford University", "hasmail@stanford.edu")], { sources: [{ kind: "institution", name: "MIT", url: null }] }));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    expect((await run(p)).status).toBe("running"); // 2 qualified people, 0 emails: not "goal reached"
    await runStep(p, ai);
    expect((await sql`select 1 from email_drafts where project_id = ${p}`).length).toBe(1);
    await runStep(p, ai); // nothing new; step 3 of 3
    await runStep(p, ai);
    const r = await run(p);
    expect(r.stop_reason).toMatch(/^Stopped at the step limit with 1 of 2 emails written\. Of the others found: 2 have no published email/);
    expect((await sql`select status from projects where id = ${p}`)[0].status).toBe("paused"); // never shown as done
  });

  it("stops at the goal when that many emails are written", async () => {
    const p = await newProject({ max_qualified_total: 1 });
    const ai = new Scripted();
    ai.research.push(research([cand("Goal Person", "Georgia Institute of Technology", "goal@gatech.edu")]));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    await runStep(p, ai);
    const r = await run(p);
    expect([r.status, r.stop_reason]).toEqual(["completed", "Goal reached: 1 email written."]);
  });
});

describe("B17 an email that fails its checks is not counted as done", () => {
  const placeholder = "Dear Professor, I am [Your Name] and I have a question about your research area. ".repeat(5);

  it("a fixable failure gets exactly one rewrite with the problem named; the fixed email counts", async () => {
    const p = await newProject({ max_qualified_total: 1 });
    const ai = new Scripted();
    ai.bodies.push(placeholder);
    ai.research.push(research([cand("Repair Ok", "Georgia Institute of Technology", "repairok@gatech.edu")]));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    await runStep(p, ai);
    expect(ai.count("personalized_email")).toBe(2);
    expect(ai.calls.filter((c) => c.schema === "personalized_email")[1].input).toMatch(/FAILED THESE CHECKS[\s\S]*Placeholders/);
    const [d] = await sql`select v.validation from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version where d.project_id = ${p}`;
    expect(d.validation.passed).toBe(true);
    const [c] = await sql`select stage, payload->>'needs_correction' as nc, last_error from project_candidates where project_id = ${p}`;
    expect([c.stage, c.nc, c.last_error]).toEqual(["drafted", "false", null]);
    expect((await run(p)).stop_reason).toBe("Goal reached: 1 email written.");
  });

  it("still failing after the one rewrite: kept for the owner, marked, not counted, and named in the shortfall", async () => {
    const p = await newProject({ max_qualified_total: 1, max_steps_per_run: 2 });
    const ai = new Scripted();
    ai.bodies.push(placeholder, placeholder);
    ai.research.push(research([cand("Repair Fail", "Georgia Institute of Technology", "repairfail@gatech.edu")]));
    await startProject(sql, ws, p);
    for (let i = 0; i < 4; i++) await runStep(p, ai);
    expect(ai.count("personalized_email")).toBe(2); // bounded: one rewrite, never a loop
    const [d] = await sql`select d.status, v.validation from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version where d.project_id = ${p}`;
    expect([d.status, d.validation.passed]).toEqual(["pending_approval", false]); // kept for the owner to fix; nothing sent
    const [c] = await sql`select stage, payload->>'needs_correction' as nc, last_error from project_candidates where project_id = ${p}`;
    expect([c.stage, c.nc]).toEqual(["drafted", "true"]);
    expect(c.last_error).toMatch(/^Needs correction: .*placeholder/i);
    const [pc] = await sql`select next_action from project_contacts where project_id = ${p}`;
    expect(pc.next_action).toMatch(/^Fix the draft: /);
    const r = await run(p);
    expect(r.stop_reason).not.toMatch(/Goal reached/); // never "done" on an email that can't go
    expect(r.stop_reason).toMatch(/0 of 1 emails written\. Of the others found: 1 has an email that needs fixing before it can go/);
    expect((await sql`select status from projects where id = ${p}`)[0].status).toBe("paused");
    const f = (await followProject(sql, ws, p))!;
    expect([f.waiting, f.needsFixing, f.sent]).toEqual([1, 1, 0]);
  });

  it("an approved email counts even if its checks had warned or failed: the owner decided", async () => {
    const p = await newProject({ max_qualified_total: 1, max_steps_per_run: 2 });
    const ai = new Scripted();
    ai.bodies.push(placeholder, placeholder);
    ai.research.push(research([cand("Owner Ok", "Georgia Institute of Technology", "ownerok@gatech.edu")], { sources: [{ kind: "institution", name: "MIT", url: null }] }));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    await sql`update email_drafts set status = 'approved' where project_id = ${p}`;
    await runStep(p, ai);
    expect((await run(p)).stop_reason).toBe("Goal reached: 1 email written.");
  });

  it("only the writer's own mistakes are sent back for a rewrite", () => {
    const v: Validation = { passed: false, validated_at: "", checks: [
      { name: "Recipient", status: "fail", detail: "not verified" }, { name: "Duplicate check", status: "fail", detail: "already emailed" },
      { name: "Attachments", status: "fail", detail: "missing" }, { name: "Placeholders", status: "fail", detail: "has [X]" },
      { name: "Facts in the email", status: "fail", detail: "invented award" }, { name: "Tone", status: "warn", detail: "flattery" },
    ] } as never;
    expect(repairable(v)).toEqual(["Placeholders: has [X]", "Facts in the email: invented award"]);
  });

  it("the run line counts this run's finds, separate from the project's totals", async () => {
    const p = await newProject({ max_qualified_total: 5, max_steps_per_run: 1 });
    const ai = new Scripted();
    ai.research.push(research([cand("Count One", "Georgia Institute of Technology", "countone@gatech.edu")]));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    await runStep(p, ai);
    const before = (await followProject(sql, ws, p))!;
    expect([before.foundThisRun, before.results]).toEqual([1, 1]);
    // An earlier run's finds stay in the totals but are not this run's.
    await sql`update project_contacts set created_at = now() - interval '1 day' where project_id = ${p}`;
    await sql`update ai_runs set created_at = now() - interval '1 hour' where project_id = ${p}`;
    const later = (await followProject(sql, ws, p))!;
    expect([later.foundThisRun, later.results]).toEqual([0, 1]);
  });
});

describe("F02 one activity line", () => {
  it("says what this run did with the people it found, and keeps raw searches out of the readable steps", async () => {
    const { phaseOf } = await import("../src/workflow/follow");
    const p = await newProject({ max_qualified_total: 5, max_steps_per_run: 1 });
    const ai = new Scripted();
    ai.research.push(research([cand("Has Address", "Georgia Institute of Technology"), cand("No Address", "Georgia Institute of Technology", null)]));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    await runStep(p, ai);
    const [r] = await sql`select id from ai_runs where project_id = ${p} order by created_at desc limit 1`;
    await sql`insert into agent_events (workspace_id, project_id, run_id, type, severity, message) values (${ws}, ${p}, ${r.id}, 'tool.web_search', 'info', 'Web search: RAW-QUERY-MARKER')`;
    const f = (await followProject(sql, ws, p))!;
    expect(f.pipeline).toMatchObject({ found: 2, checked: 2, noAddress: 1, written: 1, alreadyEmailed: 0 });
    expect(f.searches).toBeGreaterThanOrEqual(1); // counted
    expect(f.steps.filter((x) => !x.raw).map((x) => x.text).join("\n")).not.toContain("RAW-QUERY-MARKER"); // the project page shows it only in the full log
    expect(f.steps.find((x) => x.text.includes("RAW-QUERY-MARKER"))?.raw).toBe(true); // the chat still shows searches, as asked
    expect(f.runAt).toBeTruthy();
    expect(f.running ? f.phase : null).toBe(f.phase);
    expect(phaseOf("tool.web_search")).toBe("Searching the web");
    expect(phaseOf("approval.requested")).toBe("Writing emails");
    expect(phaseOf("research.deep_started")).toBe("Reading their work");
    expect(phaseOf("contact.discovered")).toBe("Checking what it found");
  });
});

describe("B06/B07 nothing personal goes to the web-search turn", () => {
  it("research sees the request and confirmed facts, never documents, past emails or the never-mention list; the writer still does", async () => {
    const p = await newProject({ max_qualified_total: 1 });
    const doc = await uploadDocument(sql, { workspaceId: ws, filename: "cv.txt", data: Buffer.from("RESUME-MARKER-4471 Built a fictional rover at summer camp.") });
    await setProjectDocuments(sql, ws, p, [{ documentId: doc.documentId, usage: "context" }]);
    await remember(sql, ws, { kind: "exclusion", text: "NEVER-MARKER my old grades", projectId: p });
    await remember(sql, ws, { kind: "example", label: "An earlier email", text: "EXAMPLE-MARKER Hi Professor Doe, a fictional earlier email." });
    await remember(sql, ws, { kind: "fact", label: "Interest", text: "FACT-MARKER robot learning", section: "interests" });
    const ai = new Scripted();
    ai.research.push(research([cand("Search Safe", "Georgia Institute of Technology", "searchsafe@gatech.edu")]));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    const searchTurn = ai.calls.find((c) => c.schema === "research_candidates")!.input;
    expect(searchTurn).toMatch(/FACT-MARKER/);
    expect(searchTurn).not.toMatch(/RESUME-MARKER|NEVER-MARKER|EXAMPLE-MARKER/);
    expect(searchTurn).toMatch(/Never put the user's name, personal details or anything from their profile into a search query/);
    const writeTurn = ai.calls.find((c) => c.schema === "personalized_email")!.input;
    expect(writeTurn).toMatch(/RESUME-MARKER/); // the writer (no web search) still uses the résumé and the rules
    expect(writeTurn).toMatch(/NEVER-MARKER/);
  });
});

describe("B04 people already emailed cost nothing", () => {
  it("are recorded at discovery but get no page checks, no research and no draft; the run says why", async () => {
    const p = await newProject({ max_qualified_total: 1, max_steps_per_run: 3 });
    await sql`insert into sent_messages (workspace_id, to_email_normalized, subject, source, sent_at) values (${ws}, 'emailed@gatech.edu', 'Earlier', 'historical', now() - interval '40 days')`;
    const checked: string[] = [];
    const counting: Verifier = {
      person: async (x) => { checked.push(x.fullName); return { status: "verified", detail: "ok" }; },
      email: async () => ({ status: "verified", detail: "ok" }),
      publication: async () => ({ status: "verified", detail: "ok" }),
    };
    const ai = new Scripted();
    ai.research.push(research([cand("Emailed Before", "Georgia Institute of Technology", "emailed@gatech.edu"), cand("Fresh Person", "Georgia Institute of Technology", "fresh@gatech.edu")]));
    await startProject(sql, ws, p);
    await runStep(p, ai, counting);
    await runStep(p, ai, counting);
    const [c] = await sql`select stage, last_error from project_candidates where project_id = ${p} and full_name = 'Emailed Before'`;
    expect(c.stage).toBe("skipped");
    expect(c.last_error).toMatch(/^Already contacted \(last email \d{4}-\d{2}-\d{2}\)$/);
    expect(checked).toEqual(["Fresh Person"]); // no page fetches for the person already emailed
    expect((await sql`select v.to_email from email_drafts d join draft_versions v on v.draft_id = d.id where d.project_id = ${p}`).map((r) => r.to_email)).toEqual(["fresh@gatech.edu"]);
    const events = await sql`select message from agent_events where project_id = ${p} and type = 'contact.duplicate_detected'`;
    expect(events.some((e) => /Emailed Before was emailed before/.test(e.message))).toBe(true);
  });
});

describe("B04 a light first pass, a closer look only where it pays", () => {
  it("looks up papers only for relevant people the owner isn't in touch with, once, and writes from what it found", async () => {
    const p = await newProject({ max_qualified_total: 3, max_candidates_per_step: 3, max_steps_per_run: 3 });
    await sql`insert into contact_suppressions (workspace_id, email_normalized, reason) values (${ws}, 'blocked@gatech.edu', 'asked not to be emailed')`;
    const light = (name: string, email: string, relevance = 90) => ({ ...cand(name, "Georgia Institute of Technology", email), publications: [], relevance_score: relevance });
    const ai = new Scripted();
    ai.research.push(research([light("Fresh Look", "fresh2@gatech.edu"), light("Off Topic", "off@gatech.edu", 20), light("Do Not Contact", "blocked@gatech.edu")]));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    // The discovery prompt asks for the light pass.
    expect(ai.calls.find((c) => c.schema === "research_candidates")!.input).toMatch(/Leave "publications" empty/);
    // One closer look, for the one person worth it.
    expect(ai.calls.filter((c) => c.schema === "research_person").map((c) => c.input.match(/PERSON: (.+)/)![1])).toEqual(["Fresh Look"]);
    const rows = await sql`select full_name, stage, payload->>'deep' as deep, payload->'candidate'->'publications' as pubs from project_candidates where project_id = ${p} order by full_name`;
    const by = Object.fromEntries(rows.map((r) => [r.full_name, r]));
    expect(by["Fresh Look"]).toMatchObject({ deep: "done", stage: "drafted" });
    expect(by["Fresh Look"].pubs[0].title).toBe("Paper by Fresh Look");
    expect(by["Off Topic"]).toMatchObject({ deep: "skipped", stage: "rejected" });
    expect(by["Do Not Contact"]).toMatchObject({ deep: "skipped", stage: "skipped" });
    // The writer got the paper the closer look found.
    expect(ai.calls.find((c) => c.schema === "personalized_email")!.input).toMatch(/PAPER_TITLE: Paper by Fresh Look/);
    const why = await sql`select message from agent_events where project_id = ${p} and type = 'research.deep_skipped' order by message`;
    expect(why.map((e) => e.message)).toEqual([
      expect.stringMatching(/^Do Not Contact: already in touch \(Recipient is on the do-not-contact list/),
      "Off Topic: below the relevance threshold; their papers were not looked up",
    ]);
  });

  it("a person already researched in discovery, or on a retry, gets no second look", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Already Detailed", "Georgia Institute of Technology", "detailed@gatech.edu")]));
    ai.emailFailures = 1; // fails after the research, so the next step retries
    await startProject(sql, ws, p);
    await runStep(p, ai);
    await runStep(p, ai);
    expect(ai.count("research_person")).toBe(0);
    const [c] = await sql`select stage from project_candidates where project_id = ${p}`;
    expect(c.stage).toBe("drafted");
  });

  it("a closer look that fails leaves the person to retry, without rediscovering them", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([{ ...cand("Flaky Look", "Georgia Institute of Technology", "flaky@gatech.edu"), publications: [] }]));
    ai.people["Flaky Look"] = { nonsense: true };
    await startProject(sql, ws, p);
    await runStep(p, ai);
    let [c] = await sql`select stage, attempts, payload->>'deep' as deep from project_candidates where project_id = ${p}`;
    expect(c).toMatchObject({ stage: "failed", attempts: 1, deep: null });
    delete ai.people["Flaky Look"];
    await runStep(p, ai);
    [c] = await sql`select stage, payload->>'deep' as deep from project_candidates where project_id = ${p}`;
    expect(c).toMatchObject({ stage: "drafted", deep: "done" });
    expect(ai.count("research_candidates")).toBe(1);
  });
});

describe("B05 their lab's paper is not their paper", () => {
  it("the writer is told it's the lab's work, and isn't handed it as theirs", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([{ ...cand("Lab Head", "Georgia Institute of Technology", "head@gatech.edu"), publications: [] }]));
    ai.people["Lab Head"] = { research_interests: ["robot learning"], publications: [{ title: "Students Wrote This", url: "https://arxiv.org/abs/0000.00003", year: 2025, venue: null, summary: "s" }], claims: [], alignment_rationale: "fits" };
    const labOnly: Verifier = { ...allVerified, publication: async () => ({ status: "partially_verified", labOnly: true, detail: "their lab's work" }) };
    await startProject(sql, ws, p);
    await runStep(p, ai, labOnly);
    const input = ai.calls.find((c) => c.schema === "personalized_email")!.input;
    expect(input).toMatch(/FROM THEIR LAB OR GROUP[^\n]*never "your paper"\):\n- Students Wrote This/);
    expect(input).not.toMatch(/PAPER_TITLE: Students Wrote This/);
    expect(input).toMatch(/No specific paper, post or product of theirs could be verified/);
  });
});

describe("F10 failed candidates resume without rediscovery", () => {
  it("a generation failure keeps the candidate and retries only the drafting stage", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Barbara Liskov", "Massachusetts Institute of Technology", "liskov@csail.mit.edu")]));
    ai.emailFailures = 1;
    await startProject(sql, ws, p);
    await runStep(p, ai);
    let [c] = await sql`select * from project_candidates where project_id = ${p}`;
    expect(c).toMatchObject({ stage: "failed", attempts: 1 });
    expect(c.payload.verification.person.status).toBe("verified");

    let verifyCalls = 0;
    const counting: Verifier = { ...allVerified, person: async () => { verifyCalls++; return { status: "verified", detail: "ok" }; } };
    await runStep(p, ai, counting);
    expect(ai.count("research_candidates")).toBe(1); // no rediscovery
    expect(verifyCalls).toBe(0); // verification is not repeated either
    [c] = await sql`select * from project_candidates where project_id = ${p}`;
    expect(c.stage).toBe("drafted");
    expect((await sql`select 1 from email_drafts where project_id = ${p}`).length).toBe(1);
  });

  it("gives up after the retry limit instead of looping", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Edsger Dijkstra", "University of Texas", "ewd@cs.utexas.edu")]));
    ai.emailFailures = 99;
    await startProject(sql, ws, p);
    for (let i = 0; i < MAX_CANDIDATE_ATTEMPTS + 1; i++) await runStep(p, ai);
    const [c] = await sql`select stage, attempts from project_candidates where project_id = ${p}`;
    expect(c).toMatchObject({ stage: "failed", attempts: MAX_CANDIDATE_ATTEMPTS });
    expect(ai.count("personalized_email")).toBe(MAX_CANDIDATE_ATTEMPTS);
  });
});

describe("mailbox readiness (second audit)", () => {
  it("a mailbox that can't be checked pauses the run; the person is not skipped and resumes after reconnect", async () => {
    const other = await connectSimulatedAccount(sql, ws, `other${Math.random()}@simulated.test`);
    await sql`update email_accounts set status = 'reauth_required' where id = ${other}`;
    try {
      const p = await newProject();
      const ai = new Scripted();
      ai.research.push(research([cand("Frances Allen", "IBM Research", "allen@ibm.example")], { sources: [{ kind: "lab", name: "IBM", url: null }] }));
      await startProject(sql, ws, p);
      await runStep(p, ai);
      const [c] = await sql`select stage from project_candidates where project_id = ${p}`;
      expect(c.stage).toBe("ready");
      const r = await run(p);
      expect(r.status).toBe("paused");
      expect(r.stop_reason).toMatch(/Reconnect/);
      expect(ai.count("personalized_email")).toBe(0);
      await sql`update email_accounts set status = 'connected' where id = ${other}`;
      await startProject(sql, ws, p);
      await runStep(p, ai);
      expect((await sql`select stage from project_candidates where project_id = ${p}`)[0].stage).toBe("drafted");
    } finally {
      await sql`update email_accounts set status = 'disconnected' where id = ${other}`;
    }
  });

  it("the project's own mailbox needing reconnect pauses before any research", async () => {
    const own = await connectSimulatedAccount(sql, ws, `own${Math.random()}@simulated.test`);
    const p = await newProject();
    await updateProject(sql, ws, p, { email_config: { account_id: own } } as never);
    await sql`update email_accounts set status = 'reauth_required' where id = ${own}`;
    const ai = new Scripted();
    await startProject(sql, ws, p);
    await runStep(p, ai);
    expect(ai.calls).toHaveLength(0);
    expect((await run(p)).status).toBe("paused");
    expect((await run(p)).stop_reason).toMatch(/never switches mailboxes/);
    await sql`update email_accounts set status = 'disconnected' where id = ${own}`;
  });
});

describe("Codex usage runs out", () => {
  it("pauses with progress kept, no other provider, no invented reset time", async () => {
    const { classify } = await import("../src/ai/codex");
    const err = classify("You've hit your usage limit. Upgrade to Pro or try again later.");
    expect(err.kind).toBe("usage_limit");
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Zelda Quillfeather", "Northfield Institute of Technology", "quillfeather@northfield.example")], { sources: [{ kind: "lab", name: "CSAIL", url: null }] }));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    const drafts = (await sql`select 1 from email_drafts where project_id = ${p}`).length;
    ai.execute = async () => { throw err; };
    await runStep(p, ai);
    const r = await run(p);
    expect(r.status).toBe("paused");
    expect(r.stop_reason).toContain("resume when you have usage again");
    expect(r.stop_reason).not.toMatch(/\d+\s*(%|minutes|hours)|resets at/i);
    expect((await sql`select 1 from workflow_jobs where project_id = ${p} and type = 'project.step' and status = 'queued'`).length).toBe(0);
    expect((await sql`select 1 from email_drafts where project_id = ${p}`).length).toBe(drafts);
    expect((await sql`select execution_config->>'provider' as v from projects where id = ${p}`)[0].v).toBe("simulated");
  });
});

describe("F11 verification decides, not the model", () => {
  it("partial identity is not qualified and gets no draft", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Claude Shannon", "Bell Labs", "shannon@bell-labs.com")]));
    const partial: Verifier = { ...allVerified, person: async () => ({ status: "partially_verified", detail: "Only the last name appears on the page." }) };
    await startProject(sql, ws, p);
    await runStep(p, ai, partial);
    const [c] = await sql`select stage, payload from project_candidates where project_id = ${p}`;
    expect(c.stage).toBe("needs_review");
    expect(c.payload.qualified).toBe(false);
    expect(ai.count("personalized_email")).toBe(0);
  });

  it("a profile page that didn't load is retried, not parked in review", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Grace Hopper", "Yale University", "hopper@yale.edu")]));
    let down = true;
    const flaky: Verifier = { ...allVerified, person: async () => (down ? { status: "unverified", detail: "Could not open the profile page (timeout).", unreachable: true } : { status: "verified", detail: "ok" }) };
    await startProject(sql, ws, p);
    await runStep(p, ai, flaky);
    const [c1] = await sql`select stage, attempts, contact_id from project_candidates where project_id = ${p}`;
    expect(c1).toMatchObject({ stage: "failed", attempts: 1, contact_id: null });
    down = false;
    await runStep(p, ai, flaky);
    const [c2] = await sql`select stage from project_candidates where project_id = ${p}`;
    expect(c2.stage).toBe("drafted");
    expect(ai.count("research_candidates")).toBe(1); // resumed, not rediscovered
  });

  it("a paper summary or an interest that is not on the page is never given to the writer as fact", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Edsger Dijkstra", "University of Texas at Austin", "ewd@utexas.edu")]));
    const picky: Verifier = {
      ...allVerified,
      person: async () => ({ status: "verified", detail: "ok", interestsOnPage: [] }), // none of the claimed interests were on the page
      publication: async () => ({ status: "verified", detail: "Title and author found", summarySupported: false }),
    };
    await startProject(sql, ws, p);
    await runStep(p, ai, picky);
    const prompt = ai.calls.find((c) => c.schema === "personalized_email")!.input;
    const recipient = prompt.slice(prompt.indexOf("## RECIPIENT"));
    expect(recipient).toContain("could not be confirmed on their page");
    expect(recipient).toContain("Summary: NOT CONFIRMED on the page");
    expect(recipient).toContain("PAPER_TITLE:"); // the paper itself was verified, so it may be named
  });

  it("writes to a person with no published address only after the owner supplies one", async () => {
    const { giveContactEmail } = await import("../src/domain/contacts");
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("Petra Nopublished", "Lakeside Ventures", null)]));
    await startProject(sql, ws, p);
    await runStep(p, ai);
    const [c1] = await sql`select stage, contact_id from project_candidates where project_id = ${p}`;
    expect(c1.stage).toBe("skipped"); // found and qualified, but nothing to send to
    expect(ai.count("personalized_email")).toBe(0);
    await expect(giveContactEmail(sql, ws, p, c1.contact_id, "not an address")).rejects.toThrow(/doesn't look like/);
    await giveContactEmail(sql, ws, p, c1.contact_id, "petra@lakeside.example");
    expect((await sql`select stage from project_candidates where project_id = ${p}`)[0].stage).toBe("ready");
    await sql`update ai_runs set status = 'paused' where project_id = ${p} and status not in ('queued', 'running')`;
    await startProject(sql, ws, p);
    await runStep(p, ai);
    const [d] = await sql`select v.to_email, d.status from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version where d.project_id = ${p}`;
    expect([d.to_email, d.status]).toEqual(["petra@lakeside.example", "pending_approval"]); // drafted, and still waiting for approval
  });

  it("unverified papers are never given to the writer", async () => {
    const p = await newProject();
    const ai = new Scripted();
    ai.research.push(research([cand("John McCarthy", "Stanford University", "jmc@stanford.edu")]));
    const noPapers: Verifier = { ...allVerified, publication: async () => ({ status: "unverified", detail: "Title not found" }) };
    await startProject(sql, ws, p);
    await runStep(p, ai, noPapers);
    const prompt = ai.calls.find((c) => c.schema === "personalized_email")!.input;
    expect(prompt).not.toContain("A Real Paper Title");
    expect(prompt).toContain("Do NOT name or describe one");
    const [item] = await sql`select verification_status from research_items where project_id = ${p} and kind = 'publication'`;
    expect(item.verification_status).toBe("unverified");
  });

  it("full-name matching rejects a last name alone", () => {
    const text = pageText("<h1>Prof. Jane   Doe</h1><p>School of Computing</p>");
    expect(textMentionsPerson(text, "Jane Doe").full).toBe(true);
    expect(textMentionsPerson(text, "Doe, Jane").full).toBe(true);
    expect(textMentionsPerson(pageText("<p>John Doe and Mary Smith</p>"), "Jane Doe")).toEqual({ full: false, lastOnly: true });
  });
});

describe("F14 one AI gate for every path", () => {
  it("regeneration on the paid API without a budget is refused before any call", async () => {
    const p = await newProject();
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: p, contactId: null, kind: "initial", to: "gate@example.edu", subject: "s", body: "b".repeat(200), attachments: [], validation: ok, generatedBy: "user" });
    await updateProject(sql, ws, p, { execution_config: { provider: "openai_api", budget_usd: 0 } as never });
    const ai = new Scripted();
    const job = { id: "j", workspace_id: ws, project_id: p, type: "draft.regenerate", payload: { draftId }, attempts: 1 } as unknown as Job;
    await expect(handleJob(sql, job, { provider: ai })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(ai.calls).toHaveLength(0);
  });

  it("chat usage is recorded like research usage", async () => {
    const p = await newProject();
    const [m] = await sql`insert into agent_messages (workspace_id, project_id, role, content) values (${ws}, ${p}, 'user', 'hi') returning id`;
    const job = { id: "j2", workspace_id: ws, project_id: p, type: "agent.chat", payload: { messageId: m.id }, attempts: 1 } as unknown as Job;
    await handleJob(sql, job, { provider: new Scripted() });
    const [u] = await sql`select input_tokens, output_tokens from usage_records where project_id = ${p}`;
    expect(u).toMatchObject({ input_tokens: "100", output_tokens: "50" });
  });

  it("the project token limit stops a run before the next call", async () => {
    const p = await newProject({ token_budget: 100 });
    const ai = new Scripted();
    ai.research.push(research([cand("Frances Allen", "IBM Research", null)]));
    await startProject(sql, ws, p);
    await runStep(p, ai); // uses 150 tokens
    await runStep(p, ai);
    expect((await run(p)).status).toBe("paused");
    expect((await run(p)).stop_reason).toMatch(/Token limit/);
    expect(ai.count("research_candidates")).toBe(1);
  });
});

describe("F16 safe page fetching", () => {
  it("blocks private and local addresses, including at connect time", async () => {
    for (const u of ["http://127.0.0.1/", "http://localhost:3000/", "http://[::1]/", "http://169.254.169.254/latest/meta-data", "http://10.0.0.5/", "file:///etc/passwd", "http://user:pw@example.com/"]) {
      const r = await fetchPublicPage(u);
      expect(r.text, u).toBeNull();
    }
    const err = await new Promise<NodeJS.ErrnoException | null>((res) => safeLookup("localhost", {}, (e) => res(e)));
    expect(err?.code).toBe("EPRIVATE");
  });

  it("reads at most 2 MB and keeps a bounded cache", async () => {
    const realFetch = globalThis.fetch;
    const proxy = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = "http://proxy.invalid:1";
    let pulled = 0;
    globalThis.fetch = (async () => new Response(new ReadableStream({
      pull(c) { pulled += 65536; if (pulled > 20_000_000) c.close(); else c.enqueue(new Uint8Array(65536).fill(97)); },
    }), { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
    try {
      clearPageCache();
      const r = await fetchPublicPage("https://big.example.org/page");
      expect(r.text!.length).toBeLessThanOrEqual(2_000_000);
      expect(pulled).toBeLessThan(3_000_000); // stopped downloading, didn't buffer 20 MB
      for (let i = 0; i < 250; i++) await fetchPublicPage(`https://example.org/p${i}`);
      expect(pageCacheSize()).toBeLessThanOrEqual(200);
    } finally {
      globalThis.fetch = realFetch;
      if (proxy === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = proxy;
      clearPageCache();
    }
  });
});

describe("research that ran blind", () => {
  it("is started again once on fixed code; a run that found someone is left alone", async () => {
    const { restartBlindRuns } = await import("../src/workflow/runs");
    const blindP = await newProject();
    const okP = await newProject();
    for (const [p, tools] of [[blindP, 0], [okP, 2]] as const) {
      await startProject(sql, ws, p);
      const r = await run(p);
      await sql`update ai_runs set status = 'completed', ended_at = now() where id = ${r.id}`;
      for (let i = 0; i < 3; i++) await sql`insert into usage_records (workspace_id, project_id, run_id, provider, tool_calls, usage_source) values (${ws}, ${p}, ${r.id}, 'codex_local', ${tools}, 'unavailable')`;
      // The run that searched also found someone.
      if (tools) await sql`insert into project_candidates (workspace_id, project_id, identity_key, full_name, organization, payload) values (${ws}, ${p}, 'k-ok', 'Found Person', 'Uni', '{}')`;
    }
    await sql`update workflow_jobs set status = 'cancelled' where project_id in (${blindP}, ${okP}) and status in ('queued', 'running')`; // those runs are over
    expect(await restartBlindRuns(sql)).toBe(1);
    expect(["queued", "running"]).toContain((await run(blindP)).status);
    expect((await run(okP)).status).toBe("completed");
    expect(await restartBlindRuns(sql)).toBe(0); // the new run has no usage yet; the old one is marked
  });
  it("a run the plan refused (model not supported) is started again once", async () => {
    const { restartBlindRuns } = await import("../src/workflow/runs");
    const p = await newProject();
    await startProject(sql, ws, p);
    const r = await run(p);
    await sql`update workflow_jobs set status = 'failed', last_error = 'The ''gpt-5.5'' model is not supported when using Codex with a ChatGPT account.' where project_id = ${p}`;
    await sql`update ai_runs set status = 'paused' where id = ${r.id}`;
    expect(await restartBlindRuns(sql)).toBe(1);
    expect(["queued", "running"]).toContain((await run(p)).status); // the paused run carries on
    await sql`update workflow_jobs set status = 'cancelled' where project_id = ${p} and status = 'queued'`;
    expect(await restartBlindRuns(sql)).toBe(0); // marked: never restarted twice
  });
});
