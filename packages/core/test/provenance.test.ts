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
