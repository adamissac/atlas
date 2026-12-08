import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { SimulatedProvider } from "../src/ai/simulated";
import { createOwner } from "../src/domain/auth";
import { createDraft, getDraft, type Validation } from "../src/domain/drafts";
import { keptParagraphs, restoreKept } from "../src/domain/keep";
import { addFact } from "../src/domain/profile";
import { connectSimulatedAccount } from "../src/email/accounts";
import { handleJob } from "../src/workflow/handlers";
import { claimJob, completeJob, enqueue } from "../src/workflow/queue";
import { freshDb } from "./helpers";

// "dont change the first paragraph": what the user said to leave alone stays word for word after a rewrite.
describe("which paragraphs a request keeps", () => {
  it("reads informal ways of saying it", () => {
    expect(keptParagraphs("dont change the first paragraph").indices).toEqual([0]);
    expect(keptParagraphs("make it nicer but don't touch the opening pls").indices).toEqual([0]);
    expect(keptParagraphs("keep the first paragraph but make the rest shorter").indices).toEqual([0]);
    expect(keptParagraphs("keep the ending as is, warmer middle").indices).toEqual([-1]);
    expect(keptParagraphs("do not rewrite the first two paragraphs").indices).toEqual([0, 1]);
    expect(keptParagraphs("leave the first and last paragraphs alone").indices.sort()).toEqual([-1, 0]);
    expect(keptParagraphs("only change the last paragraph")).toEqual({ indices: [], allBut: -1 });
  });
  it("is not fooled by asks to change something", () => {
    for (const s of ["make the ending nicer", "keep the ending short", "keep the paper discussion but make the ending nicer",
      "keep the question", "dont change the first paragraph much", "rewrite the first paragraph", "shorter pls"]) {
      expect(keptParagraphs(s).indices, s).toEqual([]);
      expect(keptParagraphs(s).allBut, s).toBeUndefined();
    }
  });
});

const BEFORE = "Dear Dr. Vale,\n\nYour paper on tide-pool robots asks how a gripper can stay shut in surf.\n\nI built a small arm for a class project.\n\nWould you be open to a short call?";

describe("putting kept paragraphs back", () => {
  it("puts back a kept paragraph the rewrite changed, when the layout is the same", () => {
    const after = "Dear Dr. Vale,\n\nYour work on robots is great!\n\nI built a small arm and loved it.\n\nWould you be open to a short call?";
    const r = restoreKept(BEFORE, after, { indices: [1] });
    expect(r.body.split("\n\n")[1]).toBe("Your paper on tide-pool robots asks how a gripper can stay shut in surf.");
    expect(r.body.split("\n\n")[2]).toBe("I built a small arm and loved it."); // the rest of the rewrite stays
    expect(r.check).toMatchObject({ status: "pass" });
    expect(r.check!.detail).toMatch(/put back/);
  });
  it("'only change the last paragraph' keeps every other one", () => {
    const after = "Hi Dr. Vale,\n\nChanged.\n\nAlso changed.\n\nCould we talk for fifteen minutes next week?";
    const r = restoreKept(BEFORE, after, { indices: [], allBut: -1 });
    expect(r.body).toBe(BEFORE.replace("Would you be open to a short call?", "Could we talk for fifteen minutes next week?"));
  });
  it("says so instead of splicing when the rewrite changed the layout", () => {
    const after = "Dear Dr. Vale, your work on robots is great. I built an arm.\n\nWould you be open to a short call?";
    const r = restoreKept(BEFORE, after, { indices: [1] });
    expect(r.body).toBe(after);
    expect(r.check).toMatchObject({ status: "warn" });
    expect(r.check!.detail).toMatch(/second paragraph/);
  });
  it("a kept paragraph that moved but is word for word passes; nothing asked, no check", () => {
    const after = "Dear Dr. Vale,\n\nYour paper on tide-pool robots asks how a gripper can stay shut in surf.\n\nWould you be open to a short call?";
    expect(restoreKept(BEFORE, after, { indices: [1] }).check).toMatchObject({ status: "pass" });
    expect(restoreKept(BEFORE, after, { indices: [] })).toEqual({ body: after });
  });
});

describe("a rewrite asked to keep the first paragraph", () => {
  let sql: Sql;
  let ws: string;
  let account: string;
  const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
  beforeAll(async () => {
    sql = await freshDb();
    ({ workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Jordan Lee" }));
    await addFact(sql, ws, { section: "education", label: "School", value: "Second-year student at Northfield University (fictional)" });
    account = await connectSimulatedAccount(sql, ws, "keep@simulated.test");
  });
  afterAll(async () => sql?.end());

  it("keeps it word for word even when the model rewrote it, and says so", async () => {
    const opening = "Thank you for the guest lecture on coral sensors last Tuesday; the part about drift was new to me.";
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: null, contactId: null, kind: "direct", to: "sam.rivera@example.edu", subject: "Thank you",
      body: `${opening}\n\nI would love to hear more about it some time.\n\nBest regards,\nJordan Lee`, attachments: [], validation: ok, generatedBy: "user", accountId: account });
    // A writer that ignores the instruction and rewrites everything, in the same layout.
    const writer = new SimulatedProvider();
    const output = { subject: "Thank you", body: "Thanks so much for the amazing lecture!\n\nIt would be wonderful to hear more about your sensors whenever suits you.\n\nBest regards,\nJordan Lee",
      personalization_points: [], profile_facts_used: [], rationale: "warmer" };
    writer.execute = async () => ({ output, rawText: JSON.stringify(output), sessionId: null, model: "simulated", usage: null, usageSource: "unavailable", toolCalls: 0, durationMs: 1 });
    await enqueue(sql, { workspaceId: ws, projectId: null, type: "draft.regenerate", payload: { draftId, instructions: "make it warmer but dont change the first paragraph", baseVersion: 1 } });
    const job = (await claimJob(sql, "t", 60, ["draft.regenerate"]))!;
    await handleJob(sql, job, { provider: writer });
    await completeJob(sql, job.id, "t");
    const d = await getDraft(sql, ws, draftId);
    expect(d.current.version).toBe(2);
    const paras = d.current.body_text.split("\n\n");
    expect(paras[0]).toBe(opening); // put back
    expect(paras[1]).toBe("It would be wonderful to hear more about your sensors whenever suits you."); // the asked-for change stays
    expect(d.current.body_text.match(/Jordan Lee/g)).toHaveLength(1);
    const check = (d.current.validation as Validation).checks.find((c) => c.name === "Kept as asked");
    expect(check).toMatchObject({ status: "pass" });
    expect(d.draft.status).toBe("pending_approval"); // a new version, waiting for an OK
  });
});
