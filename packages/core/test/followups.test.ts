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

describe("B16 follow-ups fit what actually happened", () => {
  const thread = async (draftId: string) => (await sql`select provider_thread_id from sent_messages where draft_id = ${draftId}`)[0].provider_thread_id as string;
  const inDays = (d: number) => new Date(Date.now() + d * 86_400_000);
  const spoken = (d: Date) => d.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

  it("no follow-up to an address that bounced", async () => {
    const s = await sentFrom(accA);
    simulatedMailbox(A).receive({ from: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", body: `Address not found: ${s.to} couldn't be reached.`, threadId: await thread(s.draftId) });
    await syncAccount(sql, ws, accA);
    expect(await task(s.draftId)).toMatchObject({ status: "cancelled", cancel_reason: "Delivery failed" }); // the sync calls it off
    // And if it were still pending (say the bounce was filed elsewhere), the scan doesn't write one either.
    await sql`update follow_up_tasks set status = 'pending', cancel_reason = null where original_draft_id = ${s.draftId}`;
    await scanFollowUps(sql, ws, deps);
    expect(await task(s.draftId)).toMatchObject({ status: "cancelled", cancel_reason: "The first email bounced" });
    expect(await followUp(s.draftId)).toBeUndefined();
  });

  it("away until a date: the follow-up waits until two days after they're back, and says so", async () => {
    const s = await sentFrom(accA);
    const back = inDays(10);
    simulatedMailbox(A).receive({ from: s.to, subject: "Automatic reply: Question", body: `I am out of the office until ${spoken(back)} with limited access to email.`, threadId: await thread(s.draftId) });
    await syncAccount(sql, ws, accA);
    await scanFollowUps(sql, ws, deps);
    expect(await followUp(s.draftId)).toBeUndefined();
    const [f] = await sql`select status, due_at from follow_up_tasks where original_draft_id = ${s.draftId}`;
    expect(f.status).toBe("pending");
    const expected = Date.UTC(back.getUTCFullYear(), back.getUTCMonth(), back.getUTCDate()) + 2 * 86_400_000;
    expect(new Date(f.due_at).getTime()).toBe(expected);
    const [pc] = await sql`select next_action from project_contacts where project_id = ${s.project} and contact_id = ${s.contactId}`;
    expect(pc.next_action).toMatch(/^Away until .+ Follow-up waits until/);
    await scanFollowUps(sql, ws, deps); // running again changes nothing
    expect((await sql`select due_at from follow_up_tasks where original_draft_id = ${s.draftId}`)[0].due_at.getTime()).toBe(expected);
  });

  it("back already: the follow-up is written, with what's new since the first email and nothing private", async () => {
    const s = await sentFrom(accA);
    simulatedMailbox(A).receive({ from: s.to, subject: "Out of office", body: "I am away from my email.", threadId: await thread(s.draftId) });
    await syncAccount(sql, ws, accA);
    await sql`update email_messages set sent_at = now() - interval '9 days' where workspace_id = ${ws} and subject = 'Out of office'`;
    await sql`insert into profile_facts (workspace_id, section, label, value, provenance, status, kind) values
      (${ws}, 'experience', 'New result', 'Won the regional robotics prize', 'user', 'confirmed', 'fact'),
      (${ws}, 'experience', 'Private note', 'Secret detail', 'user', 'confirmed', 'fact')`;
    await sql`update profile_facts set is_private = true where workspace_id = ${ws} and label = 'Private note'`;
    const prompts: string[] = [];
    const spy = new Proxy(deps.provider, { get(t, k) {
      const v = (t as unknown as Record<string | symbol, unknown>)[k];
      if (k === "execute") return (req: { input: string; instructions: string }) => { prompts.push(`${req.instructions}\n${req.input}`); return t.execute(req as never); };
      return typeof v === "function" ? v.bind(t) : v;
    } });
    await scanFollowUps(sql, ws, { provider: spy as never });
    expect((await task(s.draftId)).status).toBe("drafted");
    const prompt = prompts.join("\n");
    expect(prompt).toMatch(/NEW SINCE THE FIRST EMAIL[\s\S]*Won the regional robotics prize/);
    expect(prompt).not.toMatch(/Secret detail/);
    expect(prompt).toMatch(/out-of-office reply and should be back now/);
  });
});

describe("F08 an auto-reply or a bounce is not a reply", () => {
  const threadOf = async (draftId: string) => (await sql`select provider_thread_id from sent_messages where draft_id = ${draftId}`)[0].provider_thread_id as string;
  const standingOf = async (s: { project: string; contactId: string }) => {
    const { trackerRows } = await import("../src/domain/tracker");
    const { listProjects } = await import("../src/domain/projects");
    const row = (await trackerRows(sql, ws, s.project)).find((r) => r.contact_id === s.contactId)!;
    const p = (await listProjects(sql, ws)).find((x) => x.id === s.project)!;
    return { response: row.response_status, replies: p.replies, stage: row.where.stage };
  };

  it("only an auto-reply: still waiting, nothing counted", async () => {
    const s = await sentFrom(accA);
    simulatedMailbox(A).receive({ from: s.to, subject: "Automatic reply: Question", body: "I am out of the office until Monday.", threadId: await threadOf(s.draftId) });
    await syncAccount(sql, ws, accA);
    const st = await standingOf(s);
    expect(st).toMatchObject({ response: null, replies: 0 });
    expect(["waiting", "follow_up_due"]).toContain(st.stage); // still waiting on them (the test's email is backdated, so the follow-up may be due)
  });

  it("a real reply followed by an out-of-office note still reads as replied", async () => {
    const s = await sentFrom(accA);
    const thread = await threadOf(s.draftId);
    simulatedMailbox(A).receive({ from: s.to, subject: "Re: Question", body: "Happy to set up a call next week.", threadId: thread });
    await new Promise((r) => setTimeout(r, 10));
    simulatedMailbox(A).receive({ from: s.to, subject: "Automatic reply: Re: Question", body: "I am away from my email until Friday.", threadId: thread });
    await syncAccount(sql, ws, accA);
    expect(await standingOf(s)).toEqual({ response: "meeting_invitation", replies: 1, stage: "replied" });
  });

  it("a bounce shows as bounced and is not counted as a reply", async () => {
    const s = await sentFrom(accA);
    simulatedMailbox(A).receive({ from: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", body: `Address not found: ${s.to}`, threadId: await threadOf(s.draftId) });
    await syncAccount(sql, ws, accA);
    expect(await standingOf(s)).toEqual({ response: "delivery_failure", replies: 0, stage: "bounced" });
  });
});

describe("F09 one person: the email in play now, and every email with them", () => {
  it("a follow-up waiting for your OK is what the row shows, and the timeline has the whole conversation", async () => {
    const { trackerRows, personTimeline } = await import("../src/domain/tracker");
    const s = await sentFrom(accA);
    await scanFollowUps(sql, ws, deps);
    const row = (await trackerRows(sql, ws, s.project)).find((r) => r.contact_id === s.contactId)!;
    expect(row).toMatchObject({ open_draft_kind: "follow_up", open_draft_status: "pending_approval" });
    expect(row.where.label).toMatch(/^Follow-up needs (your OK|fixing)$/);
    expect(row.open_draft_id).not.toBe(row.draft_id);

    simulatedMailbox(A).receive({ from: s.to, subject: "an unrelated note", body: "By the way, see you at the seminar." }); // outside any thread Atlas started
    await syncAccount(sql, ws, accA);
    const t = await personTimeline(sql, ws, s.contactId);
    const kinds = t.map((x) => x.kind);
    expect(kinds.indexOf("sent")).toBeGreaterThanOrEqual(0);
    expect(kinds.indexOf("sent")).toBeLessThan(kinds.indexOf("draft")); // the first email, then the follow-up written after it
    expect(t.find((x) => x.kind === "sent")?.subject).toMatch(/Question/);
    expect(t.find((x) => x.kind === "draft")).toMatchObject({ draft_kind: "follow_up", draft_status: "pending_approval" });
    expect(t.some((x) => x.kind === "received" && x.subject === "an unrelated note")).toBe(true);
    expect(t.filter((x) => x.kind === "sent")).toHaveLength(1); // the sent email once, not again from Atlas's own record
    for (let i = 1; i < t.length; i++) expect(+new Date(t[i].at)).toBeGreaterThanOrEqual(+new Date(t[i - 1].at));
  });

  it("someone else's emails never show in this person's timeline", async () => {
    const { personTimeline } = await import("../src/domain/tracker");
    const a = await sentFrom(accA);
    const b = await sentFrom(accA);
    const t = await personTimeline(sql, ws, a.contactId);
    expect(t.every((x) => !String(x.subject).includes(`Question ${b.to.match(/\d+/)![0]}`))).toBe(true);
    expect(t.filter((x) => x.kind === "sent")).toHaveLength(1);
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

describe("F10 Later on a conversation", () => {
  it("leaves the list now, comes back on Home that day, and comes back at once if they write", async () => {
    const { repliesWaiting, snoozeThread } = await import("../src/domain/stats");
    const { upcomingReminders } = await import("../src/domain/reminders");
    const s = await sentFrom(accA);
    const [sent] = await sql`select provider_thread_id from sent_messages where draft_id = ${s.draftId}`;
    simulatedMailbox(A).receive({ from: s.to, subject: "Re: q", body: "Could you tell me more about your project?", threadId: sent.provider_thread_id });
    await syncAccount(sql, ws, accA);
    const before = await repliesWaiting(sql, ws);
    const [t] = await sql`select thread_id from email_messages where workspace_id = ${ws} and body_text like 'Could you tell me more%'`;
    const due = await snoozeThread(sql, ws, t.thread_id, 7);
    expect(await repliesWaiting(sql, ws)).toBe(before - 1);
    const r = (await upcomingReminders(sql, ws, 100)).find((x) => x.thread_id === t.thread_id)!;
    expect(r).toMatchObject({ due_on: due, project_id: s.project, contact_id: s.contactId });
    expect(r.text).toMatch(/^Look again: /);
    await new Promise((res) => setTimeout(res, 20));
    simulatedMailbox(A).receive({ from: s.to, subject: "Re: q", body: "Also, are you free Thursday?", threadId: sent.provider_thread_id });
    await syncAccount(sql, ws, accA);
    expect(await repliesWaiting(sql, ws)).toBe(before);
    await expect(snoozeThread(sql, "00000000-0000-0000-0000-000000000000", t.thread_id, 1)).rejects.toThrow(/not found/);
  });
});
