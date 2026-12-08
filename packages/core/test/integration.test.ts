import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb, makePdf } from "./helpers";
import { createOwner, login, resolveSession } from "../src/domain/auth";
import { uploadDocument, getAgentDocumentContext, setAsResume } from "../src/domain/documents";
import { createProject, getProject, savePromptVersion, getPromptVersions } from "../src/domain/projects";
import { addFact, saveLinks } from "../src/domain/profile";
import { assembleContext } from "../src/domain/prompt";
import { startProject, pauseProject } from "../src/workflow/runs";
import { claimJob, completeJob, enqueue, extendLease } from "../src/workflow/queue";
import { handleJob } from "../src/workflow/handlers";
import { simulatedProvider } from "../src/ai/registry";
import { connectSimulatedAccount } from "../src/email/accounts";
import { simulatedMailbox } from "../src/email/simulated";
import { approveDraft, addDraftVersion, listDrafts, createDraft, DuplicateDraftError, validateDraftContent } from "../src/domain/drafts";
import { processOutbox, requestSend } from "../src/domain/outbox";
import { syncAccount } from "../src/email/sync";
import { checkDuplicateOutreach } from "../src/domain/dedupe";
import { trackerRows, toCsv, toXlsx } from "../src/domain/tracker";
import { overviewStats } from "../src/domain/stats";
import { getTemplate } from "../src/domain/templates";

let sql: Sql;
let ws: string;
let user: string;
let resumeDoc: string;
let accountId: string;
const MAILBOX = "student@simulated.test";

/** Drain the queue like the worker does. */
async function drain(max = 50, types?: Parameters<typeof claimJob>[3]) {
  let n = 0;
  for (; n < max; n++) {
    const j = await claimJob(sql, "test-worker", 60, types);
    if (!j) break;
    await handleJob(sql, j).catch(async (e) => {
      await sql`update workflow_jobs set status = 'failed', last_error = ${String(e.message)} where id = ${j.id}`;
    });
    await sql`update workflow_jobs set status = 'succeeded' where id = ${j.id} and status = 'running'`;
  }
  return n;
}

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "Owner@Example.com", password: "correct horse battery", name: "Test Student" }));
});
afterAll(async () => sql?.end());

describe("auth & workspace isolation", () => {
  it("logs in and resolves sessions; rejects bad passwords and second setup", async () => {
    expect(await login(sql, "owner@example.com", "wrong password!!")).toBeNull();
    const token = await login(sql, "owner@example.com", "correct horse battery");
    const s = await resolveSession(sql, token!);
    expect(s?.workspaceId).toBe(ws);
    await expect(createOwner(sql, { email: "x@y.com", password: "another password" })).rejects.toThrow(/already/);
  });
  it("cannot read another workspace's project", async () => {
    const [other] = await sql`insert into workspaces (name) values ('other') returning id`;
    const pid = await createProject(sql, other.id, null, { title: "Secret" });
    await expect(getProject(sql, ws, pid)).rejects.toThrow(/not found/);
  });
});

describe("vertical slice: project → research → draft → mailbox draft → approval → send → reply", () => {
  let projectId: string;

  it("uploads a résumé and creates a project from the template", async () => {
    await addFact(sql, ws, { section: "experience", label: "Optimizer benchmark", value: "Benchmarked optimizers on small transformer models" });
    await addFact(sql, ws, { section: "personal", label: "Phone", value: "555-0100", is_private: true });
    const pdf = makePdf(["Test Student", "Georgia Institute of Technology"]);
    const up = await uploadDocument(sql, { workspaceId: ws, userId: user, filename: "Resume.pdf", data: pdf, category: "resume" });
    resumeDoc = up.documentId;
    expect(up.extraction).toBe("ok");
    const internal = await uploadDocument(sql, { workspaceId: ws, filename: "private-notes.txt", data: Buffer.from("SECRET INTERNAL NOTE") });
    accountId = await connectSimulatedAccount(sql, ws, MAILBOX);

    const t = getTemplate("undergrad_research")!;
    projectId = await createProject(sql, ws, user, {
      title: t.title, type: t.type, objective: t.objective, targets: t.targets, master_prompt: t.masterPrompt,
      email_config: { ...t.emailConfig, account_id: accountId, signature: "Test Student\nGeorgia Tech" } as never,
      execution_config: { provider: "simulated", mode: "research_and_drafts", max_candidates_per_step: 2, max_steps_per_run: 10 } as never,
      documents: [{ documentId: resumeDoc, usage: "required_attachment" }, { documentId: internal.documentId, usage: "internal" }],
    });
    const ctx = await assembleContext(sql, ws, projectId);
    expect(ctx.text).toContain("Benchmarked optimizers");
    expect(ctx.text).not.toContain("555-0100"); // private facts never reach the agent
    expect(ctx.text).not.toContain("SECRET INTERNAL NOTE"); // internal docs never reach the agent
    expect(ctx.text).toContain("Georgia Institute of Technology"); // assigned résumé text does
    expect((await getAgentDocumentContext(sql, projectId)).length).toBe(1);
  });

  it("gives every project the main résumé as background, unless that project marks it private", async () => {
    const other = await createProject(sql, ws, user, { title: "No files", master_prompt: "x" });
    expect((await getAgentDocumentContext(sql, other)).length).toBe(0);
    expect(await setAsResume(sql, ws, resumeDoc)).toBeGreaterThan(0); // becomes the main résumé; its facts wait for review
    expect((await getAgentDocumentContext(sql, other)).map((d) => d.document_id)).toEqual([resumeDoc]);
    expect((await getAgentDocumentContext(sql, projectId)).length).toBe(1); // already assigned: not listed twice
    await sql`insert into project_documents (project_id, document_id, usage) values (${other}, ${resumeDoc}, 'internal')`;
    expect((await getAgentDocumentContext(sql, other)).length).toBe(0);
    await sql`delete from profile_facts where workspace_id = ${ws} and status = 'pending_review'`;
  });

  it("saves profile links as facts the AI may cite, and refuses things that aren't links", async () => {
    await saveLinks(sql, ws, { GitHub: "github.com/test-student", LinkedIn: "" });
    expect((await assembleContext(sql, ws, projectId)).text).toContain("[links] GitHub: https://github.com/test-student");
    await expect(saveLinks(sql, ws, { Website: "not a link" })).rejects.toThrow(/link/);
    await saveLinks(sql, ws, {});
    expect((await assembleContext(sql, ws, projectId)).text).not.toContain("[links]");
  });

  it("versions the master prompt", async () => {
    const v = await savePromptVersion(sql, ws, projectId, "Updated prompt v2");
    expect(v).toBe(2);
    expect(await savePromptVersion(sql, ws, projectId, "Updated prompt v2")).toBe(2); // unchanged → no new version
    expect((await getPromptVersions(sql, projectId)).length).toBe(2);
  });

  it("runs the goal loop with checkpoints, creating verified contacts, sources, drafts and mailbox drafts", async () => {
    await startProject(sql, ws, projectId);
    // run 1 step only, then pause (simulates the user pausing mid-run)
    const j = await claimJob(sql, "w1", 60, ["project.step"]);
    await handleJob(sql, j!);
    await completeJob(sql, j!.id, "w1");
    const contacts = await sql`select * from project_contacts where project_id = ${projectId}`;
    expect(contacts.length).toBe(2);
    const claims = await sql`select * from research_claims where project_id = ${projectId}`;
    expect(claims.every((c) => c.source_url.startsWith("https://"))).toBe(true);
    const drafts = await listDrafts(sql, ws, { projectId });
    expect(drafts.length).toBe(2);
    expect(drafts.every((d) => d.attachment_count === 1)).toBe(true);
    expect(drafts.every((d) => d.validation.passed)).toBe(true);
    const [run] = await sql`select * from ai_runs where project_id = ${projectId}`;
    expect(run.step_count).toBe(1);
    const cands = await sql`select stage from project_candidates where project_id = ${projectId}`;
    expect(cands.map((c) => c.stage)).toEqual(["drafted", "drafted"]); // persisted queue, not model memory

    await pauseProject(sql, ws, projectId);
    expect(await drain(20, ["project.step"])).toBe(0); // queued step was cancelled
    await drain(20, ["outbox.process"]); // mailbox drafts for the 2 drafts
    const mb = simulatedMailbox(MAILBOX);
    expect(mb.drafts.size).toBe(2);
    const draftMsg = mb.messages.get([...mb.drafts.values()][0])!;
    expect(draftMsg.attachments[0].filename).toBe("Resume.pdf");
    expect(draftMsg.attachments[0].size).toBeGreaterThan(100);

    // Re-checking a draft must not flag the mailbox draft Atlas itself saved for it…
    const { providerFor } = await import("../src/email/accounts");
    const [acct] = await sql`select * from email_accounts where id = ${accountId}`;
    const providers = [{ label: "Simulated mailbox", provider: providerFor(sql, acct as never) }];
    const own = drafts[0];
    const recheck = await checkDuplicateOutreach(sql, ws, own.to_email, { excludeDraftId: own.id, providers });
    expect(recheck.warnings.some((w) => /existing mailbox draft/.test(w))).toBe(false);
    // …but a check for a new draft to the same person still sees it.
    const fresh = await checkDuplicateOutreach(sql, ws, own.to_email, { providers });
    expect(fresh.warnings.some((w) => /existing mailbox draft/.test(w))).toBe(true);
    expect(fresh.allowed).toBe(false);
    expect(fresh.blockers.some((w) => /existing mailbox draft/.test(w))).toBe(true);
  });

  it("resumes from the checkpoint without repeating candidates or drafts", async () => {
    await startProject(sql, ws, projectId);
    await drain(30, ["project.step", "outbox.process"]);
    const [run] = await sql`select * from ai_runs where project_id = ${projectId} order by created_at desc limit 1`;
    expect(run.status).toBe("completed"); // simulated provider has 5 candidates, then reports exhausted
    const contacts = await sql`select * from project_contacts where project_id = ${projectId}`;
    expect(contacts.length).toBe(5);
    const drafts = await listDrafts(sql, ws, { projectId });
    expect(drafts.length).toBe(5);
    const [{ n }] = await sql`select count(*)::int as n from (select recipient_email_normalized from email_drafts group by 1 having count(*) > 1) x`;
    expect(n).toBe(0);
    const events = await sql`select type from agent_events where project_id = ${projectId}`;
    for (const t of ["project.started", "research.started", "contact.discovered", "research.result", "draft.created", "checkpoint.saved", "project.paused", "project.resumed", "draft.uploaded"]) {
      expect(events.map((e) => e.type)).toContain(t);
    }
  });

  it("prevents duplicate outreach across projects (constraint + check)", async () => {
    const p2 = await createProject(sql, ws, user, { title: "Second project", execution_config: { provider: "simulated" } as never, master_prompt: "x", documents: [{ documentId: resumeDoc, usage: "required_attachment" }] });
    await startProject(sql, ws, p2);
    await drain(30, ["project.step"]);
    expect((await listDrafts(sql, ws, { projectId: p2 })).length).toBe(0);
    const pc = await sql`select status from project_contacts where project_id = ${p2}`;
    expect(pc.length).toBe(5);
    expect(pc.every((r) => r.status === "existing_relationship")).toBe(true);
    // even bypassing the check, the database refuses a second live initial draft
    const v = validateDraftContent({ to: "researcher1@example.edu", subject: "s", body: "b ".repeat(80), verifiedEmails: ["researcher1@example.edu"], requiredAttachmentCount: 0, attachedCount: 0, attachmentProblems: [], referenceTitles: [], kind: "initial" });
    await expect(createDraft(sql, { workspaceId: ws, projectId: p2, contactId: null, kind: "initial", to: "Researcher1@Example.edu", subject: "s", body: "b", attachments: [], validation: v, generatedBy: "user" })).rejects.toBeInstanceOf(DuplicateDraftError);
    const results = await Promise.allSettled([1, 2, 3].map(() => createDraft(sql, { workspaceId: ws, projectId: p2, contactId: null, kind: "initial", to: "new.person@example.edu", subject: "s", body: "b", attachments: [], validation: v, generatedBy: "user" })));
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
  });

  it("binds approval to an immutable version; edits invalidate it", async () => {
    const [d] = await listDrafts(sql, ws, { projectId, status: ["pending_approval"] });
    await expect(approveDraft(sql, ws, user, d.id, d.current_version + 1)).rejects.toThrow(/changed/);
    await approveDraft(sql, ws, user, d.id, d.current_version);
    const [{ body_text }] = await sql`select body_text from draft_versions where draft_id = ${d.id} and version = ${d.current_version}`;
    await addDraftVersion(sql, ws, d.id, { subject: d.subject, body: body_text + "\nP.S. edited", generatedBy: "user", validation: d.validation });
    await expect(requestSend(sql, ws, user, d.id, accountId)).rejects.toThrow(/approved/);
    await approveDraft(sql, ws, user, d.id, d.current_version + 1);
    const outboxId = await requestSend(sql, ws, user, d.id, accountId);
    await expect(requestSend(sql, ws, user, d.id, accountId)).rejects.toThrow(); // status is now queued
    const mb = simulatedMailbox(MAILBOX);
    const before = mb.sendCalls;
    expect(await processOutbox(sql, outboxId)).toBe("succeeded");
    expect(await processOutbox(sql, outboxId)).toBe("noop"); // never resends a completed row
    expect(mb.sendCalls - before).toBe(1);
    const [sent] = await sql`select * from sent_messages where draft_id = ${d.id}`;
    expect(sent.provider_message_id).toBeTruthy();
    const sentMsg = mb.messages.get(sent.provider_message_id)!;
    expect(sentMsg.bodyText).toContain("P.S. edited");
    expect(sentMsg.attachments).toHaveLength(1);
    const [fu] = await sql`select * from follow_up_tasks where original_draft_id = ${d.id}`;
    expect(fu.status).toBe("pending");
  });

  it("reconciles ambiguous sends instead of blindly retrying", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const drafts = await listDrafts(sql, ws, { projectId, status: ["pending_approval"] });
    // case 1: provider accepted the message but the response timed out
    await approveDraft(sql, ws, user, drafts[0].id, drafts[0].current_version);
    const o1 = await requestSend(sql, ws, user, drafts[0].id, accountId);
    mb.failNextSend = "timeout_after_commit";
    expect(await processOutbox(sql, o1)).toBe("uncertain");
    const calls = mb.sendCalls;
    expect(await processOutbox(sql, o1)).toBe("succeeded");
    expect(mb.sendCalls).toBe(calls); // reconciled by Message-ID; no second send
    expect([...mb.messages.values()].filter((m) => m.to[0] === drafts[0].to_email && m.labels.includes("SENT")).length).toBe(1);
    // case 2: the request never reached the provider
    await approveDraft(sql, ws, user, drafts[1].id, drafts[1].current_version);
    const o2 = await requestSend(sql, ws, user, drafts[1].id, accountId);
    mb.failNextSend = "timeout_before_commit";
    expect(await processOutbox(sql, o2)).toBe("uncertain");
    expect(await processOutbox(sql, o2)).toBe("succeeded");
    expect([...mb.messages.values()].filter((m) => m.to[0] === drafts[1].to_email && m.labels.includes("SENT")).length).toBe(1);
    const [{ n }] = await sql`select count(*)::int as n from sent_messages where source = 'atlas'`;
    expect(n).toBe(3);
  });

  it("syncs replies, associates them with the project, classifies them and stops follow-ups", async () => {
    const mb = simulatedMailbox(MAILBOX);
    await syncAccount(sql, ws, accountId); // initial reconciliation
    const [sent] = await sql`select * from sent_messages where source = 'atlas' order by sent_at limit 1`;
    expect(sent.rfc_message_id).toMatch(/@mail\.simulated\.test>$/); // the mailbox's real Message-ID, learned from sync
    mb.receive({ from: sent.to_email_normalized, fromName: "Simulated Researcher", subject: "Re: inquiry", body: "Happy to chat — can we schedule a call next week?", threadId: sent.provider_thread_id, inReplyTo: sent.rfc_message_id });
    mb.receive({ from: "unrelated@shop.example", subject: "Sale!", body: "50% off" });
    await syncAccount(sql, ws, accountId);
    const msgs = await sql`select m.*, l.project_id, l.source as link_source from email_messages m join email_threads t on t.id = m.thread_id left join thread_project_links l on l.thread_id = t.id where m.direction = 'inbound'`;
    expect(msgs).toHaveLength(1); // the unrelated promotional email was never stored
    expect(msgs[0].project_id).toBe(projectId);
    expect(msgs[0].classification).toBe("meeting_invitation");
    const [fu] = await sql`select * from follow_up_tasks where original_draft_id = ${sent.draft_id}`;
    expect(fu.status).toBe("cancelled");
    const [pc] = await sql`select status from project_contacts where contact_id = ${sent.contact_id} and project_id = ${projectId}`;
    expect(pc.status).toBe("replied");
    const dup = await checkDuplicateOutreach(sql, ws, sent.to_email_normalized);
    expect(dup.allowed).toBe(false);
    const stats = await overviewStats(sql, ws);
    expect(stats.sent).toBe(3);
    expect(stats.replies).toBe(1);
    expect(stats.meetings).toBe(1);
  });

  it("exports the tracker as CSV and XLSX", async () => {
    const rows = await trackerRows(sql, ws, projectId);
    expect(rows).toHaveLength(5);
    expect(toCsv(rows).split("\r\n")).toHaveLength(6);
    const x = await toXlsx(rows);
    expect(x.subarray(0, 2).toString()).toBe("PK");
  });
});

describe("job queue durability", () => {
  it("reclaims a job whose worker died (expired lease) and rejects stale completions", async () => {
    await enqueue(sql, { workspaceId: ws, type: "followups.scan", idempotencyKey: "lease-test" });
    expect(await enqueue(sql, { workspaceId: ws, type: "followups.scan", idempotencyKey: "lease-test" })).toBeNull(); // idempotent
    const a = await claimJob(sql, "worker-A", 1, ["followups.scan"]);
    expect(a).toBeTruthy();
    expect(await claimJob(sql, "worker-B", 1, ["followups.scan"])).toBeNull(); // leased
    await new Promise((r) => setTimeout(r, 1200));
    const b = await claimJob(sql, "worker-B", 30, ["followups.scan"]);
    expect(b?.id).toBe(a!.id);
    expect(b?.attempts).toBe(2);
    expect(await extendLease(sql, a!.id, "worker-A", 30)).toBe(false); // A lost its lease
    await completeJob(sql, b!.id, "worker-B");
  });

  it("the cloud worker takes mail jobs and API-key projects, and leaves ChatGPT-plan work for the Mac", async () => {
    await sql`update workflow_jobs set status = 'cancelled' where status in ('queued', 'running')`;
    const plan = await createProject(sql, ws, user, { title: "Plan", execution_config: { provider: "codex_local" } as never, master_prompt: "x" });
    const api = await createProject(sql, ws, user, { title: "API", execution_config: { provider: "openai_api" } as never, master_prompt: "x" });
    await enqueue(sql, { workspaceId: ws, projectId: plan, type: "agent.chat", priority: 1 });
    const apiJob = await enqueue(sql, { workspaceId: ws, projectId: api, type: "agent.chat", priority: 2 });
    const mailJob = await enqueue(sql, { workspaceId: ws, type: "mail.sync", priority: 3 });
    expect((await claimJob(sql, "cloud", 60, undefined, { cloud: true }))?.id).toBe(apiJob);
    expect((await claimJob(sql, "cloud", 60, undefined, { cloud: true }))?.id).toBe(mailJob);
    expect(await claimJob(sql, "cloud", 60, undefined, { cloud: true })).toBeNull();
    expect((await claimJob(sql, "mac", 60))?.project_id).toBe(plan);
    await sql`update workflow_jobs set status = 'cancelled' where status in ('queued', 'running')`;
  });

  it("defers on provider rate limits without losing the checkpoint", async () => {
    const p = await createProject(sql, ws, user, { title: "RL", execution_config: { provider: "simulated" } as never, master_prompt: "x" });
    await startProject(sql, ws, p);
    simulatedProvider().failNext = "rate_limit";
    const j = await claimJob(sql, "w", 60, ["project.step"]);
    await handleJob(sql, j!);
    const [ev] = await sql`select * from agent_events where project_id = ${p} and type = 'provider.rate_limited'`;
    expect(ev).toBeTruthy();
    const [next] = await sql`select * from workflow_jobs where project_id = ${p} and status = 'queued' and type = 'project.step'`;
    expect(new Date(next.run_at).getTime()).toBeGreaterThan(Date.now() + 30_000);
  });
});
