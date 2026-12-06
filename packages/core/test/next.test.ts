// Regression tests for NEXT_PRODUCT_AUDIT.md (2026-12-06). Each describe names the finding it covers.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { getRequiredAttachments, uploadDocument } from "../src/domain/documents";
import { createProjectFromBrief, interpretProject, readUnderstanding, requestStart, wantsResumeAttached, wantsStart } from "../src/domain/interpret";
import { getProject } from "../src/domain/projects";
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
