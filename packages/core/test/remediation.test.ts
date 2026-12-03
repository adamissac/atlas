import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import { createProject, updateProject } from "../src/domain/projects";
import { connectSimulatedAccount, disconnectEmailAccount } from "../src/email/accounts";
import { SimulatedMailbox, simulatedMailbox } from "../src/email/simulated";
import type { EmailProvider } from "../src/email/types";
import { addDraftVersion, approveDraft, createDraft, rejectDraft, type Validation } from "../src/domain/drafts";
import { MAX_AUTO_RECONCILE_ATTEMPTS, MAX_DRAFT_RECONCILE_ATTEMPTS, processOutbox, requestProviderDraft, requestSend, resolveUncertainSend, retireMailboxDrafts } from "../src/domain/outbox";
import { checkDuplicateOutreach } from "../src/domain/dedupe";
import { syncAccount } from "../src/email/sync";
import { suppressEmail } from "../src/domain/contacts";
import { PolicyError } from "../src/domain/policy";

let sql: Sql;
let ws: string;
let user: string;
let accountId: string;
let projectId: string;
const MAILBOX = "remediation@simulated.test";
const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
let n = 0;

/** The simulator, but reporting itself as Gmail, so code paths reserved for real providers run. */
function asGmail(mb: SimulatedMailbox): EmailProvider {
  return new Proxy(mb, {
    get(t, k) {
      if (k === "kind") return "gmail";
      const v = (t as unknown as Record<string | symbol, unknown>)[k];
      return typeof v === "function" ? v.bind(t) : v;
    },
  }) as unknown as EmailProvider;
}

async function newDraft(to = `person${++n}@example.edu`, project = projectId) {
  const { draftId } = await createDraft(sql, {
    workspaceId: ws, projectId: project, contactId: null, kind: "initial", to, subject: `Research question ${n}`,
    body: "Hello, I read your recent paper and have a question about it. ".repeat(4), attachments: [], validation: ok, generatedBy: "user",
  });
  return { draftId, to };
}
async function approve(draftId: string) {
  const [d] = await sql`select current_version from email_drafts where id = ${draftId}`;
  await approveDraft(sql, ws, user, draftId, d.current_version);
}
const sentTo = (mb: SimulatedMailbox, to: string) => [...mb.messages.values()].filter((m) => m.to[0] === to && m.labels.includes("SENT"));
const draftsTo = (mb: SimulatedMailbox, to: string) => [...mb.messages.values()].filter((m) => m.to[0] === to && m.isDraft);

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Owner" }));
  accountId = await connectSimulatedAccount(sql, ws, MAILBOX);
  projectId = await createProject(sql, ws, user, {
    title: "Remediation", master_prompt: "x",
    email_config: { account_id: accountId, follow_up_days: 7, daily_send_limit: 50 } as never,
    execution_config: { provider: "simulated", mode: "research_with_approved_outreach" } as never,
  });
});
afterAll(async () => sql?.end());

describe("F05 transactional send recording", () => {
  it("an accepted send whose recording fails becomes uncertain and is never sent twice", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    await approve(draftId);
    const outboxId = await requestSend(sql, ws, user, draftId, accountId);
    await sql.unsafe(`create function atlas_test_fail() returns trigger language plpgsql as $$ begin raise exception 'injected failure'; end $$;
      create trigger atlas_test_fail before insert on sent_messages for each row execute function atlas_test_fail();`);
    try {
      expect(await processOutbox(sql, outboxId)).toBe("uncertain");
    } finally {
      await sql.unsafe("drop trigger atlas_test_fail on sent_messages; drop function atlas_test_fail();");
    }
    expect(sentTo(mb, to)).toHaveLength(1);
    const [o] = await sql`select status from outbox_jobs where id = ${outboxId}`;
    expect(o.status).toBe("uncertain");
    expect((await sql`select 1 from sent_messages where draft_id = ${draftId}`).length).toBe(0); // rolled back as a unit
    expect((await sql`select status from email_drafts where id = ${draftId}`)[0].status).toBe("uncertain");
    const calls = mb.sendCalls;
    expect(await processOutbox(sql, outboxId)).toBe("succeeded");
    expect(mb.sendCalls).toBe(calls);
    expect(sentTo(mb, to)).toHaveLength(1);
    expect((await sql`select 1 from sent_messages where draft_id = ${draftId}`).length).toBe(1);
  });
});

describe("F04 ambiguous sends with a real provider", () => {
  it("never resends automatically; hands over to the user after repeated checks", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const gmail = asGmail(mb);
    const { draftId, to } = await newDraft();
    await approve(draftId);
    const outboxId = await requestSend(sql, ws, user, draftId, accountId);
    mb.failNextSend = "timeout_before_commit";
    expect(await processOutbox(sql, outboxId, gmail)).toBe("uncertain");
    const calls = mb.sendCalls;
    for (let i = 0; i < MAX_AUTO_RECONCILE_ATTEMPTS - 2; i++) expect(await processOutbox(sql, outboxId, gmail)).toBe("uncertain");
    expect(await processOutbox(sql, outboxId, gmail)).toBe("needs_review");
    expect(mb.sendCalls).toBe(calls); // not one automatic resend
    expect(sentTo(mb, to)).toHaveLength(0);

    // The user checked Gmail's Sent folder: not there. The draft becomes sendable again with a fresh Message-ID.
    await resolveUncertainSend(sql, ws, user, outboxId, "confirmed_not_sent", gmail);
    expect((await sql`select status from email_drafts where id = ${draftId}`)[0].status).toBe("approved");
    const retry = await requestSend(sql, ws, user, draftId, accountId);
    const rows = await sql`select rfc_message_id, attempt_no from outbox_jobs where draft_id = ${draftId} and action = 'send' order by attempt_no`;
    expect(rows.map((r) => r.attempt_no)).toEqual([1, 2]);
    expect(rows[0].rfc_message_id).not.toBe(rows[1].rfc_message_id);
    expect(await processOutbox(sql, retry, gmail)).toBe("succeeded");
    expect(sentTo(mb, to)).toHaveLength(1);
  });

  it("refuses 'not sent' when the mailbox shows it was sent, and records a confirmed send without resending", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const gmail = asGmail(mb);
    const a = await newDraft();
    await approve(a.draftId);
    const o1 = await requestSend(sql, ws, user, a.draftId, accountId);
    mb.failNextSend = "timeout_after_commit";
    expect(await processOutbox(sql, o1, gmail)).toBe("uncertain");
    await expect(resolveUncertainSend(sql, ws, user, o1, "confirmed_not_sent", gmail)).rejects.toThrow(/Sent/);

    const b = await newDraft();
    await approve(b.draftId);
    const o2 = await requestSend(sql, ws, user, b.draftId, accountId);
    mb.failNextSend = "timeout_before_commit";
    expect(await processOutbox(sql, o2, gmail)).toBe("uncertain");
    await resolveUncertainSend(sql, ws, user, o2, "confirmed_sent", gmail); // e.g. sent from another device
    expect((await sql`select status from email_drafts where id = ${b.draftId}`)[0].status).toBe("sent");
    const dup = await checkDuplicateOutreach(sql, ws, b.to);
    expect(dup.allowed).toBe(false); // counts as contacted from now on
    await expect(requestSend(sql, ws, user, b.draftId, accountId)).rejects.toThrow();
  });
});

describe("F06 Gmail draft lifecycle", () => {
  it("reconciles an ambiguous draft create instead of creating a second copy", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    const outboxId = (await requestProviderDraft(sql, ws, draftId, accountId))!;
    mb.failNextDraft = "timeout_after_commit";
    expect(await processOutbox(sql, outboxId)).toBe("uncertain");
    const calls = mb.draftCreateCalls;
    expect(await processOutbox(sql, outboxId)).toBe("succeeded");
    expect(mb.draftCreateCalls).toBe(calls);
    expect(draftsTo(mb, to)).toHaveLength(1);
  });

  it("replaces the Gmail draft when the email is edited, but keeps a draft the user edited in Gmail", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    await processOutbox(sql, (await requestProviderDraft(sql, ws, draftId, accountId))!);
    expect(draftsTo(mb, to)).toHaveLength(1);

    await addDraftVersion(sql, ws, draftId, { subject: "Revised", body: "Revised body. ".repeat(20), generatedBy: "user", validation: ok });
    const [next] = await sql`select id from outbox_jobs where draft_id = ${draftId} and action = 'provider_draft' and status = 'pending'`;
    expect(await processOutbox(sql, next.id)).toBe("succeeded");
    expect(draftsTo(mb, to).map((m) => m.subject)).toEqual(["Revised"]); // old one retired

    const [active] = await sql`select provider_draft_id from outbox_jobs where draft_id = ${draftId} and mailbox_state = 'active'`;
    mb.editDraftInMailbox(active.provider_draft_id, "My own edits in Gmail");
    await addDraftVersion(sql, ws, draftId, { subject: "Third", body: "Third body. ".repeat(20), generatedBy: "user", validation: ok });
    const [third] = await sql`select id from outbox_jobs where draft_id = ${draftId} and action = 'provider_draft' and status = 'pending'`;
    await processOutbox(sql, third.id);
    expect(draftsTo(mb, to).map((m) => m.subject).sort()).toEqual(["Revised", "Third"]); // user's edited draft is never deleted
    const states = (await sql`select mailbox_state from outbox_jobs where draft_id = ${draftId} and action = 'provider_draft' order by created_at`).map((r) => r.mailbox_state);
    expect(states).toEqual(["retired", "kept_user_edited", "active"]);
  });

  it("an Atlas draft edited in Gmail is not mistaken for someone else's draft", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    await processOutbox(sql, (await requestProviderDraft(sql, ws, draftId, accountId))!);
    const [o] = await sql`select provider_draft_id from outbox_jobs where draft_id = ${draftId} and mailbox_state = 'active'`;
    mb.editDraftInMailbox(o.provider_draft_id, "tweaked in Gmail");
    const own = await checkDuplicateOutreach(sql, ws, to, { excludeDraftId: draftId, providers: [{ label: "gmail", provider: mb }] });
    expect(own.blockers).toEqual([]);
    const other = await checkDuplicateOutreach(sql, ws, to, { providers: [{ label: "gmail", provider: mb }] });
    expect(other.allowed).toBe(false);
  });

  it("retires the Gmail draft after Atlas sends, and after rejection", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const a = await newDraft();
    await processOutbox(sql, (await requestProviderDraft(sql, ws, a.draftId, accountId))!);
    await approve(a.draftId);
    expect(await processOutbox(sql, await requestSend(sql, ws, user, a.draftId, accountId))).toBe("succeeded");
    await retireMailboxDrafts(sql, ws, a.draftId); // what the queued draft.retire job does
    expect(draftsTo(mb, a.to)).toHaveLength(0);
    expect(sentTo(mb, a.to)).toHaveLength(1);

    const b = await newDraft();
    await processOutbox(sql, (await requestProviderDraft(sql, ws, b.draftId, accountId))!);
    await rejectDraft(sql, ws, user, b.draftId, "not a fit");
    await retireMailboxDrafts(sql, ws, b.draftId);
    expect(draftsTo(mb, b.to)).toHaveLength(0);
  });

  it("records a draft the user sent from Gmail as that project's sent email", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId } = await newDraft();
    await processOutbox(sql, (await requestProviderDraft(sql, ws, draftId, accountId))!);
    const [o] = await sql`select provider_draft_id from outbox_jobs where draft_id = ${draftId} and mailbox_state = 'active'`;
    mb.sendDraftFromMailbox(o.provider_draft_id);
    await syncAccount(sql, ws, accountId);
    expect((await sql`select status from email_drafts where id = ${draftId}`)[0].status).toBe("sent");
    const [s] = await sql`select project_id, source from sent_messages where draft_id = ${draftId}`;
    expect(s).toMatchObject({ project_id: projectId, source: "atlas" });
    expect((await sql`select 1 from follow_up_tasks where original_draft_id = ${draftId}`).length).toBe(1);
    await expect(requestSend(sql, ws, user, draftId, accountId)).rejects.toThrow();
  });
});

describe("F02 duplicate checks fail closed", () => {
  it("a mailbox lookup failure blocks outreach", async () => {
    const broken = asGmail(new SimulatedMailbox("x@simulated.test"));
    (broken as unknown as { search: () => Promise<never> }).search = async () => { throw new Error("Gmail unavailable"); };
    const r = await checkDuplicateOutreach(sql, ws, "fresh@example.edu", { providers: [{ label: "gmail", provider: broken }] });
    expect(r.allowed).toBe(false);
    expect(r.blockers.join(" ")).toMatch(/could not be checked/);
  });
});

describe("F17/F18 policy on every path", () => {
  it("research-only projects cannot create drafts; allowlist and suppression apply to drafts too", async () => {
    const ro = await createProject(sql, ws, user, { title: "RO", master_prompt: "x", execution_config: { provider: "simulated", mode: "research_only" } as never });
    await expect(newDraft(undefined, ro)).rejects.toBeInstanceOf(PolicyError);
    const al = await createProject(sql, ws, user, { title: "AL", master_prompt: "x", email_config: { allowed_recipient_domains: "gatech.edu" } as never, execution_config: { provider: "simulated" } as never });
    await expect(newDraft("someone@example.com", al)).rejects.toThrow(/allowed recipient domains/);
    await expect(newDraft("prof@cc.gatech.edu", al)).resolves.toBeTruthy();
    await suppressEmail(sql, ws, "nope@example.edu", "asked");
    await expect(newDraft("nope@example.edu")).rejects.toThrow(/do-not-contact/);
  });

  it("a queued send is held back, not failed, while outreach is paused", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const { draftId, to } = await newDraft();
    await approve(draftId);
    const outboxId = await requestSend(sql, ws, user, draftId, accountId);
    await sql`update workspaces set outreach_paused = true where id = ${ws}`;
    expect(await processOutbox(sql, outboxId)).toBe("noop");
    expect(sentTo(mb, to)).toHaveLength(0);
    expect((await sql`select status from email_drafts where id = ${draftId}`)[0].status).toBe("approved");
    await expect(requestSend(sql, ws, user, draftId, accountId)).rejects.toThrow(/paused/);
    await sql`update workspaces set outreach_paused = false where id = ${ws}`;
    expect(await processOutbox(sql, await requestSend(sql, ws, user, draftId, accountId))).toBe("succeeded");
  });

  it("changing a project to research-only stops a send that was already queued", async () => {
    const { draftId, to } = await newDraft();
    await approve(draftId);
    const outboxId = await requestSend(sql, ws, user, draftId, accountId);
    await updateProject(sql, ws, projectId, { execution_config: { provider: "simulated", mode: "research_only" } as never });
    try {
      expect(await processOutbox(sql, outboxId)).toBe("failed");
      expect(sentTo(simulatedMailbox(MAILBOX), to)).toHaveLength(0);
    } finally {
      await updateProject(sql, ws, projectId, { execution_config: { provider: "simulated", mode: "research_with_approved_outreach" } as never });
    }
  });
});

describe("F12 per-project history search is complete and resumable", () => {
  it("pages through more than 200 messages, survives an interruption, and links threads for review", async () => {
    const { runBackfill } = await import("../src/email/backfill");
    const addr = "history@simulated.test";
    const acc = await connectSimulatedAccount(sql, ws, addr);
    const mb = simulatedMailbox(addr);
    for (let i = 0; i < 450; i++) mb.receive({ from: `prof${i}@uni.edu`, subject: `Lab position ${i}`, body: "Thanks for reaching out" });
    const p = await createProject(sql, ws, user, { title: "History", master_prompt: "x", email_config: { historical_search_query: "lab position" } as never, execution_config: { provider: "simulated" } as never });
    // Interrupt partway through the second page.
    const real = mb.getMessage.bind(mb);
    let calls = 0;
    mb.getMessage = async (id: string) => { if (++calls === 150) throw new Error("connection reset"); return real(id); };
    await expect(runBackfill(sql, ws, acc, p)).rejects.toThrow("connection reset");
    let [b] = await sql`select * from mail_backfill where account_id = ${acc} and project_id = ${p}`;
    expect(b).toMatchObject({ status: "error", scanned: 100 });
    mb.getMessage = real;
    while (!(await runBackfill(sql, ws, acc, p)).done) { /* next job */ }
    [b] = await sql`select * from mail_backfill where account_id = ${acc} and project_id = ${p}`;
    expect(b).toMatchObject({ status: "done", scanned: 450 });
    const [{ msgs }] = await sql`select count(*)::int as msgs from email_messages where account_id = ${acc}`;
    expect(msgs).toBe(450); // nothing stored twice
    const [{ linked }] = await sql`select count(*)::int as linked from thread_project_links l join email_threads t on t.id = l.thread_id where l.project_id = ${p} and t.needs_review`;
    expect(linked).toBe(450);
    await sql`update email_accounts set status = 'disconnected' where id = ${acc}`;
  });
});

describe("F13 already-stored mail is still associated", () => {
  it("a message stored before the contact was known is linked once the contact joins a project", async () => {
    const { storeMessage } = await import("../src/email/sync");
    const { upsertContact, linkProjectContact } = await import("../src/domain/contacts");
    const mb = simulatedMailbox(MAILBOX);
    const m = mb.receive({ from: "early.bird@uni.edu", subject: "Hello from before", body: "We spoke at the conference." });
    await storeMessage(sql, ws, accountId, MAILBOX, m, { historical: true });
    const [t] = await sql`select id from email_threads where provider_thread_id = ${m.threadId}`;
    expect((await sql`select 1 from thread_project_links where thread_id = ${t.id}`).length).toBe(0);
    const { contactId } = await upsertContact(sql, ws, { fullName: "Early Bird", email: "early.bird@uni.edu" });
    await linkProjectContact(sql, projectId, contactId, {});
    const again = await storeMessage(sql, ws, accountId, MAILBOX, m, { historical: true });
    expect(again.stored).toBe(false);
    const [l] = await sql`select project_id from thread_project_links where thread_id = ${t.id}`;
    expect(l.project_id).toBe(projectId);
  });
});

describe("F18 Pause all is durable", () => {
  it("stops sends, follow-ups and runs, and restores queued drafts to approved", async () => {
    const { pauseAllOutreach, resumeAllOutreach, startProject } = await import("../src/workflow/runs");
    const { scanFollowUps } = await import("../src/workflow/handlers");
    const p = await createProject(sql, ws, user, { title: "Pausable", master_prompt: "x", email_config: { account_id: accountId } as never, execution_config: { provider: "simulated", mode: "research_with_approved_outreach" } as never });
    await startProject(sql, ws, p);
    const { draftId, to } = await newDraft(undefined, p);
    await approve(draftId);
    const outboxId = await requestSend(sql, ws, user, draftId, accountId);
    // a follow-up that is due
    const sent = await newDraft(undefined, p);
    await approve(sent.draftId);
    await processOutbox(sql, await requestSend(sql, ws, user, sent.draftId, accountId));
    await sql`update follow_up_tasks set due_at = now() - interval '1 day' where original_draft_id = ${sent.draftId}`;

    await pauseAllOutreach(sql, ws, user);
    expect((await sql`select status from outbox_jobs where id = ${outboxId}`)[0].status).toBe("cancelled");
    expect((await sql`select status from email_drafts where id = ${draftId}`)[0].status).toBe("approved");
    expect((await sql`select status from ai_runs where project_id = ${p}`)[0].status).toBe("paused");
    expect(await processOutbox(sql, outboxId)).toBe("noop");
    await scanFollowUps(sql, ws, {});
    expect((await sql`select status from follow_up_tasks where original_draft_id = ${sent.draftId}`)[0].status).toBe("pending"); // nothing drafted
    await expect(requestSend(sql, ws, user, draftId, accountId)).rejects.toThrow(/paused/);
    expect(sentTo(simulatedMailbox(MAILBOX), to)).toHaveLength(0);

    await resumeAllOutreach(sql, ws);
    expect(await processOutbox(sql, await requestSend(sql, ws, user, draftId, accountId))).toBe("succeeded");
  });
});


describe("account binding", () => {
  it("rejects a different mailbox for a project's approved email or Gmail draft", async () => {
    const other = await connectSimulatedAccount(sql, ws, "other-owner-mailbox@simulated.test");
    try {
      const { draftId } = await newDraft();
      await expect(requestProviderDraft(sql, ws, draftId, other)).rejects.toThrow(/selected for this project/);
      await approve(draftId);
      await expect(requestSend(sql, ws, user, draftId, other)).rejects.toThrow(/selected for this project/);
      expect((await sql`select id from outbox_jobs where draft_id = ${draftId}`).length).toBe(0);
    } finally {
      await sql`update email_accounts set status = 'disconnected' where id = ${other}`;
    }
  });
});

describe("mailbox safety (second audit)", () => {
  const two = async () => {
    const a = await connectSimulatedAccount(sql, ws, `a${++n}@simulated.test`);
    const b = await connectSimulatedAccount(sql, ws, `b${n}@simulated.test`);
    const p = await createProject(sql, ws, user, { title: `Two mailboxes ${n}`, master_prompt: "x",
      email_config: { account_id: a, daily_send_limit: 50 } as never, execution_config: { provider: "simulated", mode: "research_with_approved_outreach" } as never });
    return { a, b, p, mbA: simulatedMailbox(`a${n}@simulated.test`), mbB: simulatedMailbox(`b${n}@simulated.test`) };
  };

  it("a queued send whose mailbox lost access is not sent from any mailbox and goes back to approved", async () => {
    const { a, p, mbA, mbB } = await two();
    const { draftId, to } = await newDraft(undefined, p);
    await approve(draftId);
    const outboxId = await requestSend(sql, ws, user, draftId, a);
    await sql`update email_accounts set status = 'reauth_required' where id = ${a}`;
    expect(await processOutbox(sql, outboxId)).toBe("failed");
    expect(sentTo(mbA, to)).toHaveLength(0);
    expect(sentTo(mbB, to)).toHaveLength(0);
    expect((await sql`select status from email_drafts where id = ${draftId}`)[0].status).toBe("approved");
    expect((await sql`select status from outbox_jobs where id = ${outboxId}`)[0].status).toBe("cancelled");
  });

  it("if the project's mailbox changes after a send is queued, the worker refuses instead of using either", async () => {
    const { a, b, p, mbA, mbB } = await two();
    const { draftId, to } = await newDraft(undefined, p);
    await approve(draftId);
    const outboxId = await requestSend(sql, ws, user, draftId, a);
    await updateProject(sql, ws, p, { email_config: { account_id: b, daily_send_limit: 50 } } as never);
    expect(await processOutbox(sql, outboxId)).toBe("failed");
    expect(sentTo(mbA, to).length + sentTo(mbB, to).length).toBe(0);
  });

  it("disconnecting a mailbox returns its queued sends to approved", async () => {
    const { a, p } = await two();
    const { draftId } = await newDraft(undefined, p);
    await approve(draftId);
    await requestSend(sql, ws, user, draftId, a);
    await disconnectEmailAccount(sql, ws, a);
    expect((await sql`select status from email_drafts where id = ${draftId}`)[0].status).toBe("approved");
  });

  it("an unconfirmed Gmail draft create is checked again, never blindly duplicated, then handed to the user", async () => {
    const mb = simulatedMailbox(MAILBOX);
    const gmail = asGmail(mb);
    const { draftId, to } = await newDraft();
    const outboxId = (await requestProviderDraft(sql, ws, draftId, accountId))!;
    mb.failNextDraft = "timeout_before_commit"; // Gmail never saved it, but Atlas can't know that
    expect(await processOutbox(sql, outboxId, gmail)).toBe("uncertain");
    const calls = mb.draftCreateCalls;
    let r = "uncertain", checks = 0;
    while (r === "uncertain" && checks < 20) { r = await processOutbox(sql, outboxId, gmail); checks++; }
    expect(r).toBe("needs_review");
    expect(checks).toBe(MAX_DRAFT_RECONCILE_ATTEMPTS - 1);
    expect(mb.draftCreateCalls).toBe(calls); // no second create while unsure
    // The user checked Gmail, found nothing, and asks again: a fresh job saves it once.
    const again = (await requestProviderDraft(sql, ws, draftId, accountId))!;
    expect(again).not.toBe(outboxId);
    expect(await processOutbox(sql, again, gmail)).toBe("succeeded");
    expect(draftsTo(mb, to)).toHaveLength(1);
  });

  it("a mailbox that can't be checked is 'unavailable', not a past conversation", async () => {
    const dup = await checkDuplicateOutreach(sql, ws, "fresh-person@example.edu", { unavailable: ["Gmail x@example.com"] });
    expect(dup.allowed).toBe(false);
    expect(dup.existingRelationship).toBe(false);
    expect(dup.unavailable).toEqual(["Gmail x@example.com"]);
  });
});
