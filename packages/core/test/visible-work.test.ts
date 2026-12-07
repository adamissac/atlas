// Mail really works, end to end on the simulated mailbox, and what Atlas does is recorded so it can be shown:
// each mailbox check (Inbox's "Mail" line) and each Ask Atlas step ("Working…" / "Worked for 12s").
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { linkProjectContact, upsertContact } from "../src/domain/contacts";
import { approveDraft, createDraft, type Validation } from "../src/domain/drafts";
import { processOutbox, requestSend } from "../src/domain/outbox";
import { createProject } from "../src/domain/projects";
import { connectSimulatedAccount, mailStatus } from "../src/email/accounts";
import { simulatedMailbox } from "../src/email/simulated";
import { syncAccount } from "../src/email/sync";
import { ProviderError, type EmailProvider } from "../src/email/types";
import { answerAssistant, assistantThread, postAssistantMessage } from "../src/workflow/assistant";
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
