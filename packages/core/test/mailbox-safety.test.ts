import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import { createProject } from "../src/domain/projects";
import { connectSimulatedAccount } from "../src/email/accounts";
import { SimulatedMailbox, simulatedMailbox } from "../src/email/simulated";
import type { EmailProvider } from "../src/email/types";
import { addDraftVersion, approveDraft, createDraft, type Validation } from "../src/domain/drafts";
import { processOutbox, requestProviderDraft, requestSend } from "../src/domain/outbox";
import { checkDuplicateOutreach } from "../src/domain/dedupe";

// B11 (mailbox coverage at send) and B12 (Atlas's Gmail copies) from the email-first audit.
let sql: Sql;
let ws: string;
let user: string;
let accountId: string;
let projectId: string;
const MAILBOX = "mailbox-safety@simulated.test";
const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
let n = 0;

async function newDraft(to = `safety${++n}@example.edu`) {
  const { draftId } = await createDraft(sql, {
    workspaceId: ws, projectId, contactId: null, kind: "initial", to, subject: `Question ${n}`,
    body: "Hello, I read your recent paper and have a question about it. ".repeat(4), attachments: [], validation: ok, generatedBy: "user",
  });
  return { draftId, to };
}
async function approve(draftId: string) {
  const [d] = await sql`select current_version from email_drafts where id = ${draftId}`;
  await approveDraft(sql, ws, user, draftId, d.current_version);
}
async function saveCopy(draftId: string) {
  const id = (await requestProviderDraft(sql, ws, draftId, accountId))!;
  expect(await processOutbox(sql, id)).toBe("succeeded");
  const [c] = await sql`select provider_draft_id, provider_thread_id from outbox_jobs where id = ${id}`;
  return c as { provider_draft_id: string; provider_thread_id: string };
}
const sentTo = (mb: SimulatedMailbox, to: string) => [...mb.messages.values()].filter((m) => m.to[0] === to && m.labels.includes("SENT"));
const draftsTo = (mb: SimulatedMailbox, to: string) => [...mb.messages.values()].filter((m) => m.to[0] === to && m.isDraft);
const status = async (draftId: string) => (await sql`select status from email_drafts where id = ${draftId}`)[0].status;

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Owner" }));
  accountId = await connectSimulatedAccount(sql, ws, MAILBOX);
  projectId = await createProject(sql, ws, user, {
    title: "Mailbox safety", master_prompt: "x",
    email_config: { account_id: accountId, follow_up_days: 7, daily_send_limit: 50 } as never,
    execution_config: { provider: "simulated", mode: "research_with_approved_outreach" } as never,
  });
});
afterAll(async () => sql?.end());

describe("B12 Atlas's Gmail copy at send time", () => {
  it("an email already sent from Gmail is recorded, not sent a second time", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    const copy = await saveCopy(draftId);
    await approve(draftId);
    mb.sendDraftFromMailbox(copy.provider_draft_id); // the person pressed Send in Gmail
    const calls = mb.sendCalls;
    expect(await processOutbox(sql, await requestSend(sql, ws, user, draftId, accountId))).toBe("succeeded");
    expect(mb.sendCalls).toBe(calls);
    expect(sentTo(mb, to)).toHaveLength(1);
    expect(await status(draftId)).toBe("sent");
    expect((await sql`select count(*)::int as n from sent_messages where draft_id = ${draftId}`)[0].n).toBe(1);
    const [c] = await sql`select mailbox_state from outbox_jobs where draft_id = ${draftId} and action = 'provider_draft'`;
    expect(c.mailbox_state).toBe("sent_from_mailbox");
    const [e] = await sql`select message from agent_events where workspace_id = ${ws} and type = 'email.sent_from_mailbox' order by created_at desc limit 1`;
    expect(e.message).toMatch(/already sent .* from Gmail/);
  });

  it("an email whose Gmail copy was changed in Gmail waits instead of going out from Atlas", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    const copy = await saveCopy(draftId);
    await approve(draftId);
    mb.editDraftInMailbox(copy.provider_draft_id, "My own wording, written in Gmail");
    const outboxId = await requestSend(sql, ws, user, draftId, accountId);
    expect(await processOutbox(sql, outboxId)).toBe("noop");
    expect(sentTo(mb, to)).toHaveLength(0);
    expect(await status(draftId)).toBe("approved"); // the approval stands; nothing failed
    const [o] = await sql`select status, last_error from outbox_jobs where id = ${outboxId}`;
    expect(o.status).toBe("cancelled");
    expect(o.last_error).toMatch(/changed in Gmail/);
    expect(draftsTo(mb, to).map((m) => m.bodyText)).toEqual(["My own wording, written in Gmail"]); // never touched
    expect((await sql`select mailbox_state from outbox_jobs where draft_id = ${draftId} and action = 'provider_draft'`)[0].mailbox_state).toBe("kept_user_edited");
  });

  it("an unchanged Gmail copy doesn't stop the send, and is removed after it", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    await saveCopy(draftId);
    await approve(draftId);
    expect(await processOutbox(sql, await requestSend(sql, ws, user, draftId, accountId))).toBe("succeeded");
    expect(sentTo(mb, to)).toHaveLength(1);
  });
});

describe("B12 duplicate check: Atlas's own copy vs. the person's drafts", () => {
  it("another draft the person started in the same Gmail thread still counts as theirs", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    const copy = await saveCopy(draftId);
    const providers = [{ label: "gmail", provider: mb }];
    expect((await checkDuplicateOutreach(sql, ws, to, { excludeDraftId: draftId, providers })).blockers).toEqual([]);
    await mb.createDraft({ from: MAILBOX, to, subject: "My note", bodyText: "Something else", rfcMessageId: "<mine@example.com>", attachments: [], threadId: copy.provider_thread_id });
    const r = await checkDuplicateOutreach(sql, ws, to, { excludeDraftId: draftId, providers });
    expect(r.allowed).toBe(false);
    expect(r.blockers.join(" ")).toMatch(/existing mailbox draft/);
  });
});

describe("B12 saving the Gmail copy", () => {
  it("a copy saved while the email changed is removed again, not left behind", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    const id = (await requestProviderDraft(sql, ws, draftId, accountId))!;
    const racing = new Proxy(mb, {
      get(t, k) {
        if (k === "createDraft") return async (msg: Parameters<EmailProvider["createDraft"]>[0]) => {
          await addDraftVersion(sql, ws, draftId, { subject: "Edited meanwhile", body: "Edited while Gmail was saving. ".repeat(10), generatedBy: "user", validation: ok });
          return t.createDraft(msg);
        };
        const v = (t as unknown as Record<string | symbol, unknown>)[k];
        return typeof v === "function" ? v.bind(t) : v;
      },
    }) as unknown as EmailProvider;
    expect(await processOutbox(sql, id, racing)).toBe("noop");
    expect(draftsTo(mb, to).filter((m) => m.subject !== "Edited meanwhile")).toHaveLength(0);
    const [o] = await sql`select mailbox_state from outbox_jobs where id = ${id}`;
    expect(o.mailbox_state).toBe("retired");
  });

  it("saving again after an unconfirmed save finds the first copy instead of making a second", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    const first = (await requestProviderDraft(sql, ws, draftId, accountId))!;
    mb.failNextDraft = "timeout_after_commit";
    expect(await processOutbox(sql, first)).toBe("uncertain");
    // Atlas gave up checking; the person presses "Save to Gmail drafts" again.
    await sql`update outbox_jobs set status = 'failed' where id = ${first}`;
    const calls = mb.draftCreateCalls;
    const again = (await requestProviderDraft(sql, ws, draftId, accountId))!;
    expect(await processOutbox(sql, again)).toBe("succeeded");
    expect(mb.draftCreateCalls).toBe(calls);
    expect(draftsTo(mb, to)).toHaveLength(1);
  });
});

describe("B11 mailbox coverage at send time", () => {
  it("a first email waits, rather than fails, while another mailbox needs reconnecting", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const second = await connectSimulatedAccount(sql, ws, "second-safety@simulated.test");
    await sql`update email_accounts set status = 'reauth_required' where id = ${second}`;
    try {
      const { draftId, to } = await newDraft();
      await approve(draftId);
      const outboxId = await requestSend(sql, ws, user, draftId, accountId);
      expect(await processOutbox(sql, outboxId)).toBe("noop");
      expect(sentTo(mb, to)).toHaveLength(0);
      expect(await status(draftId)).toBe("approved");
      const [o] = await sql`select status, last_error from outbox_jobs where id = ${outboxId}`;
      expect(o.status).toBe("cancelled");
      expect(o.last_error).toMatch(/Couldn't check Simulated mailbox/);

      await sql`update email_accounts set status = 'connected' where id = ${second}`;
      expect(await processOutbox(sql, await requestSend(sql, ws, user, draftId, accountId))).toBe("succeeded");
      expect(sentTo(mb, to)).toHaveLength(1);
    } finally {
      await sql`update email_accounts set status = 'disconnected' where id = ${second}`;
    }
  });

  it("a real duplicate found at send time still fails", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    await approve(draftId);
    mb.receive({ from: to, subject: "Hi", body: "We spoke last year." });
    expect(await processOutbox(sql, await requestSend(sql, ws, user, draftId, accountId))).toBe("failed");
    expect(sentTo(mb, to)).toHaveLength(0);
  });
});
