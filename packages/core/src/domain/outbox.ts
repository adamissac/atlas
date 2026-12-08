import type { Db, Sql } from "../db/client";
import { getDocumentVersionBytes } from "./documents";
import { checkDuplicateOutreach } from "./dedupe";
import { getValidApproval } from "./drafts";
import { audit, emitEvent, notify } from "./events";
import { normalizeEmail } from "./normalize";
import { assertOutreachAllowed, PolicyError } from "./policy";
import { enqueue } from "../workflow/queue";
import { getEmailAccount, listEmailAccounts, markAccountError, providerFor } from "../email/accounts";
import { newRfcMessageId } from "../email/mime";
import { type EmailProvider, type MailboxDraft, ProviderError } from "../email/types";

/** After this many automatic reconciliation checks, an uncertain send waits for the user to resolve it. */
export const MAX_AUTO_RECONCILE_ATTEMPTS = 12;
/** Checks for an ambiguous mailbox-draft create before handing it to the user (about 5 minutes with the worker's 60 s retry). */
export const MAX_DRAFT_RECONCILE_ATTEMPTS = 6;
/** Most emails outside any project (replies, one-offs) that can go out in 24 hours. */
export const STANDALONE_DAILY_LIMIT = 25;

/** Replies belong to the original mailbox; other emails belong to the project's selected mailbox, or a standalone email's own. */
async function assertDraftAccount(sql: Db, workspaceId: string, draft: { reply_to_thread_id?: string | null; project_id?: string | null; email_config?: { account_id?: string } | null }, accountId: string) {
  if (draft.reply_to_thread_id) {
    const [thread] = await sql`select account_id from email_threads where id = ${draft.reply_to_thread_id} and workspace_id = ${workspaceId}`;
    if (!thread || thread.account_id !== accountId) throw new Error("Use the mailbox that owns this conversation.");
  } else if (draft.email_config?.account_id && draft.email_config.account_id !== accountId) {
    throw new Error(draft.project_id ? "Use the email account selected for this project." : "Use the mailbox chosen for this email.");
  }
}

/**
 * Transactional outbox. The HTTP request only records intent (an outbox row with an idempotency key derived
 * from the immutable draft version); the worker performs the provider call and reconciles ambiguous results.
 */
export async function requestSend(sql: Sql, workspaceId: string, userId: string, draftId: string, accountId: string, opts: { expectedVersion?: number } = {}) {
  return sql.begin(async (tx) => {
    const [d] = await tx`select d.*, coalesce(p.email_config, jsonb_strip_nulls(jsonb_build_object('account_id', d.account_id))) as email_config, p.execution_config from email_drafts d left join projects p on p.id = d.project_id
      where d.id = ${draftId} and d.workspace_id = ${workspaceId} for update of d`;
    if (!d) throw new Error("Draft not found");
    // Sends are counted against a daily limit: serialize them per project, or per workspace for standalone emails.
    if (d.project_id) await tx`select 1 from projects where id = ${d.project_id} for update`;
    else await tx`select pg_advisory_xact_lock(hashtext(${`atlas-standalone-send:${workspaceId}`}))`;
    // The person pressed Send on one version. If the email changed in between (an edit in another tab, a rewrite that
    // just finished), nothing is queued: they look at the new version first.
    if (opts.expectedVersion !== undefined && d.current_version !== opts.expectedVersion) throw new Error("This email changed since you saw it. Look at the new version first.");
    if (d.status !== "approved") throw new Error(`Only approved drafts can be sent (current status: ${d.status}).`);
    const approval = await getValidApproval(tx, draftId);
    if (!approval) throw new Error("No valid approval for the current version. Re-approve the draft.");
    const [cur] = await tx`select to_email from draft_versions where draft_id = ${draftId} and version = ${d.current_version}`;
    await assertOutreachAllowed(tx, { workspaceId, projectId: d.project_id, email: cur.to_email, contactId: d.contact_id, forSend: true });
    await assertDraftAccount(tx, workspaceId, { reply_to_thread_id: d.reply_to_thread_id, project_id: d.project_id, email_config: d.email_config }, accountId);
    const account = await getEmailAccount(tx, workspaceId, accountId);
    if (account.status !== "connected") throw new Error(`Sending account ${account.email} is ${account.status}.`);
    if (d.project_id) {
      const limit = Number(d.email_config?.daily_send_limit ?? 10);
      const [{ n }] = await tx`select count(*)::int as n from sent_messages where project_id = ${d.project_id} and source = 'atlas' and sent_at > now() - interval '24 hours'`;
      const [{ q }] = await tx`select count(*)::int as q from outbox_jobs o join email_drafts e on e.id = o.draft_id where e.project_id = ${d.project_id} and o.action = 'send' and o.status in ('pending','in_progress','uncertain')`;
      if (n + q >= limit) throw new Error(`Daily sending limit for this project (${limit}) reached.`);
    } else {
      // Emails outside any project are ones the owner asked for one at a time; a daily cap still stops a runaway.
      const [{ n }] = await tx`select count(*)::int as n from sent_messages s join email_drafts e on e.id = s.draft_id
        where s.workspace_id = ${workspaceId} and e.project_id is null and s.source = 'atlas' and s.sent_at > now() - interval '24 hours'`;
      const [{ q }] = await tx`select count(*)::int as q from outbox_jobs o join email_drafts e on e.id = o.draft_id
        where o.workspace_id = ${workspaceId} and e.project_id is null and o.action = 'send' and o.status in ('pending','in_progress','uncertain')`;
      if (n + q >= STANDALONE_DAILY_LIMIT) throw new Error(`Daily limit for emails outside a project (${STANDALONE_DAILY_LIMIT}) reached.`);
    }
    const [v] = await tx`select id from draft_versions where draft_id = ${draftId} and version = ${d.current_version}`;
    // A version can only be re-submitted after the user confirmed an earlier uncertain attempt was NOT sent.
    const prior = await tx`select status, resolution from outbox_jobs where draft_version_id = ${v.id} and action = 'send'`;
    if (prior.some((r) => r.status !== "failed" && r.status !== "cancelled")) throw new Error("This exact version has already been submitted for sending.");
    const attemptNo = prior.length + 1;
    const key = attemptNo === 1 ? `send:${v.id}` : `send:${v.id}:${attemptNo}`;
    const [o] = await tx`insert into outbox_jobs (workspace_id, draft_id, draft_version_id, email_account_id, action, idempotency_key, rfc_message_id, attempt_no)
      values (${workspaceId}, ${draftId}, ${v.id}, ${accountId}, 'send', ${key}, ${newRfcMessageId(v.id.replace(/-/g, "") + (attemptNo > 1 ? `.${attemptNo}` : ""))}, ${attemptNo})
      on conflict (idempotency_key) do nothing returning id`;
    if (!o) throw new Error("This exact version has already been submitted for sending.");
    await tx`update email_drafts set status = 'queued', updated_at = now() where id = ${draftId}`;
    await enqueue(tx, { workspaceId, projectId: d.project_id, type: "outbox.process", payload: { outboxId: o.id }, priority: 10, idempotencyKey: `outbox:${o.id}` });
    await audit(tx, { workspaceId, userId, action: "email.send_requested", entity: "draft", entityId: draftId });
    return o.id as string;
  });
}

/** Save the current version as a mailbox draft (never sends). Does not require approval. */
export async function requestProviderDraft(sql: Sql, workspaceId: string, draftId: string, accountId: string) {
  return sql.begin(async (tx) => {
    const [d] = await tx`select d.*, coalesce(p.email_config, jsonb_strip_nulls(jsonb_build_object('account_id', d.account_id))) as email_config from email_drafts d left join projects p on p.id = d.project_id where d.id = ${draftId} and d.workspace_id = ${workspaceId}`;
    if (!d) throw new Error("Draft not found");
    await assertDraftAccount(tx, workspaceId, { reply_to_thread_id: d.reply_to_thread_id, project_id: d.project_id, email_config: d.email_config }, accountId);
    const account = await getEmailAccount(tx, workspaceId, accountId);
    if (account.status !== "connected") throw new Error("Selected email account is not connected.");
    const [cv] = await tx`select to_email from draft_versions where draft_id = ${draftId} and version = ${d.current_version}`;
    await assertOutreachAllowed(tx, { workspaceId, projectId: d.project_id, email: cv.to_email, contactId: d.contact_id });
    const [v] = await tx`select id from draft_versions where draft_id = ${draftId} and version = ${d.current_version}`;
    // One live mailbox-draft job per version and mailbox; a failed or cancelled one can be retried.
    const prior = await tx`select status from outbox_jobs where draft_version_id = ${v.id} and email_account_id = ${accountId} and action = 'provider_draft'`;
    if (prior.some((p) => ["pending", "in_progress", "uncertain", "succeeded"].includes(p.status))) return null;
    const key = `pdraft:${v.id}:${accountId}:${prior.length + 1}`;
    const [o] = await tx`insert into outbox_jobs (workspace_id, draft_id, draft_version_id, email_account_id, action, idempotency_key, rfc_message_id)
      values (${workspaceId}, ${draftId}, ${v.id}, ${accountId}, 'provider_draft', ${key}, ${newRfcMessageId("d" + v.id.replace(/-/g, ""))})
      on conflict (idempotency_key) do nothing returning id`;
    if (!o) return null;
    await enqueue(tx, { workspaceId, projectId: d.project_id, type: "outbox.process", payload: { outboxId: o.id }, priority: 20, idempotencyKey: `outbox:${o.id}` });
    return o.id as string;
  });
}

async function loadOutgoing(sql: Db, o: Record<string, any>) {
  const [v] = await sql`select v.*, d.workspace_id, d.project_id, d.contact_id, d.kind, d.reply_to_thread_id, coalesce(p.email_config, jsonb_strip_nulls(jsonb_build_object('account_id', d.account_id))) as email_config, p.execution_config
    from draft_versions v join email_drafts d on d.id = v.draft_id left join projects p on p.id = d.project_id where v.id = ${o.draft_version_id}`;
  const atts = await sql`select * from draft_attachments where draft_version_id = ${v.id}`;
  const attachments = [];
  for (const a of atts) {
    const f = await getDocumentVersionBytes(sql, v.workspace_id, a.document_version_id); // verifies sha256
    if (f.sha256 !== a.sha256) throw new Error(`Attachment ${a.filename} changed since approval`);
    attachments.push({ filename: a.filename, mimeType: a.mime_type, data: f.data });
  }
  let threadId: string | undefined, inReplyTo: string | undefined, references: string | undefined;
  if (v.reply_to_thread_id) {
    const [t] = await sql`select t.provider_thread_id, m.rfc_message_id, m.references_header from email_threads t
      left join lateral (select * from email_messages where thread_id = t.id order by sent_at desc limit 1) m on true where t.id = ${v.reply_to_thread_id}`;
    threadId = t?.provider_thread_id;
    inReplyTo = t?.rfc_message_id ?? undefined;
    references = [t?.references_header, t?.rfc_message_id].filter(Boolean).join(" ") || undefined;
  }
  const [profile] = await sql`select full_name from user_profiles where workspace_id = ${v.workspace_id}`;
  return { v, attachments, threadId, inReplyTo, references, fromName: v.email_config?.sender_name || profile?.full_name || undefined };
}

async function recordSent(sql: Db, o: Record<string, any>, v: Record<string, any>, account: { id: string }, res: { messageId: string | null; threadId: string | null }) {
  await sql`update outbox_jobs set status = 'succeeded', provider_message_id = ${res.messageId}, provider_thread_id = ${res.threadId}, updated_at = now() where id = ${o.id}`;
  await sql`insert into sent_messages (workspace_id, project_id, contact_id, draft_id, email_account_id, to_email_normalized, subject, provider_message_id, provider_thread_id, rfc_message_id, source)
    values (${o.workspace_id}, ${v.project_id}, ${v.contact_id}, ${o.draft_id}, ${account.id}, ${normalizeEmail(v.to_email)}, ${v.subject}, ${res.messageId}, ${res.threadId}, ${o.rfc_message_id}, 'atlas')
    on conflict do nothing`;
  await sql`update email_drafts set status = 'sent', updated_at = now() where id = ${o.draft_id}`;
  if (v.contact_id && v.project_id) {
    await sql`update project_contacts set status = 'sent', next_action = 'Await reply', updated_at = now() where project_id = ${v.project_id} and contact_id = ${v.contact_id}`;
  }
  // Link the provider thread to the project deterministically, so replies land in the right project inbox.
  if (res.threadId) {
    const [t] = await sql`insert into email_threads (workspace_id, account_id, provider_thread_id, subject, last_message_at)
      values (${o.workspace_id}, ${account.id}, ${res.threadId}, ${v.subject}, now())
      on conflict (account_id, provider_thread_id) do update set last_message_at = now() returning id`;
    if (v.project_id) await sql`insert into thread_project_links (thread_id, project_id, source) values (${t.id}, ${v.project_id}, 'provider_thread') on conflict do nothing`;
  }
  if (v.kind === "initial" && v.project_id) {
    const days = Number(v.email_config?.follow_up_days ?? 0);
    if (days > 0) {
      await sql`insert into follow_up_tasks (workspace_id, project_id, contact_id, original_draft_id, due_at)
        values (${o.workspace_id}, ${v.project_id}, ${v.contact_id}, ${o.draft_id}, now() + ${days + " days"}::interval) on conflict do nothing`;
    }
  }
  // The Gmail drafts Atlas saved for this email are now obsolete; retire the unmodified ones.
  await enqueue(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "draft.retire", payload: { draftId: o.draft_id }, idempotencyKey: `retire-after-send:${o.id}`, priority: 40 });
  // Pull the sent message into the inbox promptly instead of waiting for the periodic sync.
  await enqueue(sql, { workspaceId: o.workspace_id, type: "mail.sync", payload: { accountId: account.id }, idempotencyKey: `sync-after-send:${o.id}`, priority: 20, runAt: new Date(Date.now() + 5000) });
  await emitEvent(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "email.sent", message: `Email sent to ${v.to_email}: “${v.subject}”`, metadata: { draftId: o.draft_id, providerMessageId: res.messageId } });
}

async function mailboxBlock(sql: Db, o: Row, account: Row): Promise<string | null> {
  if (account.status !== "connected") return `${account.email} is ${account.status === "reauth_required" ? "signed out (reconnect it in Integrations)" : account.status}`;
  const [d] = await sql`select d.reply_to_thread_id, d.project_id, coalesce(p.email_config, jsonb_strip_nulls(jsonb_build_object('account_id', d.account_id))) as email_config from email_drafts d left join projects p on p.id = d.project_id where d.id = ${o.draft_id}`;
  try {
    await assertDraftAccount(sql, o.workspace_id, d ?? {}, o.email_account_id);
  } catch (e) {
    return (e as Error).message;
  }
  return null;
}

/** The job's mailbox can't be used: stop without touching any other mailbox. An uncertain send stays uncertain. */
async function blockOutbox(sql: Db, o: Row, reason: string) {
  if (o.prev_status === "uncertain") {
    await sql`update outbox_jobs set status = 'uncertain', last_error = ${"Can't check yet: " + reason}, updated_at = now() where id = ${o.id}`;
    return "uncertain" as const;
  }
  await sql`update outbox_jobs set status = 'cancelled', last_error = ${reason}, updated_at = now() where id = ${o.id}`;
  if (o.action === "send") await sql`update email_drafts set status = 'approved', updated_at = now() where id = ${o.draft_id} and status in ('queued','sending')`;
  const [d] = await sql`select project_id from email_drafts where id = ${o.draft_id}`;
  const what = o.action === "send" ? "Email not sent" : "Not saved to Gmail drafts";
  await emitEvent(sql, { workspaceId: o.workspace_id, projectId: d?.project_id, type: "email.blocked", severity: "warning", message: `${what}: ${reason}`, metadata: { draftId: o.draft_id } });
  await notify(sql, { workspaceId: o.workspace_id, kind: "email.blocked", title: what, body: reason, link: `/approvals?draft=${o.draft_id}` });
  return "failed" as const;
}

/**
 * Process one outbox row. Rules:
 *  - never resend if the row already succeeded
 *  - if a previous attempt is 'uncertain' (timeout / 5xx after submission), reconcile with the provider by
 *    Message-ID BEFORE any retry; only resend if the provider definitively has no such message
 *  - re-verify approval hash and duplicate status immediately before sending
 */
export async function processOutbox(sql: Sql, outboxId: string, providerOverride?: EmailProvider): Promise<"succeeded" | "uncertain" | "needs_review" | "failed" | "noop" | "retry"> {
  const [o] = await sql`
    with prev as (
      -- an 'in_progress' row older than 5 minutes means the worker died mid-call: treat it as uncertain
      select id, case when status = 'in_progress' then 'uncertain' else status end as status from outbox_jobs
      where id = ${outboxId} and (status in ('pending','uncertain') or (status = 'in_progress' and updated_at < now() - interval '5 minutes'))
      for update)
    update outbox_jobs o set status = 'in_progress', attempts = o.attempts + 1, updated_at = now()
    from prev where o.id = prev.id
    returning o.*, prev.status as prev_status`;
  if (!o) return "noop";
  const account = await getEmailAccount(sql, o.workspace_id, o.email_account_id);
  // The mailbox must still be connected and still be the right one for this draft. Never switch mailboxes.
  const blocked = await mailboxBlock(sql, o, account);
  if (blocked) return blockOutbox(sql, o, blocked);
  const provider = providerOverride ?? providerFor(sql, account);
  const { v, attachments, threadId, inReplyTo, references, fromName } = await loadOutgoing(sql, o);
  const msg = { from: account.email, fromName, to: v.to_email, subject: v.subject, bodyText: v.body_text, rfcMessageId: o.rfc_message_id, attachments, threadId, inReplyTo, references };

  const fail = async (reason: string) => {
    await sql`update outbox_jobs set status = 'failed', last_error = ${reason}, updated_at = now() where id = ${o.id}`;
    await sql`update email_drafts set status = 'failed', updated_at = now() where id = ${o.draft_id} and status in ('queued','sending','uncertain')`;
    await emitEvent(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "email.failed", severity: "error", message: `Email to ${v.to_email} not sent: ${reason}`, metadata: { draftId: o.draft_id } });
    await notify(sql, { workspaceId: o.workspace_id, kind: "email.failed", title: "Email not sent", body: reason, link: `/approvals?draft=${o.draft_id}` });
    return "failed" as const;
  };

  // Not sent, and not a failure: the email goes back to approved (its approval stands) and the person is told why.
  const hold = async (reason: string) => {
    await sql`update outbox_jobs set status = 'cancelled', last_error = ${reason}, updated_at = now() where id = ${o.id}`;
    await sql`update email_drafts set status = 'approved', updated_at = now() where id = ${o.draft_id} and status in ('queued','sending','uncertain')`;
    await emitEvent(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "email.held", severity: "warning", message: `Email to ${v.to_email} not sent yet: ${reason}`, metadata: { draftId: o.draft_id } });
    await notify(sql, { workspaceId: o.workspace_id, kind: "email.held", title: "Email not sent yet", body: reason, link: `/approvals?draft=${o.draft_id}` });
    return "noop" as const;
  };

  if (o.action === "provider_draft") return processProviderDraft(sql, o, v, account, provider, msg, attachments.length);

  // ── send ──
  if (o.prev_status === "uncertain" || o.attempts > 1) {
    let found: { messageId: string; threadId: string } | null;
    try {
      found = await provider.findOwnSent(o.rfc_message_id, v.to_email);
    } catch (e) {
      await sql`update outbox_jobs set status = 'uncertain', last_error = ${"Reconciliation failed: " + (e as Error).message.slice(0, 300)}, updated_at = now() where id = ${o.id}`;
      return "uncertain";
    }
    if (found) {
      await sql.begin(async (tx) => { await recordSent(tx, o, v, account, found!); });
      await emitEvent(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "email.reconciled", message: `Confirmed earlier ambiguous send to ${v.to_email}; not resending.` });
      return "succeeded";
    }
    if (o.prev_status === "uncertain" && provider.kind !== "simulated") {
      // Never resend automatically: the provider may have accepted it without indexing it yet.
      const giveUp = o.attempts >= MAX_AUTO_RECONCILE_ATTEMPTS;
      await sql`update outbox_jobs set status = 'uncertain', last_error = ${giveUp ? "Still not found in Sent after repeated checks. Check Gmail's Sent folder and resolve it in Approvals." : "Not in Sent yet; checking again. Automatic resend is disabled."}, updated_at = now() where id = ${o.id}`;
      if (giveUp) {
        await notify(sql, { workspaceId: o.workspace_id, kind: "email.uncertain", title: "Check whether an email was sent", body: v.to_email, link: `/approvals?draft=${o.draft_id}` });
        return "needs_review";
      }
      return "uncertain";
    }
  }

  // Atlas's own Gmail copies of this email: one sent from Gmail is recorded and never sent again; one changed in Gmail
  // means the person is working on it there, so Atlas doesn't send a second version from here.
  let copies: Awaited<ReturnType<typeof mailboxCopies>>;
  try {
    copies = await mailboxCopies(sql, o, v, account, provider);
  } catch (e) {
    return hold(`Atlas couldn't look at your Gmail copy of this email (${(e as Error).message.slice(0, 150)}). Press Send again in a minute.`);
  }
  if (copies.sent) {
    await sql.begin(async (tx) => {
      await recordSent(tx, o, v, account, copies.sent!.result);
      await tx`update outbox_jobs set mailbox_state = 'sent_from_mailbox', updated_at = now() where id = ${copies.sent!.copyId}`;
    });
    await emitEvent(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "email.sent_from_mailbox", message: `You already sent the email to ${v.to_email} from Gmail. Atlas recorded it and did not send it again.`, metadata: { draftId: o.draft_id } });
    return "succeeded";
  }
  if (copies.edited) return hold("Your Gmail copy of this email was changed in Gmail. Send that one from Gmail, or delete it there, then press Send in Atlas.");

  const approval = await getValidApproval(sql, o.draft_id);
  if (!approval || approval.draft_version_id !== o.draft_version_id) return fail("Approval no longer matches this version.");
  try {
    await assertOutreachAllowed(sql, { workspaceId: o.workspace_id, projectId: v.project_id, email: v.to_email, contactId: v.contact_id, forSend: true });
  } catch (e) {
    if (!(e instanceof PolicyError)) throw e;
    if (e.code === "paused") {
      // Not a failure: put it back as approved so the user can send it after resuming.
      await sql`update outbox_jobs set status = 'cancelled', last_error = ${e.message}, updated_at = now() where id = ${o.id}`;
      await sql`update email_drafts set status = 'approved', updated_at = now() where id = ${o.draft_id} and status in ('queued','sending')`;
      return "noop";
    }
    return fail(e.message);
  }
  if (v.kind === "follow_up") {
    // They may have answered between drafting and sending: a follow-up to someone who replied is never sent.
    const [orig] = await sql`select s.sent_at from sent_messages s join email_threads t on t.provider_thread_id = s.provider_thread_id and t.account_id = s.email_account_id
      where t.id = ${v.reply_to_thread_id} and s.workspace_id = ${o.workspace_id} order by s.sent_at limit 1`;
    const [r] = await sql`select 1 from email_messages m where m.workspace_id = ${o.workspace_id} and m.direction = 'inbound'
      and coalesce(m.classification, '') not in ('automatic_response', 'delivery_failure')
      and (m.thread_id = ${v.reply_to_thread_id} or (lower(m.from_email) = ${String(v.to_email).toLowerCase()} and m.sent_at > ${orig?.sent_at ?? new Date()})) limit 1`;
    if (r) return fail("They replied, so this follow-up was not sent.");
    const [bounced] = await sql`select 1 from email_messages m where m.workspace_id = ${o.workspace_id} and m.classification = 'delivery_failure'
      and (m.thread_id = ${v.reply_to_thread_id} or (m.sent_at > ${orig?.sent_at ?? new Date()} and m.body_text ilike ${"%" + normalizeEmail(v.to_email) + "%"})) limit 1`;
    if (bounced) return fail("The first email bounced, so this follow-up was not sent.");
  }
  if (v.kind === "initial") {
    // The same coverage as when the email was written: every mailbox not removed. One that is signed out can't be checked,
    // so the email waits instead of going out with less checked than before.
    const all = await listEmailAccounts(sql, o.workspace_id);
    const label = (a: { provider: string; email: string }) => (a.provider === "mock" ? "Simulated mailbox" : `Gmail ${a.email}`);
    const ready = all.filter((a) => a.status === "connected");
    const providers = await Promise.all(ready.map(async (a) => ({ label: label(a), provider: a.id === account.id ? provider : providerFor(sql, await getEmailAccount(sql, o.workspace_id, a.id)) })));
    const unavailable = all.filter((a) => a.status !== "connected").map(label);
    const dup = await checkDuplicateOutreach(sql, o.workspace_id, v.to_email, { excludeDraftId: o.draft_id, providers, unavailable });
    if (!dup.allowed && dup.unavailable.length && dup.blockers.length === dup.unavailable.length) {
      return hold(`Couldn't check ${dup.unavailable.join(", ")} for past emails to ${v.to_email}. Reconnect it in Settings › Mailboxes, then press Send again.`);
    }
    if (!dup.allowed) return fail(`Duplicate check failed at send time: ${dup.blockers.join(" ")}`);
  }

  const [currentAccount] = await sql`select status from email_accounts where id = ${account.id} and workspace_id = ${o.workspace_id}`;
  if (currentAccount?.status !== "connected") return fail("Sending account is not connected.");
  await sql`update email_drafts set status = 'sending', updated_at = now() where id = ${o.draft_id}`;
  let accepted = false;
  try {
    const res = await provider.send(msg);
    accepted = true;
    await sql.begin(async (tx) => { await recordSent(tx, o, v, account, res); });
    return "succeeded";
  } catch (e) {
    if (accepted || (e instanceof ProviderError && e.ambiguous)) {
      await sql`update outbox_jobs set status = 'uncertain', last_error = ${(e as Error).message.slice(0, 500)}, updated_at = now() where id = ${o.id}`;
      await sql`update email_drafts set status = 'uncertain', updated_at = now() where id = ${o.draft_id}`;
      await emitEvent(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "email.uncertain", severity: "warning", message: `Send to ${v.to_email} timed out; will reconcile with the mailbox before any retry.` });
      return "uncertain";
    }
    if (e instanceof ProviderError && e.kind === "rate_limit") {
      await sql`update outbox_jobs set status = 'pending', last_error = 'Rate limited', updated_at = now() where id = ${o.id}`;
      await sql`update email_drafts set status = 'queued' where id = ${o.draft_id}`;
      return "retry";
    }
    if (e instanceof ProviderError && e.kind === "auth") await markAccountError(sql, account, e);
    return fail((e as Error).message.slice(0, 300));
  }
}

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Atlas's own Gmail copies of an email (any version), looked at right before it is sent:
 *  - sent: a copy is gone from Drafts and a message to the same person was sent in its thread after the copy was made.
 *    The person sent it from Gmail; Atlas records that send instead of sending again.
 *  - edited: a copy is still a draft but no longer the message Atlas made: the person changed it in Gmail.
 * A copy in a mailbox that needs reconnecting can't be looked at; it is reported as an error, so nothing is sent blind.
 */
async function mailboxCopies(sql: Db, o: Row, v: Row, account: Row, provider: EmailProvider) {
  const rows = await sql`select c.*, a.status as account_status from outbox_jobs c join email_accounts a on a.id = c.email_account_id
    where c.workspace_id = ${o.workspace_id} and c.draft_id = ${o.draft_id} and c.action = 'provider_draft' and c.status = 'succeeded'
      and c.mailbox_state in ('active', 'kept_user_edited')`;
  const to = normalizeEmail(v.to_email);
  let edited = false;
  for (const c of rows) {
    if (c.account_status === "disconnected") continue; // the person removed that mailbox
    if (c.account_status !== "connected") throw new Error(`the mailbox holding it needs reconnecting`);
    const p = c.email_account_id === account.id ? provider : providerFor(sql, await getEmailAccount(sql, o.workspace_id, c.email_account_id));
    const draft = await p.getDraft(c.provider_draft_id);
    if (draft) {
      if (draft.messageId !== c.provider_message_id) {
        edited = true;
        // Atlas keeps it, the same as when a newer version replaces an edited copy.
        await sql`update outbox_jobs set mailbox_state = 'kept_user_edited', updated_at = now() where id = ${c.id} and mailbox_state = 'active'`;
      }
      continue;
    }
    const made = new Date(c.created_at).getTime() - 60_000; // clock skew between Atlas and Gmail
    const sent = (await p.getThread(c.provider_thread_id)).find((m) => !m.isDraft && m.labels.includes("SENT") && m.to.map(normalizeEmail).includes(to) && m.date.getTime() >= made);
    if (sent) return { sent: { copyId: c.id as string, result: { messageId: sent.id, threadId: sent.threadId } }, edited };
    await sql`update outbox_jobs set mailbox_state = 'missing', updated_at = now() where id = ${c.id}`; // deleted in Gmail
  }
  return { sent: null, edited };
}

/**
 * Save one draft version to the mailbox. Ambiguous creates (timeouts, 5xx) are reconciled by our own
 * Message-ID before any retry, so a retry never leaves a second copy. After success, older Atlas drafts
 * for the same email are retired (deleted only if the user has not edited them in Gmail).
 */
async function processProviderDraft(sql: Sql, o: Row, v: Row, account: Row, provider: EmailProvider, msg: Parameters<EmailProvider["createDraft"]>[0], attachmentCount: number) {
  const done = async (r: MailboxDraft, how: "created" | "reconciled") => {
    await sql.begin(async (tx) => {
      await tx`update outbox_jobs set status = 'succeeded', provider_draft_id = ${r.draftId}, provider_message_id = ${r.messageId}, provider_thread_id = ${r.threadId},
        mailbox_state = 'active', last_error = null, updated_at = now() where id = ${o.id}`;
      await tx`update email_drafts set gmail_draft_id = ${r.draftId}, updated_at = now() where id = ${o.draft_id}`;
      await emitEvent(tx, { workspaceId: o.workspace_id, projectId: v.project_id, type: "draft.uploaded",
        message: `Draft ${how === "reconciled" ? "found in" : "saved to"} ${account.provider === "mock" ? "simulated mailbox" : "Gmail"} for ${v.to_email}${attachmentCount ? ` with ${attachmentCount} attachment(s)` : ""}`,
        metadata: { draftId: o.draft_id, providerDraftId: r.draftId } });
    });
    // The email may have moved on while Gmail was saving the copy (edited, skipped, sent). Then this copy is out of date:
    // only it is removed (it was just made, so it holds no edits of the person's). Otherwise older copies are retired.
    const [now] = await sql`select d.status, v.id as current_version_id from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version where d.id = ${o.draft_id}`;
    if (!now || now.current_version_id !== o.draft_version_id || ["sent", "rejected", "superseded", "queued", "sending", "uncertain"].includes(now.status)) {
      await retireMailboxDrafts(sql, o.workspace_id, o.draft_id, provider, { onlyOutboxId: o.id, providerAccountId: account.id });
      await emitEvent(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "draft.upload_outdated", message: `The email to ${v.to_email} changed while Atlas was saving its Gmail copy, so that copy was removed again.`, metadata: { draftId: o.draft_id } });
      return "noop" as const;
    }
    await retireMailboxDrafts(sql, o.workspace_id, o.draft_id, provider, { keepOutboxId: o.id, providerAccountId: account.id });
    return "succeeded" as const;
  };
  // The draft row may have moved on (new version, rejected, sent) while this job waited.
  const [d] = await sql`select d.status, v.id as current_version_id from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version where d.id = ${o.draft_id}`;
  if (!d || d.current_version_id !== o.draft_version_id || ["sent", "rejected", "superseded"].includes(d.status)) {
    await sql`update outbox_jobs set status = 'cancelled', last_error = 'Draft changed before it was saved to the mailbox', updated_at = now() where id = ${o.id}`;
    return "noop" as const;
  }
  try {
    await assertOutreachAllowed(sql, { workspaceId: o.workspace_id, projectId: v.project_id, email: v.to_email, contactId: v.contact_id });
  } catch (e) {
    if (!(e instanceof PolicyError)) throw e;
    await sql`update outbox_jobs set status = 'failed', last_error = ${e.message}, updated_at = now() where id = ${o.id}`;
    return "failed" as const;
  }
  // An earlier save of this same version may have reached Gmail without being confirmed (it uses the same Message-ID):
  // look for it first, so pressing "Save to Gmail drafts" again never leaves a second copy.
  const [earlier] = await sql`select 1 from outbox_jobs where draft_version_id = ${o.draft_version_id} and email_account_id = ${o.email_account_id}
    and action = 'provider_draft' and id <> ${o.id} and status in ('failed', 'uncertain') limit 1`;
  if (o.prev_status === "uncertain" || o.attempts > 1 || earlier) {
    try {
      const existing = await provider.findOwnDraft(o.rfc_message_id, v.to_email);
      if (existing) return done(existing, "reconciled");
      if (o.prev_status === "uncertain" && provider.kind !== "simulated") {
        // An earlier create may have succeeded without showing up yet. Look again a few times; never create a second copy blindly.
        if (o.attempts < MAX_DRAFT_RECONCILE_ATTEMPTS) {
          await sql`update outbox_jobs set status = 'uncertain', last_error = 'Not in Gmail drafts yet; checking again before saving another copy.', updated_at = now() where id = ${o.id}`;
          return "uncertain" as const;
        }
        await sql`update outbox_jobs set status = 'failed', last_error = 'Could not confirm whether the draft was saved. Check Gmail Drafts; press "Save to Gmail drafts" only if it is missing.', updated_at = now() where id = ${o.id}`;
        await notify(sql, { workspaceId: o.workspace_id, kind: "draft.uncertain", title: "Check your Gmail drafts", body: `A draft to ${v.to_email} may or may not have been saved.`, link: `/approvals?draft=${o.draft_id}` });
        return "needs_review" as const;
      }
    } catch (e) {
      await sql`update outbox_jobs set status = 'uncertain', last_error = ${"Draft reconciliation failed: " + (e as Error).message.slice(0, 300)}, updated_at = now() where id = ${o.id}`;
      return "uncertain" as const;
    }
  }
  try {
    return await done(await provider.createDraft(msg), "created");
  } catch (e) {
    if (e instanceof ProviderError && e.kind === "auth") await markAccountError(sql, account as never, e);
    const ambiguous = e instanceof ProviderError && e.ambiguous;
    const terminal = !ambiguous && (o.attempts >= 5 || (e instanceof ProviderError && ["auth", "permission"].includes(e.kind)));
    await sql`update outbox_jobs set status = ${ambiguous ? "uncertain" : terminal ? "failed" : "pending"}, last_error = ${(e as Error).message.slice(0, 500)}, updated_at = now() where id = ${o.id}`;
    if (terminal) {
      await emitEvent(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "draft.upload_failed", severity: "warning", message: `Could not save the draft for ${v.to_email} to the mailbox: ${(e as Error).message.slice(0, 200)}` });
      return "failed" as const;
    }
    return ambiguous ? ("uncertain" as const) : ("retry" as const);
  }
}

/**
 * Retire Atlas-owned mailbox drafts for an email draft (after a send, a rejection or a newer version).
 * A draft is deleted only if its current message is still exactly the one Atlas created; a draft the
 * user edited in Gmail is kept and flagged. Atlas never touches drafts it did not create.
 */
export async function retireMailboxDrafts(sql: Db, workspaceId: string, draftId: string, provider?: EmailProvider, opts: { keepOutboxId?: string; onlyOutboxId?: string; providerAccountId?: string } = {}) {
  const rows = await sql`select o.*, a.status as account_status from outbox_jobs o join email_accounts a on a.id = o.email_account_id
    where o.workspace_id = ${workspaceId} and o.draft_id = ${draftId} and o.action = 'provider_draft' and o.status = 'succeeded'
      and o.mailbox_state = 'active' ${opts.keepOutboxId ? sql`and o.id <> ${opts.keepOutboxId}` : sql``} ${opts.onlyOutboxId ? sql`and o.id = ${opts.onlyOutboxId}` : sql``}`;
  const results: string[] = [];
  for (const r of rows) {
    if (r.account_status !== "connected") continue;
    const p = provider && (!opts.providerAccountId || opts.providerAccountId === r.email_account_id) ? provider : providerFor(sql, await getEmailAccount(sql, workspaceId, r.email_account_id));
    const current = await p.getDraft(r.provider_draft_id);
    let state: "retired" | "kept_user_edited" | "missing";
    if (!current) state = "missing";
    else if (current.messageId === r.provider_message_id) { await p.deleteDraft(r.provider_draft_id); state = "retired"; }
    else state = "kept_user_edited";
    await sql`update outbox_jobs set mailbox_state = ${state}, updated_at = now() where id = ${r.id}`;
    if (state === "kept_user_edited") {
      await emitEvent(sql, { workspaceId, type: "draft.mailbox_kept", severity: "warning", message: "An older Gmail draft was edited in Gmail, so Atlas left it in place. Delete it yourself if it's no longer needed.", metadata: { draftId } });
    }
    results.push(state);
  }
  return results;
}

/**
 * The user checked their Sent folder and tells Atlas what happened to an uncertain send.
 * "confirmed_sent" records it as sent (no resend ever). "confirmed_not_sent" returns the draft to approved,
 * so it can be sent again with a fresh Message-ID.
 */
export async function resolveUncertainSend(sql: Sql, workspaceId: string, userId: string, outboxId: string, resolution: "confirmed_sent" | "confirmed_not_sent", provider?: EmailProvider) {
  const [o0] = await sql`select * from outbox_jobs where id = ${outboxId} and workspace_id = ${workspaceId} and action = 'send'`;
  if (!o0) throw new Error("Send not found");
  if (o0.status !== "uncertain") throw new Error(`This send is ${o0.status}, not uncertain.`);
  const account = await getEmailAccount(sql, workspaceId, o0.email_account_id);
  // One last automatic look, outside the transaction, so a confirmed send gets real ids when possible.
  let found: { messageId: string; threadId: string } | null = null;
  const [{ to_email }] = await sql`select to_email from draft_versions where id = ${o0.draft_version_id}`;
  try { found = await (provider ?? providerFor(sql, account)).findOwnSent(o0.rfc_message_id, to_email); } catch { /* resolution still allowed */ }
  if (found && resolution === "confirmed_not_sent") throw new Error("Gmail shows this email in Sent. It was sent; nothing was changed.");
  await sql.begin(async (tx) => {
    const [o] = await tx`select * from outbox_jobs where id = ${outboxId} and status = 'uncertain' for update`;
    if (!o) throw new Error("This send was already resolved.");
    const [v] = await tx`select v.*, d.project_id, d.contact_id, d.kind, coalesce(p.email_config, jsonb_strip_nulls(jsonb_build_object('account_id', d.account_id))) as email_config from draft_versions v join email_drafts d on d.id = v.draft_id
      left join projects p on p.id = d.project_id where v.id = ${o.draft_version_id}`;
    if (resolution === "confirmed_sent") {
      await recordSent(tx, o, v, account, found ?? { messageId: null, threadId: null });
    } else {
      await tx`update outbox_jobs set status = 'failed', last_error = 'You confirmed it was not sent', updated_at = now() where id = ${o.id}`;
      await tx`update email_drafts set status = 'approved', updated_at = now() where id = ${o.draft_id} and status in ('uncertain','failed','queued','sending')`;
    }
    await tx`update outbox_jobs set resolution = ${resolution}, resolved_by = ${userId} where id = ${o.id}`;
    await audit(tx, { workspaceId, userId, action: `email.${resolution}`, entity: "outbox", entityId: o.id });
    await emitEvent(tx, { workspaceId, projectId: v.project_id, type: "email.resolved", message: resolution === "confirmed_sent" ? `Marked as sent: email to ${v.to_email}` : `Marked as not sent: email to ${v.to_email} is ready to send again` });
  });
}
