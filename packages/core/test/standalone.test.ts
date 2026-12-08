import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { suppressEmail } from "../src/domain/contacts";
import { createDraft, getDraft, listDrafts, type Validation } from "../src/domain/drafts";
import { processOutbox, requestProviderDraft, requestSend } from "../src/domain/outbox";
import { addFact } from "../src/domain/profile";
import { connectSimulatedAccount } from "../src/email/accounts";
import { simulatedMailbox } from "../src/email/simulated";
import { storeMessage } from "../src/email/sync";
import type { AIProvider } from "../src/ai/types";
import { answerAssistant, postAssistantMessage, resolveAssistantAction, startFreshConversation } from "../src/workflow/assistant";
import { sendThisVersion } from "../src/workflow/follow";
import { handleJob } from "../src/workflow/handlers";
import { claimJob, completeJob } from "../src/workflow/queue";
import { freshDb } from "./helpers";

// Email outside any project (B15): a reply in a conversation no project owns, and a one-off email asked for in chat.
// Every rule a project email has still holds: exact-version approval, the outbox, the mailbox that owns the conversation,
// the do-not-contact list and the workspace-wide stop. Fictional people and the simulated mailbox only.
let sql: Sql;
let ws: string;
let user: string;
let account: string;
const ME = "standalone@simulated.test";
const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
let n = 0;

const ask = async (text: string, context: Parameters<typeof postAssistantMessage>[3] = {}, provider?: AIProvider) => {
  const id = await postAssistantMessage(sql, ws, text, context);
  await answerAssistant(sql, ws, id, provider ? { provider } : {});
  return id;
};
const lastAction = async () => (await sql`select * from assistant_actions where workspace_id = ${ws} order by created_at desc limit 1`)[0];
const draftFrom = (a: { link?: string | null }) => String(a.link ?? "").match(/draft=([0-9a-f-]{36})/)?.[1];
async function drain() {
  for (let i = 0; i < 30; i++) {
    const j = await claimJob(sql, "t", 60);
    if (!j) break;
    await handleJob(sql, j);
    await completeJob(sql, j.id, "t");
  }
}
/** A conversation that no project owns, with one message from them. */
async function looseThread(from: string, body: string) {
  const k = ++n;
  const [t] = await sql`insert into email_threads (workspace_id, account_id, provider_thread_id, subject, last_message_at)
    values (${ws}, ${account}, ${`loose-${k}`}, 'Quick question', now()) returning id`;
  await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, rfc_message_id, direction, from_email, from_name, to_emails, subject, body_text, sent_at)
    values (${ws}, ${account}, ${t.id}, ${`loose-m${k}`}, ${`<loose-${k}@example.test>`}, 'inbound', ${from}, 'Riley Park', ${[ME]}, 'Quick question', ${body}, now())`;
  return t.id as string;
}

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Jordan Lee" }));
  await addFact(sql, ws, { section: "education", label: "School", value: "Second-year student at Northfield University (fictional)" });
  account = await connectSimulatedAccount(sql, ws, ME);
});
afterAll(async () => sql?.end());

describe("a reply in a conversation no project owns", () => {
  it("is written from chat without a project, goes from that conversation's mailbox, and sends only after Send", async () => {
    const tid = await looseThread("riley.park@example.edu", "Hi Jordan, are you free Thursday afternoon for a short call?");
    await ask("reply saying thursday works", { threadId: tid });
    // Their message was in front of the model, so the reply is proposed and written on the user's yes.
    const p = await lastAction();
    expect([p.type, p.status]).toEqual(["draft_reply", "proposed"]);
    await resolveAssistantAction(sql, ws, user, p.id, true);
    const [a] = await sql`select * from assistant_actions where id = ${p.id}`;
    expect(a.status).toBe("done");
    const draftId = draftFrom(a)!;
    const d = await getDraft(sql, ws, draftId);
    expect(d.draft.project_id).toBeNull();
    expect(d.draft.kind).toBe("reply");
    expect(d.draft.account_id).toBe(account);
    expect(d.draft.status).toBe("pending_approval"); // written, not sent
    expect(d.current.body_text).toMatch(/Jordan Lee$/); // the profile's name signs it, once
    expect((d.current.validation as Validation).passed).toBe(true);
    expect((await sql`select 1 from projects where workspace_id = ${ws}`).length).toBe(0); // no project was made up for it

    // Nothing goes out without an approval of this exact version.
    await expect(requestSend(sql, ws, user, draftId, account)).rejects.toThrow(/Only approved/);
    await sendThisVersion(sql, ws, user, draftId, d.current.version, account);
    const [o] = await sql`select id from outbox_jobs where draft_id = ${draftId} and action = 'send'`;
    expect(await processOutbox(sql, o.id)).toBe("succeeded");
    const sent = [...simulatedMailbox(ME).messages.values()].filter((m) => m.to[0] === "riley.park@example.edu" && m.labels.includes("SENT"));
    expect(sent).toHaveLength(1);
    expect(sent[0].inReplyTo).toBe(`<loose-${n}@example.test>`); // threaded under their message
    const [s] = await sql`select project_id, source from sent_messages where draft_id = ${draftId}`;
    expect([s.project_id, s.source]).toEqual([null, "atlas"]);
    expect((await sql`select 1 from thread_project_links where thread_id = ${tid}`).length).toBe(0);
  });

  it("refuses another mailbox for it, and the do-not-contact list and the stop still apply", async () => {
    const other = await connectSimulatedAccount(sql, ws, "other-standalone@simulated.test");
    const tid = await looseThread("casey.ng@example.edu", "Could you send me the slides?");
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: null, contactId: null, kind: "reply", to: "casey.ng@example.edu", subject: "Re: Quick question",
      body: "Sure, attaching them later today.", attachments: [], validation: ok, generatedBy: "user", replyToThreadId: tid, accountId: account });
    await expect(sendThisVersion(sql, ws, user, draftId, 1, other)).rejects.toThrow(/different mailbox/);
    await sql`update email_accounts set status = 'disconnected' where id = ${other}`;

    await sql`update workspaces set outreach_paused = true where id = ${ws}`;
    await expect(sendThisVersion(sql, ws, user, draftId, 1, account)).rejects.toThrow(/paused/);
    await sql`update workspaces set outreach_paused = false where id = ${ws}`;

    await suppressEmail(sql, ws, "casey.ng@example.edu", "Asked not to be contacted");
    await expect(sendThisVersion(sql, ws, user, draftId, 1, account)).rejects.toThrow();
    expect((await sql`select 1 from outbox_jobs where draft_id = ${draftId} and action = 'send' and status <> 'cancelled'`).length).toBe(0);
    await expect(createDraft(sql, { workspaceId: ws, projectId: null, contactId: null, kind: "direct", to: "casey.ng@example.edu", subject: "Hi",
      body: "A short note to say hello.", attachments: [], validation: ok, generatedBy: "user", accountId: account })).rejects.toThrow(/do-not-contact/);
  });

  it("goes to the address they asked replies to go to (Reply-To), and says so before approval", async () => {
    // Synced the real way, so the stored Reply-To comes from the message.
    const box = simulatedMailbox(ME);
    const m = box.receive({ from: "prof.vale@example.edu", fromName: "Jordan Vale", replyTo: "Vale Lab Admin <vale-admin@example.edu>", subject: "Scheduling", body: "Happy to meet. My assistant handles my calendar; are you free Thursday?" });
    await storeMessage(sql, ws, account, ME, m);
    const [row] = await sql`select thread_id, from_email, reply_to_email from email_messages where provider_message_id = ${m.id}`;
    expect([row.from_email, row.reply_to_email]).toEqual(["prof.vale@example.edu", "vale-admin@example.edu"]);
    await ask("reply saying thursday works", { threadId: row.thread_id });
    const p = await lastAction();
    await resolveAssistantAction(sql, ws, user, p.id, true);
    const [a] = await sql`select * from assistant_actions where id = ${p.id}`;
    const d = await getDraft(sql, ws, draftFrom(a)!);
    expect(d.current.to_email).toBe("vale-admin@example.edu");
    const check = (d.current.validation as Validation).checks.find((c) => c.name === "Reply-To");
    expect(check).toMatchObject({ status: "warn" });
    expect(check!.detail).toMatch(/vale-admin@example\.edu.*not to prof\.vale@example\.edu/);
    // A Reply-To that is just their own address changes nothing.
    const same = box.receive({ from: "drew.kim@example.edu", replyTo: "Drew.Kim@example.edu", subject: "Hi", body: "Thanks!" });
    await storeMessage(sql, ws, account, ME, same);
    expect((await sql`select reply_to_email from email_messages where provider_message_id = ${same.id}`)[0].reply_to_email).toBeNull();
  });

  it("a reply typed in Inbox is saved for approval the same way", async () => {
    const tid = await looseThread("drew.kim@example.edu", "Thanks for the notes!");
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: null, contactId: null, kind: "reply", to: "drew.kim@example.edu", subject: "Re: Quick question",
      body: "Glad they helped.", attachments: [], validation: ok, generatedBy: "user", replyToThreadId: tid, accountId: account });
    const listed = (await listDrafts(sql, ws, { status: ["pending_approval"] })).find((d) => d.id === draftId);
    expect(listed?.project_title).toBeNull(); // shown in Inbox › Emails to approve, as "No project"
  });
});

describe("a Gmail copy of an email without a project", () => {
  it("is saved as a draft in that conversation's thread, and nothing is sent", async () => {
    const tid = await looseThread("morgan.ito@example.edu", "Do you have the reading list?");
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: null, contactId: null, kind: "reply", to: "morgan.ito@example.edu", subject: "Re: Quick question",
      body: "Yes, I'll share it tonight.", attachments: [], validation: ok, generatedBy: "user", replyToThreadId: tid, accountId: account });
    const box = simulatedMailbox(ME);
    const sentBefore = [...box.messages.values()].filter((m) => m.labels.includes("SENT")).length;
    const o = (await requestProviderDraft(sql, ws, draftId, account))!;
    expect(await processOutbox(sql, o)).toBe("succeeded");
    const copies = [...box.messages.values()].filter((m) => m.isDraft && m.to[0] === "morgan.ito@example.edu");
    expect(copies).toHaveLength(1);
    expect(copies[0].threadId).toBe(`loose-${n}`); // in their conversation, not a new one
    expect(copies[0].inReplyTo).toBe(`<loose-${n}@example.test>`);
    expect([...box.messages.values()].filter((m) => m.labels.includes("SENT")).length).toBe(sentBefore);
    expect((await getDraft(sql, ws, draftId)).draft.status).toBe("pending_approval"); // a copy is not an approval
    // Saving again for the same version makes no second copy; another mailbox is refused.
    expect(await requestProviderDraft(sql, ws, draftId, account)).toBeNull();
    const other = await connectSimulatedAccount(sql, ws, "third-standalone@simulated.test");
    await expect(requestProviderDraft(sql, ws, draftId, other)).rejects.toThrow();
  });
});

describe("a one-off email asked for in chat", () => {
  beforeAll(async () => { await startFreshConversation(sql, ws, null); }); // the earlier turns had mail in view
  it("is written to the address the user typed, waits for Send, and goes out from the mailbox shown", async () => {
    await ask("write a thank-you email to my ta sam.rivera@example.edu");
    const a = await lastAction();
    expect([a.type, a.status]).toEqual(["write_email", "done"]);
    const draftId = draftFrom(a)!;
    const d = await getDraft(sql, ws, draftId);
    expect([d.draft.project_id, d.draft.kind, d.draft.status]).toEqual([null, "direct", "pending_approval"]);
    expect(d.current.to_email).toBe("sam.rivera@example.edu");
    expect(d.current.subject).toBe("Thank you");
    expect(d.current.body_text.match(/Jordan Lee/g)).toHaveLength(1);
    expect(d.current.rationale).toMatch(/thank-you email to my ta/); // what they asked, kept with the email

    await sendThisVersion(sql, ws, user, draftId, d.current.version, account);
    const [o] = await sql`select id, email_account_id from outbox_jobs where draft_id = ${draftId} and action = 'send'`;
    expect(o.email_account_id).toBe(account);
    expect(await processOutbox(sql, o.id)).toBe("succeeded");
  });

  it("can be written again to someone already emailed (it is not outreach), but outreach without a project cannot exist", async () => {
    await ask("write a thank-you email to my ta sam.rivera@example.edu");
    expect((await lastAction()).status).toBe("done");
    await expect(createDraft(sql, { workspaceId: ws, projectId: null, contactId: null, kind: "initial", to: "cold.contact@example.edu", subject: "Hello",
      body: "Hello there, a first email. ".repeat(5), attachments: [], validation: ok, generatedBy: "ai" })).rejects.toThrow(/email_drafts_project_or_standalone/);
  });

  it("never uses an address the model made up", async () => {
    const madeUp: AIProvider = {
      id: "simulated", getCapabilities: () => ({}) as never, validateConnection: async () => ({ ok: true }) as never,
      execute: async () => {
        const output = { reply: "Writing it.", actions: [{ type: "write_email", target_id: null, text: "Thanks so much for your help.", scope: null, explicit: true, when: null, repeat: null, to: "guessed.name@nowhere.example", subject: "Thanks" }] };
        return { output, rawText: JSON.stringify(output), sessionId: null, model: "fake", usage: null, usageSource: "unavailable", toolCalls: 0, durationMs: 1 } as never;
      },
    };
    await ask("write a thank you to my lab manager", {}, madeUp);
    const a = await lastAction();
    expect([a.type, a.status]).toEqual(["write_email", "failed"]);
    expect(a.result ?? "").toMatch(/couldn't find guessed.name@nowhere.example/);
    expect((await sql`select 1 from email_drafts where recipient_email_normalized = 'guessed.name@nowhere.example'`).length).toBe(0);
  });

  it("is rewritten on request without a project, and the rewrite waits for approval again", async () => {
    await ask("write a thank-you email to my ta sam.rivera@example.edu");
    const draftId = draftFrom(await lastAction())!;
    const before = await getDraft(sql, ws, draftId);
    const { enqueue } = await import("../src/workflow/queue");
    await enqueue(sql, { workspaceId: ws, projectId: null, type: "draft.regenerate", payload: { draftId, instructions: "shorter", baseVersion: before.current.version } });
    await drain();
    const after = await getDraft(sql, ws, draftId);
    expect(after.current.version).toBe(before.current.version + 1);
    expect(after.current.generated_by).toBe("ai");
    expect(after.draft.status).toBe("pending_approval");
    expect(after.draft.project_id).toBeNull();
  });
});

describe("clearing the unsent emails from Ask Atlas", () => {
  beforeAll(async () => { await startFreshConversation(sql, ws, null); });
  it("asks with the count, clears only unsent ones, keeps sent ones and Gmail copies", async () => {
    const make = async (to: string) => (await createDraft(sql, { workspaceId: ws, projectId: null, contactId: null, kind: "direct", to, subject: "Hello there",
      body: "A short fictional note for this test, long enough to be an email body.", attachments: [], validation: ok, generatedBy: "user", accountId: account })).draftId;
    const a1 = await make("clear-one@example.edu");
    const a2 = await make("clear-two@example.edu");
    const sentBefore = (await sql`select count(*)::int as n from email_drafts where workspace_id = ${ws} and status = 'sent'`)[0].n;
    expect(sentBefore).toBeGreaterThan(0);
    const unsent = (await sql`select count(*)::int as n from email_drafts where workspace_id = ${ws} and status in ('pending_approval', 'approved')`)[0].n;
    await ask("clear all the current emails that were made");
    const a = await lastAction();
    expect([a.type, a.status]).toEqual(["clear_unsent_drafts", "proposed"]); // nothing happens before Yes
    expect(a.summary).toMatch(new RegExp(`Clear ${unsent} unsent emails`));
    expect((await getDraft(sql, ws, a1)).draft.status).toBe("pending_approval");
    await resolveAssistantAction(sql, ws, user, a.id, true);
    const [done] = await sql`select status, result from assistant_actions where id = ${a.id}`;
    expect(done.status).toBe("done");
    expect(done.result).toMatch(new RegExp(`Cleared ${unsent} emails`));
    for (const id of [a1, a2]) expect((await getDraft(sql, ws, id)).draft.status).toBe("rejected");
    expect((await sql`select count(*)::int as n from email_drafts where workspace_id = ${ws} and status in ('pending_approval', 'approved')`)[0].n).toBe(0);
    expect((await sql`select count(*)::int as n from email_drafts where workspace_id = ${ws} and status = 'sent'`)[0].n).toBe(sentBefore);
    expect((await sql`select 1 from workflow_jobs where workspace_id = ${ws} and type = 'draft.retire' and payload->>'draftId' = any(${[a1, a2]})`).length).toBe(0); // Gmail is left alone
  });
});

