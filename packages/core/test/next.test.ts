// Regression tests for NEXT_PRODUCT_AUDIT.md (2026-12-06). Each describe names the finding it covers.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { getAgentDocumentContext, getRequiredAttachments, importDocumentFacts, setAsResume, setDocumentPrivate, setProjectDocuments, uploadDocument } from "../src/domain/documents";
import { assembleContext } from "../src/domain/prompt";
import { confirmMemory, memoryKey, remember } from "../src/domain/memory";
import { createProjectFromBrief, interpretProject, readUnderstanding, requestStart, wantsResumeAttached, wantsStart } from "../src/domain/interpret";
import { addDraftVersion, createDraft, validateDraftContent, type Validation } from "../src/domain/drafts";
import { checkStatements } from "../src/domain/quality";
import { getProject } from "../src/domain/projects";
import { SimulatedProvider } from "../src/ai/simulated";
import type { AIProvider } from "../src/ai/types";
import { answerAssistant, postAssistantMessage, resolveAssistantAction, startFreshConversation } from "../src/workflow/assistant";
import { linkProjectContact, upsertContact } from "../src/domain/contacts";
import { connectSimulatedAccount } from "../src/email/accounts";
import { freshDb } from "./helpers";

let sql: Sql;
let ws: string;
let user: string;
let waitingForResume: string;
const ROUGH = "find 20 profs like before doing llm training n be hella nice attach my latest resume dont email anyone twice and start";

const runs = async (id: string) => (await sql`select status from ai_runs where project_id = ${id}`).map((r) => r.status as string);
const clearJobs = () => sql`update workflow_jobs set status = 'cancelled' where status in ('queued', 'running')`;

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Test Student" }));
  await connectSimulatedAccount(sql, ws, "student@simulated.test");
});
afterAll(async () => sql?.end());

describe("P0-1 'attach my resume' attaches the résumé", () => {
  it("reads attach vs. read vs. no", () => {
    expect(wantsResumeAttached(ROUGH)).toBe(true);
    expect(wantsResumeAttached("send my résumé along with each email")).toBe(true);
    expect(wantsResumeAttached("use my resume to know about me but don't attach my resume")).toBe(false);
    expect(wantsResumeAttached("email professors about compilers")).toBe(false);
  });

  it("asked for and no résumé yet: nothing is attached, and the project says so", async () => {
    const id = await createProjectFromBrief(sql, ws, user, "email professors about compilers, attach my resume");
    expect(await getRequiredAttachments(sql, id)).toHaveLength(0);
    expect(readUnderstanding(await getProject(sql, ws, id))?.attach).toEqual({ documentId: null, filename: null });
    waitingForResume = id;
    await clearJobs();
  });

  it("the newest résumé is attached to every email; an older one and other files are not", async () => {
    const old = await uploadDocument(sql, { workspaceId: ws, filename: "resume-2025.txt", data: Buffer.from("old résumé"), category: "resume" });
    await new Promise((r) => setTimeout(r, 20));
    const latest = await uploadDocument(sql, { workspaceId: ws, filename: "resume-2026.txt", data: Buffer.from("new résumé"), category: "resume" });
    await uploadDocument(sql, { workspaceId: ws, filename: "notes.txt", data: Buffer.from("notes") });
    const id = await createProjectFromBrief(sql, ws, user, ROUGH);
    const att = await getRequiredAttachments(sql, id);
    expect(att.map((a) => a.document_id)).toEqual([latest.documentId]);
    expect(att[0].document_id).not.toBe(old.documentId);
    expect(readUnderstanding(await getProject(sql, ws, id))?.attach?.filename).toBe("resume-2026.txt");
    // The project that asked before there was a résumé got the first one uploaded after.
    expect((await getRequiredAttachments(sql, waitingForResume)).map((a) => a.document_id)).toEqual([old.documentId]);
    await clearJobs();
  });

  it("a résumé uploaded with the request wins; 'read but don't attach' attaches nothing", async () => {
    const mine = await uploadDocument(sql, { workspaceId: ws, filename: "CV-for-labs.txt", data: Buffer.from("cv for labs") });
    const id = await createProjectFromBrief(sql, ws, user, "email ML professors and attach my CV", { documentIds: [mine.documentId] });
    expect((await getRequiredAttachments(sql, id)).map((a) => a.document_id)).toEqual([mine.documentId]);
    const no = await createProjectFromBrief(sql, ws, user, "email ML professors, use my resume for context but don't attach my resume");
    expect(await getRequiredAttachments(sql, no)).toHaveLength(0);
    await clearJobs();
  });

  it("the AI reading can also catch it when the wording slipped past the first reading", async () => {
    const id = await createProjectFromBrief(sql, ws, user, "email professors about robots, attach my latest resume to them all");
    await sql`delete from project_documents where project_id = ${id}`; // as if the first reading had missed it
    await sql`update projects set understanding = understanding - 'attach' where id = ${id}`;
    await interpretProject(sql, ws, id);
    expect(await getRequiredAttachments(sql, id)).toHaveLength(1);
    await clearJobs();
  });
});

describe("P0-3 Start does not race the reading", () => {
  it("'…and start' starts by itself once the reading is in, with no Start button", async () => {
    expect(wantsStart(ROUGH)).toBe(true);
    expect(wantsStart("find internships that start in june")).toBe(false);
    const id = await createProjectFromBrief(sql, ws, user, ROUGH);
    expect(await runs(id)).toEqual([]); // nothing runs on the first rough guess
    await interpretProject(sql, ws, id);
    expect(await runs(id)).toEqual(["queued"]);
    await interpretProject(sql, ws, id); // a second reading does not start a second run
    expect(await runs(id)).toEqual(["queued"]);
    await clearJobs();
  });

  it("Start pressed while Atlas is still reading waits for the reading, then starts", async () => {
    const id = await createProjectFromBrief(sql, ws, user, "email professors about compilers");
    expect(await requestStart(sql, ws, id)).toBe("after_reading");
    expect(await runs(id)).toEqual([]);
    await interpretProject(sql, ws, id);
    expect(await runs(id)).toEqual(["queued"]);
    expect((await getProject(sql, ws, id)).title).toBe("Simulated project"); // the proper reading was applied before work began
    await clearJobs();
  });

  it("with an open question it waits for the answer; Start after the reading goes with the best guess", async () => {
    const id = await createProjectFromBrief(sql, ws, user, "email professors QUESTION_FOR_TESTS and start");
    await interpretProject(sql, ws, id);
    expect(readUnderstanding(await getProject(sql, ws, id))?.question).toBeTruthy();
    expect(await runs(id)).toEqual([]);
    expect(await requestStart(sql, ws, id)).toBe("started"); // explicit override
    expect(await runs(id)).toEqual(["queued"]);
    await clearJobs();
  });

  it("two Start clicks during the reading still make one run", async () => {
    const id = await createProjectFromBrief(sql, ws, user, "email professors about databases");
    await Promise.all([requestStart(sql, ws, id), requestStart(sql, ws, id)]);
    await interpretProject(sql, ws, id);
    expect(await runs(id)).toEqual(["queued"]);
    await clearJobs();
  });

  it("with no reading pending (it failed for good), Start starts at once", async () => {
    const id = await createProjectFromBrief(sql, ws, user, "email professors about graphics");
    await clearJobs();
    expect(await requestStart(sql, ws, id)).toBe("started");
    await clearJobs();
  });
});

describe("P0-4/5 Ask Atlas survives a crash and confirms exactly what it showed", () => {
  let calls = 0;
  const counting = new Proxy(new SimulatedProvider(), {
    get(t, k) {
      const v = Reflect.get(t, k);
      return k === "execute" ? (...a: unknown[]) => { calls++; return (v as (...x: unknown[]) => unknown).apply(t, a); } : typeof v === "function" ? v.bind(t) : v;
    },
  }) as unknown as AIProvider;
  const memories = (text: string) => sql`select 1 from profile_facts where workspace_id = ${ws} and value ilike ${"%" + text + "%"}`;
  const post = async (text: string, context = {}) => {
    const id = await postAssistantMessage(sql, ws, text, context);
    await clearJobs();
    return id;
  };
  const status = async (id: string) => (await sql`select status from agent_messages where id = ${id}`)[0].status as string;

  it("crash after the claim: a later run answers it (it used to stay 'waiting' forever)", async () => {
    const id = await post("remember that I like tea");
    await sql`update agent_messages set status = 'pending_answer', context = context || '{"claimed_by":"00000000-0000-0000-0000-000000000001"}' where id = ${id}`;
    await answerAssistant(sql, ws, id, { provider: counting }, "00000000-0000-0000-0000-000000000002");
    expect(await status(id)).toBe("answered");
    expect((await memories("I like tea")).length).toBe(1);
  });

  it("a message another running job is answering is left alone", async () => {
    const id = await post("remember that I like coffee");
    const [job] = await sql`insert into workflow_jobs (workspace_id, type, payload, status) values (${ws}, 'agent.chat', ${sql.json({ messageId: id })}, 'running') returning id`;
    await sql`update agent_messages set status = 'pending_answer', context = context || ${sql.json({ claimed_by: job.id })} where id = ${id}`;
    await answerAssistant(sql, ws, id, { provider: counting }, "00000000-0000-0000-0000-000000000003");
    expect(await status(id)).toBe("pending_answer");
    expect((await memories("I like coffee")).length).toBe(0);
    await clearJobs();
  });

  it("crash after the model answered: the retry reuses the saved reply and runs each action once", async () => {
    const id = await post("remember that I like oolong");
    await sql`update agent_messages set status = 'pending_answer' where id = ${id}`;
    await sql`insert into agent_messages (workspace_id, role, content, context) values (${ws}, 'agent', 'Saved.',
      ${sql.json({ outside: false, reply_to: id, planned: [{ type: "remember_preference", target_id: null, text: "I like oolong", scope: "everywhere", explicit: true }] })})`;
    calls = 0;
    await answerAssistant(sql, ws, id, { provider: counting });
    expect(calls).toBe(0); // no second model call
    expect((await sql`select 1 from agent_messages where context->>'reply_to' = ${id}`).length).toBe(1); // no second reply
    expect((await memories("I like oolong")).length).toBe(1);
    await sql`update agent_messages set status = 'new' where id = ${id}`; // "Ask again" pressed anyway
    await answerAssistant(sql, ws, id, { provider: counting });
    expect((await memories("I like oolong")).length).toBe(1);
    expect((await sql`select 1 from assistant_actions a join agent_messages g on g.id = a.message_id where g.context->>'reply_to' = ${id}`).length).toBe(1);
  });

  it("crash in the middle of an action: it is reported as stopped partway, never as done and never run twice", async () => {
    const id = await post("remember that I like matcha");
    await sql`update agent_messages set status = 'pending_answer' where id = ${id}`;
    const [reply] = await sql`insert into agent_messages (workspace_id, role, content, context) values (${ws}, 'agent', 'Saved.',
      ${sql.json({ outside: false, reply_to: id, planned: [{ type: "remember_preference", target_id: null, text: "I like matcha", scope: "everywhere", explicit: true }] })}) returning id`;
    await sql`insert into assistant_actions (workspace_id, message_id, source_message_id, seq, type, summary, status) values (${ws}, ${reply.id}, ${id}, 0, 'remember_preference', 'x', 'running')`;
    await answerAssistant(sql, ws, id, { provider: counting });
    const [a] = await sql`select status, result from assistant_actions where message_id = ${reply.id}`;
    expect(a.status).toBe("failed");
    expect(a.result).toMatch(/stopped partway/);
    expect((await memories("I like matcha")).length).toBe(0);
    expect(await status(id)).toBe("answered");
  });

  it("a double click on Yes does it once", async () => {
    const id = await post("note");
    const [reply] = await sql`insert into agent_messages (workspace_id, role, content, context) values (${ws}, 'agent', 'Shall I?', ${sql.json({ reply_to: id })}) returning id`;
    const [p] = await sql`insert into assistant_actions (workspace_id, message_id, source_message_id, seq, type, args, summary, status)
      values (${ws}, ${reply.id}, ${id}, 0, 'remember_preference', ${sql.json({ type: "remember_preference", target_id: null, text: "I like rooibos", scope: "everywhere", explicit: false, _pin: "" })}, 'Remember: I like rooibos', 'proposed') returning id`;
    const r = await Promise.all([resolveAssistantAction(sql, ws, user, p.id, true), resolveAssistantAction(sql, ws, user, p.id, true)]);
    expect(r.filter(Boolean)).toHaveLength(1);
    expect(r.find(Boolean)?.status).toBe("done");
    expect((await memories("I like rooibos")).length).toBe(1);
  });

  it("Yes on a rewrite runs on the email it was asked about, and refuses if that email changed since", async () => {
    const proj = await createProjectFromBrief(sql, ws, user, "email professors about compilers");
    await clearJobs();
    const clean: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
    const mk = async (to: string) => (await createDraft(sql, { workspaceId: ws, projectId: proj, contactId: null, kind: "initial", to, subject: "Hi", body: "A short note. ".repeat(10), attachments: [], validation: clean, generatedBy: "ai" })).draftId;
    const a = await mk("a@uni.example");
    const b = await mk("b@uni.example");
    const propose = async (draftId: string) => {
      const id = await post("make it shorter", { projectId: proj, draftId });
      await sql`update agent_messages set context = context || '{"outside":true}' where id = ${id}`;
      await answerAssistant(sql, ws, id, { provider: counting });
      const [row] = await sql`select a.id from assistant_actions a where a.source_message_id = ${id}`;
      return row.id as string;
    };
    const regen = () => sql`select payload->>'draftId' as d from workflow_jobs where type = 'draft.regenerate' and status = 'queued'`;
    // Proposed while looking at A; the user then opened B and asked something else. Yes still means A.
    const pa = await propose(a);
    await post("what's next?", { projectId: proj, draftId: b });
    expect((await sql`select status from assistant_actions where id = ${pa}`)[0].status).toBe("proposed");
    expect((await resolveAssistantAction(sql, ws, user, pa, true))?.status).toBe("done");
    expect((await regen()).map((r) => r.d)).toEqual([a]);
    await clearJobs();
    // Proposed for B, then B was edited by hand: Yes does nothing and says why.
    const pb = await propose(b);
    await addDraftVersion(sql, ws, b, { subject: "Hi", body: "My own edit. ".repeat(10), generatedBy: "user", validation: clean });
    const r = await resolveAssistantAction(sql, ws, user, pb, true);
    expect(r?.status).toBe("failed");
    expect(r?.result).toMatch(/changed after Atlas asked/);
    expect(await regen()).toHaveLength(0);
  });
});

describe("P0-6 Ask Atlas reads the whole request and says when a list is cut", () => {
  let input = "";
  const capturing = new Proxy(new SimulatedProvider(), {
    get(t, k) {
      const v = Reflect.get(t, k);
      return k === "execute" ? (req: { input: string }, ...rest: unknown[]) => { input = req.input; return (v as (...x: unknown[]) => unknown).call(t, req, ...rest); } : typeof v === "function" ? v.bind(t) : v;
    },
  }) as unknown as import("../src/ai/types").AIProvider;
  const ask = async (text: string, context = {}) => {
    const id = await postAssistantMessage(sql, ws, text, context);
    await clearJobs();
    await answerAssistant(sql, ws, id, { provider: capturing });
    return id;
  };

  it("a long message reaches the model whole, including what is asked at the very end", async () => {
    const long = "context about my plans. ".repeat(400) + "THE ACTUAL ASK: list zebrafish labs";
    expect(long.length).toBeGreaterThan(9000);
    await ask(long);
    expect(input).toContain("THE ACTUAL ASK: list zebrafish labs");
  });

  it("an earlier message beyond the recent turns, or in a past chat, is found when asked about again", async () => {
    await ask("my advisor is Professor Quillfeather and she likes brief emails");
    await startFreshConversation(sql, ws, null);
    for (let i = 0; i < 3; i++) await ask(`unrelated question number ${i}`);
    await ask("what did I say about Quillfeather?");
    expect(input).toMatch(/EARLIER MESSAGES THAT MENTION[^\n]*quillfeather/i);
    expect(input).toContain("my advisor is Professor Quillfeather");
  });

  it("totals cover every person even when the list is cut, and the cut is stated", async () => {
    const proj = await createProjectFromBrief(sql, ws, user, "email professors about chemistry");
    await clearJobs();
    for (let i = 0; i < 85; i++) {
      const { contactId } = await upsertContact(sql, ws, { fullName: `Chem Prof ${i}`, email: `chem${i}@uni.example`, organization: "Example University" });
      await linkProjectContact(sql, proj, contactId, { status: i < 5 ? "sent" : "discovered" });
    }
    await ask("how many have I emailed?", { projectId: proj });
    expect(input).toMatch(/TOTALS FOR THIS PROJECT \(all 85 people\)/);
    expect(input).toMatch(/best 80 of 85 shown/);
  });
});

describe("P0-7 a private file is private everywhere", () => {
  const SECRET = "SECRET-SALARY-figure-91234";
  it("never reaches any AI path, in any project, but can still be attached", async () => {
    const doc = await uploadDocument(sql, { workspaceId: ws, filename: "offer-resume.txt", data: Buffer.from(`Test Student\nExperience\nWorked at Example Corp\n${SECRET}`), category: "resume" });
    await sql`update documents set is_default_resume = false where workspace_id = ${ws}`;
    await sql`update documents set is_default_resume = true where id = ${doc.documentId}`;
    expect(await setAsResume(sql, ws, doc.documentId)).toBeGreaterThan(0); // facts from it wait for review
    await sql`update profile_facts set status = 'confirmed' where provenance = ${"resume:" + doc.documentId} and value ilike ${"%Example Corp%"}`;
    const one = await createProjectFromBrief(sql, ws, user, "email professors about salaries");
    const two = await createProjectFromBrief(sql, ws, user, "email founders, attach my resume");
    await clearJobs();
    await setProjectDocuments(sql, ws, one, [{ documentId: doc.documentId, usage: "context" }]);
    expect((await assembleContext(sql, ws, one)).text).toContain(SECRET); // before: readable

    const r = await setDocumentPrivate(sql, ws, doc.documentId, true);
    expect(r.hidden).toBeGreaterThan(0);
    // Project that uses it, project that gets it as the main résumé, and the attachment project: none read it.
    for (const p of [one, two]) {
      expect((await assembleContext(sql, ws, p)).text).not.toContain(SECRET);
      expect((await getAgentDocumentContext(sql, p)).every((d) => d.text === null || !d.text.includes(SECRET))).toBe(true);
    }
    // Facts taken from it: pending ones gone, confirmed ones private, so not in any prompt.
    expect((await sql`select 1 from profile_facts where provenance = ${"resume:" + doc.documentId} and status = 'pending_review'`).length).toBe(0);
    expect((await assembleContext(sql, ws, one)).text).not.toContain("Example Corp");
    await expect(importDocumentFacts(sql, ws, doc.documentId)).rejects.toThrow(/private/);
    // Ask Atlas with the file open does not read it.
    let seen = "";
    const spy = new Proxy(new SimulatedProvider(), { get(t, k) { const v = Reflect.get(t, k); return k === "execute" ? (q: { input: string }) => { seen = q.input; return (v as (x: unknown) => unknown).call(t, q); } : typeof v === "function" ? v.bind(t) : v; } }) as unknown as import("../src/ai/types").AIProvider;
    const id = await postAssistantMessage(sql, ws, "what does this file say?", { documentId: doc.documentId });
    await clearJobs();
    await answerAssistant(sql, ws, id, { provider: spy });
    expect(seen).not.toContain(SECRET);
    // Still attachable: the person chose to send the file, which is not the AI reading it.
    await setProjectDocuments(sql, ws, two, [{ documentId: doc.documentId, usage: "required_attachment" }]);
    expect((await getRequiredAttachments(sql, two)).map((a) => a.document_id)).toEqual([doc.documentId]);
    expect((await assembleContext(sql, ws, two)).text).toMatch(/private: Atlas does not read this file/);
  });
});

describe("P0-9 newer memory replaces older memory about the same thing", () => {
  const active = async (like: string) => (await sql`select value from profile_facts where workspace_id = ${ws} and enabled and status = 'confirmed' and value ilike ${like}`).map((r) => r.value as string);

  it("reads what a fact or rule is about, and leaves the rest alone", () => {
    expect(memoryKey("fact", "My GPA is 3.4")).toBe("fact:gpa");
    expect(memoryKey("fact", "I'm a junior now")).toBe("fact:year");
    expect(memoryKey("fact", "Undergraduate researcher at the robotics lab")).toBeNull();
    expect(memoryKey("fact", "Built a robot arm")).toBeNull();
    expect(memoryKey("preference", "keep emails short")).toBe("rule:length");
    expect(memoryKey("preference", "be more casual")).toBe("rule:tone");
    expect(memoryKey("preference", "never use the word passionate")).toBeNull();
    expect(memoryKey("preference", "short and formal")).toBeNull(); // two things at once: replaces neither
    expect(memoryKey("exclusion", "my gpa")).toBeNull();
  });

  it("a new GPA replaces the old one in every prompt; the old one stays in Memory, marked replaced", async () => {
    const old = await remember(sql, ws, { kind: "fact", text: "My GPA is 3.4" });
    await remember(sql, ws, { kind: "fact", text: "My GPA is 3.8 now" });
    expect(await active("%gpa%")).toEqual(["My GPA is 3.8 now"]);
    const [o] = await sql`select enabled, superseded_by from profile_facts where id = ${old}`;
    expect(o.enabled).toBe(false);
    expect(o.superseded_by).toBeTruthy();
    const proj = await createProjectFromBrief(sql, ws, user, "email professors about compilers");
    await clearJobs();
    const text = (await assembleContext(sql, ws, proj)).text;
    expect(text).toContain("3.8");
    expect(text).not.toContain("3.4");
  });

  it("'be more casual' replaces 'be formal'; a rule for one project leaves the general one alone", async () => {
    await remember(sql, ws, { kind: "preference", text: "be formal with professors" });
    await remember(sql, ws, { kind: "preference", text: "be more casual" });
    expect(await active("%formal%")).toEqual([]);
    expect(await active("%casual%")).toEqual(["be more casual"]);
    const proj = await createProjectFromBrief(sql, ws, user, "email founders");
    await clearJobs();
    await remember(sql, ws, { kind: "preference", text: "be very professional here", projectId: proj });
    expect(await active("%casual%")).toEqual(["be more casual"]);
  });

  it("a pending suggestion replaces nothing until it is confirmed", async () => {
    await remember(sql, ws, { kind: "fact", text: "I'm a sophomore" });
    const p = await remember(sql, ws, { kind: "fact", text: "I'm a senior", status: "pending_review" });
    expect(await active("I'm a %")).toEqual(["I'm a sophomore"]);
    await confirmMemory(sql, ws, [p]);
    expect(await active("I'm a %")).toEqual(["I'm a senior"]);
  });
});

describe("P0-8/11 the email's own sentences are checked against the record", () => {
  const me = ["GPA: 3.6", "Built a three-joint robot arm and wrote its inverse kinematics controller", "BS Computer Science, Example University, sophomore", "Test Student"];
  const src = ["The study found that sparse attention did not improve accuracy on long documents.", "Published 2023: Sparse Attention at Scale. 12 datasets were used."];
  const check = (body: string) => checkStatements(body, { aboutUser: me, sources: src });

  it("a GPA the record doesn't have blocks approval", () => {
    expect(check("I have a 3.9 GPA and love robots.").fail).toHaveLength(1);
    expect(check("I have a 3.6 GPA and love robots.").fail).toHaveLength(0);
  });
  it("invented experience is pointed out; real experience is not", () => {
    expect(check("I interned at Google last summer working on search ranking.").warn.join()).toMatch(/not found in your record/);
    expect(check("I built a three-joint robot arm with an inverse kinematics controller.").warn).toHaveLength(0);
  });
  it("a reversed finding is pointed out", () => {
    expect(check("Your study showed sparse attention improved accuracy on long documents.").warn.join()).toMatch(/opposite/);
    expect(check("Your study found sparse attention did not improve accuracy on long documents.").warn).toHaveLength(0);
  });
  it("a number about their work must be in the sources; the ask's '15 minutes' is not a claim", () => {
    expect(check("Your 2023 paper used 40 datasets.").warn.join()).toMatch(/40/);
    expect(check("Your 2023 paper used 12 datasets.").warn).toHaveLength(0);
    expect(check("Would you have 15 minutes for a call next week? Thanks!").fail.concat(check("Would you have 15 minutes for a call next week?").warn)).toHaveLength(0);
  });
  it("in draft validation the check fails the draft, and is skipped for a reply the user wrote", () => {
    const base = { to: "a@uni.example", subject: "Robots", verifiedEmails: ["a@uni.example"], requiredAttachmentCount: 0, attachedCount: 0, attachmentProblems: [], referenceTitles: [], knownAboutUser: me, researchSources: src };
    const v = validateDraftContent({ ...base, kind: "initial", body: "Dear Professor Doe, I have a 3.9 GPA in computer science and I built a three-joint robot arm. I would love to hear about openings in your lab this summer. ".repeat(2) });
    expect(v.checks.find((c) => c.name === "Facts in the email")?.status).toBe("fail");
    expect(v.passed).toBe(false);
    const r = validateDraftContent({ ...base, kind: "reply", body: "Thanks! My GPA is 3.9, happy to share more." });
    expect(r.checks.find((c) => c.name === "Facts in the email")).toBeUndefined();
  });
});

describe("P0-5 Yes on a question Atlas asked by itself (after a rejection) still works", () => {
  it("runs on the project the question was about", async () => {
    const { proposeFromRejection } = await import("../src/workflow/learn");
    const proj = await createProjectFromBrief(sql, ws, user, "email professors about rocks");
    await clearJobs();
    const clean: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: proj, contactId: null, kind: "initial", to: "rocks@uni.example", subject: "Hi", body: "A short note. ".repeat(10), attachments: [], validation: clean, generatedBy: "ai" });
    expect(await proposeFromRejection(sql, ws, draftId, "far too formal for geologists")).toBe(true);
    const [a] = await sql`select id from assistant_actions where project_id = ${proj} and status = 'proposed'`;
    expect((await resolveAssistantAction(sql, ws, user, a.id, true))?.status).toBe("done");
    expect((await sql`select 1 from profile_facts where project_id = ${proj} and value = 'far too formal for geologists'`).length).toBe(1);
  });
});

describe("P1 the Home box sends one-off requests to Ask Atlas, not into a new project", () => {
  it("routes by what is asked", async () => {
    const { routeRequest } = await import("../src/domain/route");
    for (const t of ["find 20 profs like before doing llm training n be hella nice attach my latest resume and start", "summer internships in robotics with deadlines",
      "compare apartments near campus and check weekly for price changes", "companies that might need our product, and what problems they have", "find investors for seed fintech", "what do small clinics say about appointment software", "email profs at ucsd doing robotics"]) {
      expect([t, routeRequest(t)]).toEqual([t, "project"]);
    }
    for (const t of ["what did Ada say about the call?", "write a thank you note to Professor Lee for the meeting", "remember i like short emails",
      "remind me next friday to follow up with Dana", "make it shorter", "who replied this week?", "reply to her and say tuesday works",
      "email my ta sam.rivera@example.edu a thank you", "send her a quick note saying i'll be late", "write my prof asking for a 2 day extension"]) {
      expect([t, routeRequest(t)]).toEqual([t, "ask"]);
    }
    // Atlas 2: browser work goes to Tasks; anything about emailing people never does.
    const { routeTask } = await import("../src/domain/route");
    expect(routeTask("fill out this internship application with my details https://jobs.example.com/apply/42.")).toEqual({ link: "https://jobs.example.com/apply/42" });
    for (const t of ["complete the vendor registration form for my company", "download the March invoice from the billing portal", "update the CRM record for Dana Lee with her new phone", "apply to this job online"]) expect([t, routeTask(t)]).toEqual([t, { link: "" }]);
    for (const t of ["find 20 profs like before and attach my resume", "email profs at ucsd doing robotics", "what did Ada say about the call?", "remember i like short emails", "apply what you learned to the next email", "summer internships in robotics with deadlines"]) expect([t, routeTask(t)]).toEqual([t, null]);
  });
});

describe("P1 reminders about anything, not only a person", () => {
  // The database's "today" is the local day, so the test's must be too (the UTC day is already tomorrow in the evening).
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("en-CA");
  it("'remind me to …' in Ask Atlas saves one; it shows when due; Done on a weekly one brings it back a week later", async () => {
    const { dueReminders, completeReminder, snoozeReminder, upcomingReminders } = await import("../src/domain/reminders");
    const id = await postAssistantMessage(sql, ws, `remind me to check the refund status on ${day(0)} every week`, {});
    await clearJobs();
    await answerAssistant(sql, ws, id);
    const [a] = await sql`select status, result from assistant_actions where source_message_id = ${id}`;
    expect(a.status).toBe("done");
    let due = await dueReminders(sql, ws);
    const r = due.find((x) => x.text === "check the refund status")!;
    expect(r).toMatchObject({ due_on: day(0), repeat: "weekly" });
    // asking twice doesn't make two
    const again = await postAssistantMessage(sql, ws, `remind me to check the refund status on ${day(0)} every week`, {});
    await clearJobs();
    await answerAssistant(sql, ws, again);
    expect((await dueReminders(sql, ws)).filter((x) => x.text === "check the refund status")).toHaveLength(1);
    await completeReminder(sql, ws, r.id);
    due = await dueReminders(sql, ws);
    expect(due.find((x) => x.text === "check the refund status")).toBeUndefined();
    expect((await upcomingReminders(sql, ws)).find((x) => x.text === "check the refund status")?.due_on).toBe(day(7));
    // snooze moves it
    const one = (await upcomingReminders(sql, ws)).find((x) => x.text === "check the refund status")!;
    await snoozeReminder(sql, ws, one.id, day(9));
    expect((await upcomingReminders(sql, ws)).find((x) => x.id === one.id)?.due_on).toBe(day(9));
  });
  it("a date it can't read is refused, never guessed", async () => {
    const { addReminder } = await import("../src/domain/reminders");
    await expect(addReminder(sql, ws, { text: "x", dueOn: "next friday" })).rejects.toThrow(/date/);
  });
});

describe("P1 Home says what happened while you were away", () => {
  it("first visit: nothing to compare; a later visit counts what came in since; a refresh doesn't empty it", async () => {
    const { homeDigest } = await import("../src/domain/stats");
    const t0 = new Date(Date.now() - 3 * 3_600_000);
    await sql`update workspaces set home_seen_at = null, digest_from = null where id = ${ws}`;
    expect((await homeDigest(sql, ws, t0)).since).toBeNull();
    const p = await createProjectFromBrief(sql, ws, user, "find battery recycling research");
    await clearJobs();
    await sql`insert into research_items (workspace_id, project_id, kind, title, data) values (${ws}, ${p}, 'opportunity', 'New thing', '{}'::jsonb)`;
    const d = await homeDigest(sql, ws);
    expect(d.since?.getTime()).toBe(t0.getTime());
    expect(d.results).toBeGreaterThanOrEqual(1);
    const again = await homeDigest(sql, ws); // a refresh a moment later
    expect(again.since?.getTime()).toBe(t0.getTime());
    expect(again.results).toBe(d.results);
  });
});

describe("finding 20: 'actually focus more on X' changes the project, it isn't only a note", () => {
  it("replaces the focus (no old and new side by side), says what it was, and the never-mention applies to this project", async () => {
    const p = await createProjectFromBrief(sql, ws, user, "email 10 professors doing llm training");
    await clearJobs();
    await sql`update projects set targets = targets || '{"focus":"llm training"}'::jsonb where id = ${p}`;
    const id = await postAssistantMessage(sql, ws, "actually focus more on optimization and dont mention my gpa", { projectId: p });
    await clearJobs();
    await answerAssistant(sql, ws, id);
    const acts = await sql`select type, status, result from assistant_actions where source_message_id = ${id} order by seq`;
    expect(acts.map((a) => [a.type, a.status])).toEqual([["change_focus", "done"], ["never_mention", "done"]]);
    expect(acts[0].result).toMatch(/Now looking for: optimization \(was: llm training\)/);
    const proj = await getProject(sql, ws, p);
    expect(proj.targets.focus).toBe("optimization");
    const rules = await sql`select kind, value, project_id from profile_facts where workspace_id = ${ws} and kind = 'exclusion' and value ilike '%gpa%' and project_id = ${p}`;
    expect(rules).toHaveLength(1);
    // the research prompt now carries the new focus only
    const ctx = await assembleContext(sql, ws, p);
    expect(JSON.stringify(ctx)).toContain("focus: optimization");
    expect(JSON.stringify(ctx)).not.toContain("focus: llm training");
  });
});

describe("finding 19: 'like the X one before' finds it far back and brings its files, never a private one", () => {
  it("an old project ten places back is found; its attachment comes along and is said in the plan; its private file doesn't", async () => {
    const { createProject } = await import("../src/domain/projects");
    const old = await createProject(sql, ws, user, { title: "Battery recycling professors", objective: "email battery recycling labs", master_prompt: "x", execution_config: { provider: "simulated" } as never });
    const cv = await uploadDocument(sql, { workspaceId: ws, filename: "cv-battery.txt", data: Buffer.from("cv"), category: "other" });
    const secret = await uploadDocument(sql, { workspaceId: ws, filename: "grades.txt", data: Buffer.from("grades") });
    await setProjectDocuments(sql, ws, old, [{ documentId: cv.documentId, usage: "required_attachment" }, { documentId: secret.documentId, usage: "context" }]);
    await setDocumentPrivate(sql, ws, secret.documentId, true);
    await sql`update projects set last_activity_at = now() - interval '300 days', created_at = now() - interval '300 days' where id = ${old}`;
    for (let i = 0; i < 10; i++) await createProject(sql, ws, user, { title: `Newer ${i}`, master_prompt: "x", execution_config: { provider: "simulated" } as never });
    const id = await createProjectFromBrief(sql, ws, user, "email 10 more profs like the battery one before");
    await clearJobs();
    await interpretProject(sql, ws, id, { provider: new SimulatedProvider() });
    const p = await getProject(sql, ws, id);
    const u = readUnderstanding(p)!;
    expect(u.based_on?.id).toBe(old);
    const docs = await sql`select document_id, usage from project_documents where project_id = ${id}`;
    expect(docs.find((d) => d.document_id === cv.documentId)?.usage).toBe("required_attachment");
    expect(docs.find((d) => d.document_id === secret.documentId)).toBeUndefined();
    expect(u.assumptions.join(" ")).toContain("Attaching cv-battery.txt, like in “Battery recycling professors”");
    await clearJobs();
  });
});

describe("B01 who the emails are for, how the user knows them, and a softer ask", () => {
  it("are read from the request, kept on the project, and an edit by the owner is never overwritten", async () => {
    const { updateProject } = await import("../src/domain/projects");
    const p = await createProjectFromBrief(sql, ws, user, "email robotics profs about undergrad research, if there's no opening ask for advice on how to prepare");
    await clearJobs();
    let proj = await getProject(sql, ws, p);
    expect(proj.email_config.soft_ask).toBe("advice on how to prepare"); // from the words, before any model reads it
    await interpretProject(sql, ws, p);
    proj = await getProject(sql, ws, p);
    expect(proj.email_config).toMatchObject({ audience: "professors (simulated)", soft_ask: "advice on how to prepare", purpose: "research_position" });
    // The owner changes who it's for; reading the request again keeps their words.
    await updateProject(sql, ws, p, { email_config: { ...proj.email_config, audience: "robotics professors at state schools", relationship: "met_before" } });
    await clearJobs();
    await interpretProject(sql, ws, p);
    proj = await getProject(sql, ws, p);
    expect(proj.email_config).toMatchObject({ audience: "robotics professors at state schools", relationship: "met_before", soft_ask: "advice on how to prepare" });
  });
  it("an older project without these settings still reads fine", async () => {
    const { EmailConfigSchema } = await import("../src/domain/projects");
    expect(EmailConfigSchema.parse({ tone: "warm" })).toMatchObject({ audience: "", relationship: "", desired_result: "", soft_ask: "" });
    expect(EmailConfigSchema.parse({ relationship: "nonsense" }).relationship).toBe("");
  });
});

describe("F13 Ask Atlas: Stop, and what 'Looking at' names", () => {
  const memories = (text: string) => sql`select 1 from profile_facts where workspace_id = ${ws} and value ilike ${"%" + text + "%"}`;
  it("Stop before the answer: the queued job is cancelled, nothing is done, and Ask again works", async () => {
    const { stopAssistantMessage } = await import("../src/workflow/assistant");
    const id = await postAssistantMessage(sql, ws, "remember that I like genmaicha");
    expect(await stopAssistantMessage(sql, ws, id)).toBe(true);
    expect((await sql`select status from workflow_jobs where payload->>'messageId' = ${id}`).map((j) => j.status)).toEqual(["cancelled"]);
    await answerAssistant(sql, ws, id, { provider: new SimulatedProvider() }); // a worker that picks it up anyway does nothing
    expect((await memories("genmaicha")).length).toBe(0);
    const [m] = await sql`select status, context ? 'stopped' as stopped from agent_messages where id = ${id}`;
    expect(m).toMatchObject({ status: "failed", stopped: true });
    // a later question doesn't see the stopped one as something still to answer
    const later = await postAssistantMessage(sql, ws, "what needs me today?");
    await clearJobs();
    const thread = await (await import("../src/workflow/assistant")).assistantThread(sql, ws, null);
    expect(thread.find((x) => x.id === id)?.stopped).toBe(true);
    expect(thread.find((x) => x.id === later)?.stopped).toBe(false);
    // Ask again: the mark goes, and the answer runs
    await sql`update agent_messages set status = 'new', context = context - 'stopped' where id = ${id}`;
    await answerAssistant(sql, ws, id, { provider: new SimulatedProvider() });
    expect((await memories("genmaicha")).length).toBe(1);
  });

  it("Stop while the model is thinking: its reply is thrown away and none of its actions run", async () => {
    const { stopAssistantMessage } = await import("../src/workflow/assistant");
    const id = await postAssistantMessage(sql, ws, "remember that I like hojicha");
    await clearJobs();
    const sim = new SimulatedProvider();
    const slow = new Proxy(sim, {
      get(t, k) {
        const v = Reflect.get(t, k);
        // The user presses Stop while the model is answering.
        return k === "execute" ? async (...a: unknown[]) => { expect(await stopAssistantMessage(sql, ws, id)).toBe(true); return (v as (...x: unknown[]) => unknown).apply(t, a); } : typeof v === "function" ? v.bind(t) : v;
      },
    }) as unknown as AIProvider;
    await answerAssistant(sql, ws, id, { provider: slow });
    expect((await memories("hojicha")).length).toBe(0);
    expect((await sql`select 1 from agent_messages where context->>'reply_to' = ${id}`).length).toBe(0);
    expect((await sql`select status from agent_messages where id = ${id}`)[0].status).toBe("failed");
  });

  it("Stop after Atlas answered changes nothing", async () => {
    const { stopAssistantMessage } = await import("../src/workflow/assistant");
    const id = await postAssistantMessage(sql, ws, "remember that I like sencha");
    await clearJobs();
    await answerAssistant(sql, ws, id, { provider: new SimulatedProvider() });
    expect(await stopAssistantMessage(sql, ws, id)).toBe(false);
    expect((await memories("sencha")).length).toBe(1);
  });

  it("names the exact email and version, the person, or the conversation", async () => {
    const { describeContext } = await import("../src/workflow/assistant");
    const p = await createProjectFromBrief(sql, ws, user, "email robotics profs about f13");
    await clearJobs();
    const { contactId } = await upsertContact(sql, ws, { fullName: "Rae Fictional", organization: "Fictional University", email: "rae@fictional.test", emailVerified: true } as never);
    await linkProjectContact(sql, p, contactId, { status: "qualified" });
    const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: p, contactId, kind: "initial", to: "rae@fictional.test", subject: "Hello", body: "A fictional body.", attachments: [], validation: ok, generatedBy: "ai" });
    await addDraftVersion(sql, ws, draftId, { subject: "Hello", body: "A fictional body, edited.", generatedBy: "user", validation: ok });
    expect(await describeContext(sql, ws, { draftId })).toBe("Email to Rae Fictional, version 2");
    expect(await describeContext(sql, ws, { contactId })).toBe("Rae Fictional");
    expect(await describeContext(sql, ws, {})).toBeNull();
    expect(await describeContext(sql, ws, { draftId: "00000000-0000-0000-0000-000000000000" })).toBeNull();
  });
});

describe("changing an email's attachments", () => {
  it("makes a new version carrying exactly the chosen files, with a new hash, needing approval again; another workspace's file is refused", async () => {
    const p = await createProjectFromBrief(sql, ws, user, "email robotics profs about attachments");
    await clearJobs();
    const { contactId } = await upsertContact(sql, ws, { fullName: "Ari Fictional", organization: "Fictional University", email: "ari@fictional.test", emailVerified: true } as never);
    await linkProjectContact(sql, p, contactId, { status: "qualified" });
    const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: p, contactId, kind: "initial", to: "ari@fictional.test", subject: "Hello", body: "A fictional body.", attachments: [], validation: ok, generatedBy: "ai" });
    const doc = await uploadDocument(sql, { workspaceId: ws, filename: "portfolio.txt", data: Buffer.from("a fictional portfolio") });
    const [dv] = await sql`select id from document_versions where document_id = ${doc.documentId}`;
    const before = (await sql`select content_hash from draft_versions where draft_id = ${draftId} and version = 1`)[0].content_hash;
    const v = await addDraftVersion(sql, ws, draftId, { subject: "Hello", body: "A fictional body.", generatedBy: "user", validation: ok, baseVersion: 1, attachmentVersionIds: [dv.id] });
    expect(v).toBe(2);
    const [nv] = await sql`select id, content_hash from draft_versions where draft_id = ${draftId} and version = 2`;
    expect(nv.content_hash).not.toBe(before);
    expect((await sql`select filename from draft_attachments where draft_version_id = ${nv.id}`).map((a) => a.filename)).toEqual(["portfolio.txt"]);
    expect((await sql`select status from email_drafts where id = ${draftId}`)[0].status).toBe("pending_approval");
    // A file from someone else's workspace can't be attached, and nothing is saved.
    const [otherWs] = await sql`insert into workspaces (name) values ('Someone else') returning id`;
    const theirs = await uploadDocument(sql, { workspaceId: otherWs.id, filename: "theirs.txt", data: Buffer.from("not yours") });
    const [tv] = await sql`select id from document_versions where document_id = ${theirs.documentId}`;
    await expect(addDraftVersion(sql, ws, draftId, { subject: "Hello", body: "A fictional body.", generatedBy: "user", validation: ok, baseVersion: 2, attachmentVersionIds: [tv.id] })).rejects.toThrow(/isn't in your Library/);
    expect((await sql`select current_version from email_drafts where id = ${draftId}`)[0].current_version).toBe(2);
  });
});
