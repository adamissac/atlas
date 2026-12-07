import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { linkProjectContact, upsertContact } from "../src/domain/contacts";
import { checkDuplicateOutreach } from "../src/domain/dedupe";
import { createDraft, type Validation } from "../src/domain/drafts";
import { createProject } from "../src/domain/projects";
import { connectSimulatedAccount } from "../src/email/accounts";
import { storeMessage } from "../src/email/sync";
import { SimulatedProvider } from "../src/ai/simulated";
import type { Verifier } from "../src/workflow/goal-loop";
import { handleJob } from "../src/workflow/handlers";
import { claimJob, completeJob } from "../src/workflow/queue";
import { freshDb } from "./helpers";

let sql: Sql;
let ws: string;
let account: string;
const ME = "me@simulated.test";
const at = new Date().toISOString();
const clean: Validation = { passed: true, checks: [{ name: "Recipient", status: "pass", detail: "ok" }, { name: "Tone", status: "pass", detail: "ok" }], validated_at: at };
let pageShows = true;
const verifier: Verifier = {
  person: async () => ({ status: "verified", detail: "ok" }), publication: async () => ({ status: "verified", detail: "ok" }),
  email: async () => (pageShows ? { status: "verified", detail: "Address found on example.org." } : { status: "unverified", detail: "Address NOT found on the cited page." }),
};

/** An initial email Atlas sent to this person, recorded as sent, in its own mail thread. */
let n = 0;
async function sentTo(project: string, name: string, email: string, validation = clean) {
  const { contactId } = await upsertContact(sql, ws, { fullName: name, email, organization: "Example University", emailVerified: true, profileUrl: "https://example.org/people/x" });
  await linkProjectContact(sql, project, contactId, { status: "sent" });
  const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: project, contactId, kind: "initial", to: email, subject: "Research question", body: "A short, specific note. ".repeat(8), attachments: [], validation, generatedBy: "ai" });
  await sql`update email_drafts set status = 'sent' where id = ${draftId}`;
  const thread = `bt${++n}`;
  await sql`insert into sent_messages (workspace_id, project_id, draft_id, contact_id, email_account_id, to_email_normalized, subject, provider_message_id, provider_thread_id, source, sent_at)
    values (${ws}, ${project}, ${draftId}, ${contactId}, ${account}, ${email}, 'Research question', ${`sm${n}`}, ${thread}, 'atlas', now() - interval '1 hour')`;
  return { draftId, contactId, thread };
}
async function bounce(thread: string, email: string) {
  await storeMessage(sql, ws, account, ME, {
    id: `bounce-${thread}`, threadId: thread, from: "mailer-daemon@googlemail.com", to: [ME], cc: [], subject: "Delivery Status Notification (Failure)",
    snippet: "Address not found", bodyText: `Address not found. Your message wasn't delivered to ${email} because the address couldn't be found.`,
    date: new Date(), labels: [], isDraft: false, isUnread: true, attachments: [],
  });
}
async function drain() {
  for (let i = 0; i < 20; i++) {
    const j = await claimJob(sql, "t", 60, ["bounce.rescue", "outbox.process"]);
    if (!j) break;
    if (j.type === "bounce.rescue") await handleJob(sql, j, { provider: new SimulatedProvider(), verifier });
    await completeJob(sql, j.id, "t");
  }
}
const project = (auto = false) => createProject(sql, ws, null, {
  title: `P${Math.random()}`, objective: "x", master_prompt: "x", email_config: { account_id: account, auto_send: auto } as never, execution_config: { provider: "simulated" } as never,
});

beforeAll(async () => {
  sql = await freshDb();
  ({ workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Test Student" }));
  account = await connectSimulatedAccount(sql, ws, ME);
});
afterAll(async () => sql?.end());

describe("an email that bounced", () => {
  it("finds another address on a page, checks it, and writes the same email again for approval", async () => {
    const p = await project();
    const { draftId, contactId, thread } = await sentTo(p, "Ada Lovelace", "ada@uni.example");
    await bounce(thread, "ada@uni.example");
    await bounce(thread, "ada@uni.example"); // the same report twice: still one try
    expect((await sql`select 1 from workflow_jobs where type = 'bounce.rescue'`).length).toBe(1);
    await drain();
    const [d] = await sql`select d.id, d.status, d.kind, v.to_email, v.body_text, v.validation from email_drafts d join draft_versions v on v.draft_id = d.id
      where d.contact_id = ${contactId} and d.id <> ${draftId}`;
    expect([d.status, d.kind, d.to_email]).toEqual(["pending_approval", "initial", "ada.new@uni.example"]);
    const [old] = await sql`select body_text from draft_versions where draft_id = ${draftId}`;
    expect(d.body_text).toBe(old.body_text);
    expect(d.validation.passed).toBe(true);
    expect(d.validation.checks.find((c: { name: string }) => c.name === "Tone")?.status).toBe("pass"); // the text checks carry over
    const [a] = await sql`select verified, source_url from contact_email_addresses where email_normalized = 'ada.new@uni.example'`;
    expect([a.verified, a.source_url]).toEqual([true, "https://example.org/people/new-address"]);
    const [note] = await sql`select title, body from notifications where kind = 'bounce' order by created_at desc limit 1`;
    expect([note.title, note.body]).toEqual(["Email to Ada Lovelace bounced", "Atlas found ada.new@uni.example. The email is ready for your OK."]);
    expect((await sql`select 1 from outbox_jobs where draft_id = ${d.id}`).length).toBe(0); // nothing sent without the switch
  });

  it("the bounced address stays blocked; the new one is not counted as a second email", async () => {
    expect((await checkDuplicateOutreach(sql, ws, "ada@uni.example")).blockers.join(" ")).toMatch(/bounced/);
    const other = await checkDuplicateOutreach(sql, ws, "ada.new@uni.example");
    expect(other.blockers.filter((b) => !/already pending approval/.test(b))).toEqual([]);
  });

  it("even with Send without asking on (paused), the new email waits for the owner", async () => {
    const p = await project(true);
    const { contactId, thread } = await sentTo(p, "Grace Hopper", "grace@navy.example");
    await bounce(thread, "grace@navy.example");
    await drain();
    const [d] = await sql`select status from email_drafts where contact_id = ${contactId} and recipient_email_normalized = 'grace.new@navy.example'`;
    expect(d.status).toBe("pending_approval");
  });

  it("an address the page does not show is never used", async () => {
    pageShows = false;
    const p = await project();
    const { contactId, thread } = await sentTo(p, "Alan Turing", "alan@kings.example");
    await bounce(thread, "alan@kings.example");
    await drain();
    pageShows = true;
    expect((await sql`select 1 from email_drafts where contact_id = ${contactId} and recipient_email_normalized <> 'alan@kings.example'`).length).toBe(0);
    const [pc] = await sql`select next_action from project_contacts where project_id = ${p} and contact_id = ${contactId}`;
    expect(pc.next_action).toBe("Email bounced. Atlas couldn't find another address on a public page.");
  });

  it("with nothing to find, it says so in one line", async () => {
    const p = await project();
    const { contactId, thread } = await sentTo(p, "Kurt Godel", "nofind@ias.example");
    await bounce(thread, "nofind@ias.example");
    await drain();
    const [pc] = await sql`select next_action from project_contacts where project_id = ${p} and contact_id = ${contactId}`;
    expect(pc.next_action).toBe("Email bounced. Atlas couldn't find another address on a public page.");
  });
});
