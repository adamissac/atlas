import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import { createProject } from "../src/domain/projects";
import { upsertContact } from "../src/domain/contacts";
import { addDraftVersion, createDraft, getDraft, type Validation } from "../src/domain/drafts";
import { claimsUsed } from "../src/domain/quality";

// B06: an email records the evidence it actually rests on, and a rewrite or edit works it out again.
const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
const claims = [
  { id: "a", claim: "Leads the soft robotics lab building grippers for fragile produce", source_title: "Lab page" },
  { id: "b", claim: "Co-authored a paper on tactile sensing", source_title: "Learning Tactile Grasp Policies From Few Demonstrations" },
  { id: "c", claim: "Teaches the graduate course on optimal control", source_title: "Course page" },
  { id: "d", claim: "Professional email: dana@fictional.test", source_title: "Email source" },
];

describe("claimsUsed", () => {
  it("keeps the claims the email names or repeats, and the address it goes to", () => {
    const email = { to: "dana@fictional.test", subject: "Question about your grippers", body: "I read Learning Tactile Grasp Policies From Few Demonstrations and was curious how your soft robotics lab builds grippers for fragile produce." };
    expect(claimsUsed(email, claims).map((c) => c.id)).toEqual(["a", "b", "d"]);
  });
  it("drops what the email no longer says, and an address it does not go to", () => {
    expect(claimsUsed({ to: "other@fictional.test", subject: "Hello", body: "A short note about control theory." }, claims)).toEqual([]);
  });
});

describe("evidence on a draft", () => {
  let sql: Sql;
  let ws: string;
  beforeAll(async () => {
    sql = await freshDb();
    ({ workspaceId: ws } = await createOwner(sql, { email: "prov@example.com", password: "correct horse battery", name: "Prov" }));
  });
  afterAll(async () => sql?.end());

  it("a rewrite that drops a paper drops it from the evidence; the review shows only what this version rests on", async () => {
    const user = (await sql`select id from users limit 1`)[0].id;
    const p = await createProject(sql, ws, user, { title: "Prov", master_prompt: "fictional" });
    const { contactId } = await upsertContact(sql, ws, { fullName: "Dana Fictional", organization: "Fictional University", email: "dana@fictional.test", emailVerified: true } as never);
    const ids: Record<string, string> = {};
    for (const c of claims) {
      const [r] = await sql`insert into research_claims (workspace_id, project_id, contact_id, claim, source_url, source_title, evidence, confidence, verification_status)
        values (${ws}, ${p}, ${contactId}, ${c.claim}, ${"https://fictional.test/" + c.id}, ${c.source_title}, 'quoted', 1, 'verified') returning id`;
      ids[c.id] = r.id;
    }
    const body = "I read Learning Tactile Grasp Policies From Few Demonstrations. Could I ask one question about it?";
    const used = claimsUsed({ to: "dana@fictional.test", subject: "A question", body }, (await sql`select id, claim, source_title from research_claims where contact_id = ${contactId}`) as never);
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: p, contactId, kind: "initial", to: "dana@fictional.test", subject: "A question", body,
      attachments: [], validation: ok, generatedBy: "ai", supportingClaimIds: used.map((c: { id: string }) => c.id) });
    expect((await getDraft(sql, ws, draftId)).claims.map((c) => c.id).sort()).toEqual([ids.b, ids.d].sort());

    await addDraftVersion(sql, ws, draftId, { subject: "A question", body: "I saw your soft robotics lab builds grippers for fragile produce. Could I ask how?", generatedBy: "user", validation: ok });
    const after = await getDraft(sql, ws, draftId);
    expect(after.current.supporting_claim_ids.sort()).toEqual([ids.a, ids.d].sort()); // the paper is gone, the lab is in
    expect(after.claims.map((c) => c.claim)).not.toContain("Co-authored a paper on tactile sensing");
  });
});

describe("B05 numbers are checked where they are said", () => {
  const src = ["The lab has 3 buildings on the north campus.", "Their grasping paper evaluated 12 datasets of household objects."];
  it("a number about you must be in your record, even if the same number is somewhere in a paper", async () => {
    const { checkStatements } = await import("../src/domain/quality");
    const r = checkStatements("I have 12 years of robotics experience.", { aboutUser: ["Built a robot arm"], sources: src });
    expect(r.fail.join(" ")).toMatch(/12 is not in your record/);
  });
  it("a number about their work must come from a source sentence about the same thing", async () => {
    const { checkStatements } = await import("../src/domain/quality");
    expect(checkStatements("Your grasping paper evaluated 12 datasets of household objects.", { aboutUser: [], sources: src })).toEqual({ fail: [], warn: [] });
    const off = checkStatements("Your grasping paper used 3 robot hands.", { aboutUser: [], sources: src });
    expect(off.warn.join(" ")).toMatch(/3 is in the sources, but not where they say this/);
  });
  it("a passing check says what it checked, not that every claim is true", async () => {
    const { validateDraftContent } = await import("../src/domain/drafts");
    const v = validateDraftContent({ to: "a@uni.example", subject: "Grasping", verifiedEmails: ["a@uni.example"], requiredAttachmentCount: 0, attachedCount: 0, attachmentProblems: [], referenceTitles: [],
      knownAboutUser: ["Built a robot arm"], researchSources: src, kind: "initial", body: "Dear Professor Doe, your grasping paper evaluated 12 datasets of household objects. Could I ask how you chose them? ".repeat(3) });
    const facts = v.checks.find((c) => c.name === "Facts in the email")!;
    expect(facts.status).toBe("pass");
    expect(facts.detail).not.toMatch(/every/i);
    expect(facts.detail).toMatch(/read it once yourself/);
  });
  it("B05 a year about their work must come from a source sentence about the same thing", async () => {
    const { checkStatements } = await import("../src/domain/quality");
    const srcY = ["Their grasping paper appeared at ICRA in 2021.", "The lab moved to the new building in 2019."];
    expect(checkStatements("I enjoyed your 2021 grasping paper at ICRA.", { aboutUser: [], sources: srcY })).toEqual({ fail: [], warn: [] });
    expect(checkStatements("I enjoyed your 2019 grasping paper.", { aboutUser: [], sources: srcY }).warn.join(" ")).toMatch(/2019 is in the sources, but not for what this says/);
    // About the sender: in the record passes; only in the sources warns; nowhere fails as before.
    expect(checkStatements("I started college in 2023.", { aboutUser: ["Started college in 2023"], sources: srcY })).toEqual({ fail: [], warn: [] });
    expect(checkStatements("I started building robots in 2019.", { aboutUser: ["Built a robot arm"], sources: srcY }).warn.join(" ")).toMatch(/2019 is in the sources, not in your record/);
    expect(checkStatements("I started building robots in 2017.", { aboutUser: ["Built a robot arm"], sources: srcY }).fail.join(" ")).toMatch(/2017 is not in your record/);
  });
  it("B05 the same number in another unit warns; the same unit, or a plain count, passes", async () => {
    const { checkStatements } = await import("../src/domain/quality");
    const srcU = ["Their grasping method cut planning time by 40 ms on household objects.", "The grasping benchmark covered 12 datasets of household objects."];
    expect(checkStatements("Your grasping method cut planning time by 40 ms.", { aboutUser: [], sources: srcU })).toEqual({ fail: [], warn: [] });
    expect(checkStatements("Your grasping method cut planning time by 40%.", { aboutUser: [], sources: srcU }).warn.join(" ")).toMatch(/40 percent here, but the source has 40 ms/);
    expect(checkStatements("Your grasping benchmark covered 12 datasets of household objects.", { aboutUser: [], sources: srcU })).toEqual({ fail: [], warn: [] });
    expect(checkStatements("Your grasping benchmark improved household objects by 12x.", { aboutUser: [], sources: srcU }).warn.join(" ")).toMatch(/12 × here, but the source has a plain 12/);
  });
});
