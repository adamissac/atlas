// P0-10 (NEXT_PRODUCT_AUDIT.md): follow-ups belong to the mailbox and thread the first email went out from.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { linkProjectContact, upsertContact } from "../src/domain/contacts";
import { approveDraft, createDraft, type Validation } from "../src/domain/drafts";
import { processOutbox, requestSend } from "../src/domain/outbox";
import { createProject } from "../src/domain/projects";
import { connectSimulatedAccount } from "../src/email/accounts";
import { simulatedMailbox } from "../src/email/simulated";
import { syncAccount } from "../src/email/sync";
import { SimulatedProvider } from "../src/ai/simulated";
import { scanFollowUps } from "../src/workflow/handlers";
import { freshDb } from "./helpers";

let sql: Sql;
let ws: string;
let user: string;
const A = "first@simulated.test";
const B = "second@simulated.test";
let accA: string;
let accB: string;
const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
let n = 0;
const deps = { provider: new SimulatedProvider() };

/** Sends a first email from `account` and makes its follow-up due. */
async function sentFrom(account: string, to = `prof${++n}@uni.example`) {
  const p = await createProject(sql, ws, user, { title: `P${n}`, master_prompt: "x", email_config: { account_id: account, follow_up_days: 7, daily_send_limit: 50 } as never, execution_config: { provider: "simulated" } as never });
  const { contactId } = await upsertContact(sql, ws, { fullName: `Prof ${n}`, email: to });
  await linkProjectContact(sql, p, contactId, {});
  const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: p, contactId, kind: "initial", to, subject: `Question ${n}`, body: "Hello, I read your recent paper and have a question about it. ".repeat(4), attachments: [], validation: ok, generatedBy: "user" });
  const [d] = await sql`select current_version from email_drafts where id = ${draftId}`;
  await approveDraft(sql, ws, user, draftId, d.current_version);
  expect(await processOutbox(sql, await requestSend(sql, ws, user, draftId, account))).toBe("succeeded");
  await syncAccount(sql, ws, account);
  await sql`update follow_up_tasks set due_at = now() - interval '1 day' where original_draft_id = ${draftId}`;
  return { project: p, contactId, draftId, to };
}
const task = async (draftId: string) => (await sql`select status, cancel_reason from follow_up_tasks where original_draft_id = ${draftId}`)[0];
const followUp = async (draftId: string) => (await sql`select f.* from email_drafts f join email_drafts o on o.id = ${draftId}
  where f.kind = 'follow_up' and f.recipient_email_normalized = o.recipient_email_normalized`)[0];

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Owner" }));
  accA = await connectSimulatedAccount(sql, ws, A);
  accB = await connectSimulatedAccount(sql, ws, B);
});
afterAll(async () => sql?.end());

describe("P0-10 follow-ups use the right mailbox and thread", () => {
  it("a follow-up goes in the thread of the mailbox the first email left from", async () => {
    const s = await sentFrom(accB);
    await scanFollowUps(sql, ws, deps);
    expect((await task(s.draftId)).status).toBe("drafted");
    const f = await followUp(s.draftId);
    const [t] = await sql`select account_id from email_threads where id = ${f.reply_to_thread_id}`;
    expect(t.account_id).toBe(accB);
  });

  it("a signed-out mailbox is not taken as 'no reply': that follow-up waits and says why; others go ahead", async () => {
    const waiting = await sentFrom(accA);
    const other = await sentFrom(accB);
    await sql`update email_accounts set status = 'reauth_required' where id = ${accA}`;
    await scanFollowUps(sql, ws, deps);
    await sql`update email_accounts set status = 'connected' where id = ${accA}`;
    expect((await task(waiting.draftId)).status).toBe("pending");
    expect(await followUp(waiting.draftId)).toBeUndefined();
    const [pc] = await sql`select next_action from project_contacts where project_id = ${waiting.project} and contact_id = ${waiting.contactId}`;
    expect(pc.next_action).toMatch(/needs reconnecting/);
    expect((await task(other.draftId)).status).toBe("drafted");
  });

  it("a reply that started a new thread still calls the follow-up off", async () => {
    const s = await sentFrom(accA);
    simulatedMailbox(A).receive({ from: s.to, fromName: "Prof", subject: "about your note", body: "Thanks, happy to talk next week." });
    await scanFollowUps(sql, ws, deps);
    expect(await task(s.draftId)).toMatchObject({ status: "cancelled", cancel_reason: "Reply received" });
  });

  it("they reply after the follow-up was written: it is not sent", async () => {
    const s = await sentFrom(accA);
    await scanFollowUps(sql, ws, deps);
    const f = await followUp(s.draftId);
    const [v] = await sql`select current_version from email_drafts where id = ${f.id}`;
    await approveDraft(sql, ws, user, f.id, v.current_version);
    const [sent] = await sql`select provider_thread_id from sent_messages where draft_id = ${s.draftId}`;
    simulatedMailbox(A).receive({ from: s.to, fromName: "Prof", subject: "Re: question", body: "Yes, let's talk.", threadId: sent.provider_thread_id });
    await syncAccount(sql, ws, accA);
    const outbox = await requestSend(sql, ws, user, f.id, accA).catch((e) => e as Error);
    if (typeof outbox === "string") expect(await processOutbox(sql, outbox)).not.toBe("succeeded");
    expect([...simulatedMailbox(A).messages.values()].filter((m) => m.to[0] === s.to && m.labels.includes("SENT"))).toHaveLength(1);
  });
});

describe("finding 24: a reply that waits on you is counted, filed under a project or not", () => {
  it("waits until answered or marked done; an auto-reply never waits; a new message after Done waits again", async () => {
    const { repliesWaiting, markThreadDone } = await import("../src/domain/stats");
    const before = await repliesWaiting(sql, ws);
    const s = await sentFrom(accA);
    const [sent] = await sql`select provider_thread_id from sent_messages where draft_id = ${s.draftId}`;
    simulatedMailbox(A).receive({ from: s.to, fromName: "Prof", subject: "Automatic reply: q", body: "I am out of the office until Monday.", threadId: sent.provider_thread_id });
    await syncAccount(sql, ws, accA);
    expect(await repliesWaiting(sql, ws)).toBe(before);
    simulatedMailbox(A).receive({ from: s.to, fromName: "Prof", subject: "Re: q", body: "Sure, what times work for you?", threadId: sent.provider_thread_id });
    await syncAccount(sql, ws, accA);
    expect(await repliesWaiting(sql, ws)).toBe(before + 1);
    const [t] = await sql`select thread_id from email_messages where workspace_id = ${ws} and body_text like 'Sure, what times%'`;
    await markThreadDone(sql, ws, t.thread_id, true);
    expect(await repliesWaiting(sql, ws)).toBe(before);
    await new Promise((r) => setTimeout(r, 20));
    simulatedMailbox(A).receive({ from: s.to, fromName: "Prof", subject: "Re: q", body: "Also, could you send your CV?", threadId: sent.provider_thread_id });
    await syncAccount(sql, ws, accA);
    expect(await repliesWaiting(sql, ws)).toBe(before + 1);
  });
});
