import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import { createProject } from "../src/domain/projects";
import { upsertContact } from "../src/domain/contacts";
import { createDraft, type Validation } from "../src/domain/drafts";
import { inFilter, personStage, type StageInput } from "../src/domain/stage";
import { trackerRows, toCsv } from "../src/domain/tracker";

// F08: one person, one stage, decided in one place; the list, filters, counts and exports agree.
const base: StageInput = {
  outreach_status: "qualified", email: "a@uni.example", email_verified: true, draft_status: null, sent_date: null, response_status: null,
  follow_up_date: null, open_draft_kind: null, open_draft_status: null,
};
const at = (o: Partial<StageInput>) => personStage({ ...base, ...o }, new Date("2026-12-08T12:00:00Z"));

describe("personStage", () => {
  it("tells a ready email from one that failed a check, and says which check", () => {
    expect(at({ draft_status: "pending_approval", draft_passed: true })).toMatchObject({ stage: "ready", label: "Needs your OK", tone: "accent" });
    const fix = at({ draft_status: "pending_approval", draft_passed: false, draft_problems: "Facts in the email" });
    expect(fix).toMatchObject({ stage: "needs_fixing", label: "Needs fixing", reason: "Failed: Facts in the email", next: "Fix the email, then approve it" });
    expect(fix.flags.needsFixing).toBe(true);
  });

  it("approved, sending, failed and unsure sends are each their own stage, and all need the owner or are in flight", () => {
    expect(at({ draft_status: "approved" }).stage).toBe("approved");
    expect(at({ draft_status: "queued" }).stage).toBe("sending"); // was shown as the contact's raw status before
    expect(at({ draft_status: "failed" }).stage).toBe("send_problem");
    expect(at({ draft_status: "uncertain" }).label).toBe("Checking the send");
    for (const s of ["approved", "queued", "failed", "uncertain", "pending_approval"]) expect(inFilter(at({ draft_status: s }), "review")).toBe(true);
  });

  it("after sending: waiting, follow-up due, replied, declined, bounced; and all of them count as sent", () => {
    const sent = { draft_status: "sent", sent_date: "2026-11-20" };
    expect(at(sent).stage).toBe("waiting");
    expect(at({ ...sent, follow_up_date: "2026-12-01" }).stage).toBe("follow_up_due");
    expect(at({ ...sent, follow_up_date: "2026-12-20" }).stage).toBe("waiting");
    expect(at({ ...sent, response_status: "meeting_invitation" })).toMatchObject({ stage: "replied", label: "Replied: wants to meet" });
    expect(at({ ...sent, response_status: "automatic_response" }).stage).toBe("waiting"); // an out-of-office note is not a reply
    expect(at({ ...sent, response_status: "rejection" }).stage).toBe("declined");
    expect(at({ ...sent, response_status: "delivery_failure" }).stage).toBe("bounced");
    for (const r of [null, "meeting_invitation", "rejection", "delivery_failure"]) expect(inFilter(at({ ...sent, response_status: r }), "sent")).toBe(true);
    expect(inFilter(at({ draft_status: "approved" }), "sent")).toBe(false);
  });

  it("a follow-up or reply in play comes before what happened with the first email", () => {
    const s = at({ draft_status: "sent", sent_date: "2026-11-20", open_draft_kind: "follow_up", open_draft_status: "pending_approval", open_draft_passed: false, open_draft_problems: "Length" });
    expect(s).toMatchObject({ stage: "needs_fixing", label: "Follow-up needs fixing", reason: "Failed: Length" });
    expect(at({ draft_status: "sent", sent_date: "2026-11-20", open_draft_kind: "reply", open_draft_status: "approved" }).label).toBe("Reply ready to send");
  });

  it("before any email: found, good match, no published address, already in touch, left out", () => {
    expect(at({ outreach_status: "discovered" }).stage).toBe("found");
    expect(at({}).stage).toBe("good_match");
    expect(at({ email: null, email_verified: null })).toMatchObject({ stage: "no_address", next: "Add it if you know it" });
    expect(at({ outreach_status: "existing_relationship" }).stage).toBe("already_in_touch");
    expect(at({ outreach_status: "skipped" }).stage).toBe("not_a_fit");
    expect(at({ draft_status: "rejected" }).label).toBe("You turned the email down");
    for (const o of ["discovered", "qualified", "existing_relationship", "skipped"]) expect(inFilter(at({ outreach_status: o }), "not_contacted")).toBe(true);
  });

  it("every stage lands in exactly one of the main filters", () => {
    const cases: Partial<StageInput>[] = [{ outreach_status: "discovered" }, {}, { email: null }, { outreach_status: "existing_relationship" }, { draft_status: "rejected" },
      { draft_status: "pending_approval", draft_passed: true }, { draft_status: "pending_approval", draft_passed: false }, { draft_status: "approved" }, { draft_status: "queued" },
      { draft_status: "failed" }, { draft_status: "sent", sent_date: "2026-11-20" }, { draft_status: "sent", sent_date: "2026-11-20", follow_up_date: "2026-12-01" },
      { draft_status: "sent", sent_date: "2026-11-20", response_status: "question" }, { draft_status: "sent", sent_date: "2026-11-20", response_status: "rejection" },
      { draft_status: "sent", sent_date: "2026-11-20", response_status: "delivery_failure" }];
    for (const c of cases) {
      const s = at(c);
      expect(["review", "waiting", "replied", "followup", "declined", "bounced", "not_contacted"].filter((f) => inFilter(s, f)), JSON.stringify(c)).toHaveLength(1);
    }
  });
});

describe("the tracker carries the stage", () => {
  let sql: Sql;
  let ws: string;
  beforeAll(async () => {
    sql = await freshDb();
    ({ workspaceId: ws } = await createOwner(sql, { email: "stage@example.com", password: "correct horse battery", name: "Stage" }));
  });
  afterAll(async () => sql?.end());

  it("an email that failed a check reads as needs fixing in the list and in the export", async () => {
    const user = (await sql`select id from users limit 1`)[0].id;
    const p = await createProject(sql, ws, user, { title: "Stage", master_prompt: "fictional" });
    const failing: Validation = { passed: false, validated_at: new Date().toISOString(), checks: [
      { name: "Subject", status: "pass", detail: "ok" }, { name: "Facts in the email", status: "fail", detail: "12 is not in your record" }, { name: "Length", status: "warn", detail: "long" }] };
    const people: string[] = [];
    for (const [i, name] of ["Ana Fictional", "Ben Fictional", "Cy Fictional"].entries()) {
      const { contactId } = await upsertContact(sql, ws, { fullName: name, organization: "Fictional University", email: i === 2 ? undefined : `p${i}@fictional.test`, emailVerified: true } as never);
      await sql`insert into project_contacts (project_id, contact_id, status) values (${p}, ${contactId}, 'qualified')`;
      people.push(contactId);
    }
    await createDraft(sql, { workspaceId: ws, projectId: p, contactId: people[0], kind: "initial", to: "p0@fictional.test", subject: "Hello", body: "A fictional body.", attachments: [], validation: failing, generatedBy: "ai" });
    const rows = await trackerRows(sql, ws, p);
    const ana = rows.find((r) => r.contact_id === people[0])!;
    expect(ana).toMatchObject({ draft_passed: false, draft_problems: "Facts in the email", stage: "Needs fixing" });
    expect(rows.find((r) => r.contact_id === people[1])!.where.stage).toBe("good_match");
    expect(rows.find((r) => r.contact_id === people[2])!.where.stage).toBe("no_address");
    const csv = toCsv(rows as never);
    expect(csv.split("\r\n")[0]).toContain("Where it stands");
    expect(csv).toContain("Needs fixing");
    expect(csv).toContain("No published address");
  });
});
