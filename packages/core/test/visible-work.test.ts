// Mail really works, end to end on the simulated mailbox, and what Atlas does is recorded so it can be shown:
// each mailbox check (Inbox's "Mail" line) and each Ask Atlas step ("Working…" / "Worked for 12s").
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { linkProjectContact, upsertContact } from "../src/domain/contacts";
import { addDraftVersion, approveDraft, createDraft, type Validation } from "../src/domain/drafts";
import { processOutbox, requestSend } from "../src/domain/outbox";
import { createProject } from "../src/domain/projects";
import { connectSimulatedAccount, mailStatus } from "../src/email/accounts";
import { simulatedMailbox } from "../src/email/simulated";
import { syncAccount } from "../src/email/sync";
import { ProviderError, type EmailProvider } from "../src/email/types";
import { answerAssistant, assistantThread, postAssistantMessage } from "../src/workflow/assistant";
import { checkState, followProject, sendFromChat, sendThisVersion, skipFromChat } from "../src/workflow/follow";
import { emitEvent } from "../src/domain/events";
import { freshDb } from "./helpers";

let sql: Sql;
let ws: string;
let user: string;
let account: string;
const ME = "visible@simulated.test";
const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Owner" }));
  account = await connectSimulatedAccount(sql, ws, ME);
});
afterAll(async () => sql?.end());

describe("mail, from approval to reply, and the record of each check", () => {
  it("sends an approved email, reads the reply, and records what each check did", async () => {
    const p = await createProject(sql, ws, user, { title: "Mail", master_prompt: "x", email_config: { account_id: account, follow_up_days: 7, daily_send_limit: 50 } as never, execution_config: { provider: "simulated" } as never });
    const to = "prof@uni.example";
    const { contactId } = await upsertContact(sql, ws, { fullName: "Prof Lee", email: to });
    await linkProjectContact(sql, p, contactId, {});
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: p, contactId, kind: "initial", to, subject: "A question", body: "Hello, I read your recent paper and have a question about it. ".repeat(4), attachments: [], validation: ok, generatedBy: "user" });
    const [d] = await sql`select current_version from email_drafts where id = ${draftId}`;
    await approveDraft(sql, ws, user, draftId, d.current_version);
    expect(await processOutbox(sql, await requestSend(sql, ws, user, draftId, account))).toBe("succeeded");

    await syncAccount(sql, ws, account); // first check: a full one
    const [sent] = await sql`select provider_thread_id from sent_messages where draft_id = ${draftId}`;
    simulatedMailbox(ME).receive({ from: to, fromName: "Prof Lee", subject: "Re: A question", body: "Happy to talk next week.", threadId: sent.provider_thread_id });
    simulatedMailbox(ME).receive({ from: "news@shop.example", subject: "Sale", body: "50% off" }); // not about any project: left alone
    await syncAccount(sql, ws, account);

    const [reply] = await sql`select classification from email_messages where workspace_id = ${ws} and direction = 'inbound' and from_email = ${to}`;
    expect(reply).toBeTruthy();
    expect(await sql`select 1 from email_messages where workspace_id = ${ws} and from_email = 'news@shop.example'`).toHaveLength(0);

    const s = await mailStatus(sql, ws);
    const a = s.accounts.find((x) => x.id === account)!;
    expect(a.checked).toBeTruthy();
    expect(a.checks.length).toBeGreaterThanOrEqual(2);
    expect(a.checks[0]).toMatchObject({ full: false, stored: 1 });
    expect(a.checks[0].looked).toBeGreaterThanOrEqual(2);
    expect(a.checks.at(-1)!.full).toBe(true);
    expect(s.outbox.sent_today).toBe(1);
    expect(s.outbox.failed).toBe(0);
  });

  it("a failed check is recorded with its reason, without secrets", async () => {
    const broken = { history: async () => { throw new ProviderError("request with ya29.abc123secret failed", "network"); } } as unknown as EmailProvider;
    await expect(syncAccount(sql, ws, account, broken)).rejects.toThrow();
    const a = (await mailStatus(sql, ws)).accounts.find((x) => x.id === account)!;
    expect(a.checks[0].error).toBeTruthy();
    expect(a.checks[0].error).not.toContain("abc123secret");
    expect(a.sync_status).toBe("error");
  });

  it("keeps only the last 12 checks", async () => {
    for (let i = 0; i < 14; i++) await syncAccount(sql, ws, account);
    expect((await mailStatus(sql, ws)).accounts[0].checks).toHaveLength(12);
  });
});

describe("Ask Atlas records what it did", () => {
  it("each turn lists its real steps, in order, ending in Done", async () => {
    const id = await postAssistantMessage(sql, ws, "what needs me today?", {});
    await answerAssistant(sql, ws, id);
    const q = (await assistantThread(sql, ws, null)).find((m) => m.id === id)!;
    const steps = (q.steps as { text: string; at: string }[]).map((x) => x.text);
    expect(steps[0]).toMatch(/Reading your projects/);
    expect(steps).toContain("Thinking with the simulated AI");
    expect(steps.at(-1)).toBe("Done");
  });
});

describe("a project started in the chat is followed in the chat", () => {
  it("shows its steps and emails; Send sends only the version shown, through the outbox; Skip rejects", async () => {
    const p = await createProject(sql, ws, user, { title: "Chat", master_prompt: "x", email_config: { account_id: account, follow_up_days: 7, daily_send_limit: 50 } as never, execution_config: { provider: "simulated" } as never });
    await emitEvent(sql, { workspaceId: ws, projectId: p, type: "tool.web_search", message: "Web search: robotics labs ucsd" });
    const mk = async (to: string, name: string) => {
      const { contactId } = await upsertContact(sql, ws, { fullName: name, email: to });
      await linkProjectContact(sql, p, contactId, {});
      return (await createDraft(sql, { workspaceId: ws, projectId: p, contactId, kind: "initial", to, subject: `Hi ${name}`, body: "Hello, I read your recent paper and have a question about it. ".repeat(4), attachments: [], validation: ok, generatedBy: "ai" })).draftId;
    };
    const a = await mk("ana@lab.example", "Ana Ruiz");
    const b = await mk("ben@lab.example", "Ben Cho");
    const f = (await followProject(sql, ws, p))!;
    expect(f.steps.map((x) => x.text)).toContain("Web search: robotics labs ucsd");
    expect(f.drafts.map((d) => d.name)).toEqual(["Ana Ruiz", "Ben Cho"]);
    expect(f.results).toBe(2);
    const v = f.drafts[0].version;
    await expect(sendFromChat(sql, ws, user, a, v + 1)).rejects.toThrow(/changed/);
    expect((await sql`select status from email_drafts where id = ${a}`)[0].status).toBe("pending_approval");
    await sendFromChat(sql, ws, user, a, v);
    expect((await sql`select status from email_drafts where id = ${a}`)[0].status).toBe("queued");
    expect(await sql`select 1 from outbox_jobs where draft_id = ${a}`).toHaveLength(1);
    expect(await sql`select 1 from email_approvals where draft_id = ${a} and revoked_at is null`).toHaveLength(1);
    await expect(sendFromChat(sql, ws, user, a, v)).rejects.toThrow(); // twice is refused
    await skipFromChat(sql, ws, user, b);
    expect((await sql`select status from email_drafts where id = ${b}`)[0].status).toBe("rejected");
    expect(await sql`select 1 from outbox_jobs where draft_id = ${b}`).toHaveLength(0);
    const after = (await followProject(sql, ws, p))!;
    expect(after.drafts.map((d) => [d.name, d.status])).toEqual([["Ana Ruiz", "queued"]]);
  });
  it("refuses Send when the project has no mailbox", async () => {
    const p = await createProject(sql, ws, user, { title: "No box", master_prompt: "x", email_config: { account_id: "", follow_up_days: 7, daily_send_limit: 50 } as never, execution_config: { provider: "simulated" } as never });
    const { contactId } = await upsertContact(sql, ws, { fullName: "Cy", email: "cy@lab.example" });
    await linkProjectContact(sql, p, contactId, {});
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: p, contactId, kind: "initial", to: "cy@lab.example", subject: "Hi", body: "Hello, I read your recent paper and have a question about it. ".repeat(4), attachments: [], validation: ok, generatedBy: "ai" });
    await expect(sendFromChat(sql, ws, user, draftId, 1)).rejects.toThrow(/mailbox/);
    expect((await sql`select status from email_drafts where id = ${draftId}`)[0].status).toBe("pending_approval");
  });
});

describe("one send, bound to what was shown", () => {
  const body = "Hello, I read your recent paper and have a question about it. ".repeat(4);
  const mkp = (title: string) => createProject(sql, ws, user, { title, master_prompt: "x", email_config: { account_id: account, follow_up_days: 7, daily_send_limit: 50 } as never, execution_config: { provider: "simulated" } as never });
  const mkd = async (p: string, to: string, validation: unknown = ok) => {
    const { contactId } = await upsertContact(sql, ws, { fullName: to, email: to });
    await linkProjectContact(sql, p, contactId, {});
    return (await createDraft(sql, { workspaceId: ws, projectId: p, contactId, kind: "initial", to, subject: "Hi", body, attachments: [], validation: validation as never, generatedBy: "ai" })).draftId;
  };
  it("checks that never ran are not a pass", () => {
    expect(checkState(null)).toMatchObject({ checked: false, passed: false });
    expect(checkState({ passed: true, checks: [] })).toMatchObject({ checked: true, passed: true });
    expect(checkState({ passed: false, checks: [{ name: "Recipient", status: "fail", detail: "not verified" }] })).toMatchObject({ checked: true, passed: false, problems: ["not verified"] });
  });
  it("the chat card says which mailbox and which files, and an unchecked email is not shown as passed", async () => {
    const p = await mkp("Card");
    await mkd(p, "dee@lab.example", {});
    const f = (await followProject(sql, ws, p))!;
    expect(f.drafts[0]).toMatchObject({ from: ME, attachments: [], passed: false, checked: false });
  });
  it("an edit made after the page was shown stops the send: nothing approved, nothing queued", async () => {
    const p = await mkp("Race");
    const id = await mkd(p, "eve@lab.example");
    await addDraftVersion(sql, ws, id, { subject: "Hi", body: `${body} Edited elsewhere.`, generatedBy: "user", validation: ok });
    await expect(sendThisVersion(sql, ws, user, id, 1)).rejects.toThrow(/changed/);
    expect(await sql`select 1 from email_approvals where draft_id = ${id}`).toHaveLength(0);
    expect(await sql`select 1 from outbox_jobs where draft_id = ${id}`).toHaveLength(0);
    await sendThisVersion(sql, ws, user, id, 2);
    expect((await sql`select v.version from outbox_jobs o join draft_versions v on v.id = o.draft_version_id where o.draft_id = ${id}`)[0].version).toBe(2);
  });
  it("a mailbox other than the project's is refused", async () => {
    const p = await mkp("Box");
    const id = await mkd(p, "fay@lab.example");
    await expect(sendThisVersion(sql, ws, user, id, 1, "00000000-0000-0000-0000-000000000000")).rejects.toThrow(/different mailbox/);
  });
  it("Skip on a version that changed meanwhile is refused", async () => {
    const p = await mkp("Skip");
    const id = await mkd(p, "gus@lab.example");
    await addDraftVersion(sql, ws, id, { subject: "Hi", body: `${body} New.`, generatedBy: "user", validation: ok });
    await expect(skipFromChat(sql, ws, user, id, 1)).rejects.toThrow(/changed/);
    expect((await sql`select status from email_drafts where id = ${id}`)[0].status).toBe("pending_approval");
  });
});
