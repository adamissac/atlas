import type { Db, Sql } from "../db/client";
import { getDocumentVersionBytes } from "./documents";
import { checkDuplicateOutreach } from "./dedupe";
import { getValidApproval } from "./drafts";
import { audit, emitEvent, notify } from "./events";
import { normalizeEmail } from "./normalize";
import { enqueue } from "../workflow/queue";
import { getEmailAccount, listEmailAccounts, markAccountError, providerFor } from "../email/accounts";
import { newRfcMessageId } from "../email/mime";
import { type EmailProvider, ProviderError } from "../email/types";

/**
 * Transactional outbox. The HTTP request only records intent (an outbox row with an idempotency key derived
 * from the immutable draft version); the worker performs the provider call and reconciles ambiguous results.
 */
export async function requestSend(sql: Sql, workspaceId: string, userId: string, draftId: string, accountId: string) {
  return sql.begin(async (tx) => {
    const [d] = await tx`select d.*, p.email_config, p.execution_config from email_drafts d join projects p on p.id = d.project_id
      where d.id = ${draftId} and d.workspace_id = ${workspaceId} for update of d, p`;
    if (!d) throw new Error("Draft not found");
    if (d.execution_config?.mode === "research_only") throw new Error("Research-only projects cannot send email.");
    if (d.status !== "approved") throw new Error(`Only approved drafts can be sent (current status: ${d.status}).`);
    const approval = await getValidApproval(tx, draftId);
    if (!approval) throw new Error("No valid approval for the current version. Re-approve the draft.");
    const account = await getEmailAccount(tx, workspaceId, accountId);
    if (account.status !== "connected") throw new Error(`Sending account ${account.email} is ${account.status}.`);
    const limit = Number(d.email_config?.daily_send_limit ?? 10);
    const [{ n }] = await tx`select count(*)::int as n from sent_messages where project_id = ${d.project_id} and source = 'atlas' and sent_at > now() - interval '24 hours'`;
    const [{ q }] = await tx`select count(*)::int as q from outbox_jobs o join email_drafts e on e.id = o.draft_id where e.project_id = ${d.project_id} and o.action = 'send' and o.status in ('pending','in_progress','uncertain')`;
    if (n + q >= limit) throw new Error(`Daily sending limit for this project (${limit}) reached.`);
    const [v] = await tx`select id from draft_versions where draft_id = ${draftId} and version = ${d.current_version}`;
    const key = `send:${v.id}`;
    const [o] = await tx`insert into outbox_jobs (workspace_id, draft_id, draft_version_id, email_account_id, action, idempotency_key, rfc_message_id)
      values (${workspaceId}, ${draftId}, ${v.id}, ${accountId}, 'send', ${key}, ${newRfcMessageId(v.id.replace(/-/g, ""))})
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
    const [d] = await tx`select * from email_drafts where id = ${draftId} and workspace_id = ${workspaceId}`;
    if (!d) throw new Error("Draft not found");
    await getEmailAccount(tx, workspaceId, accountId);
    const [v] = await tx`select id from draft_versions where draft_id = ${draftId} and version = ${d.current_version}`;
    const key = `pdraft:${v.id}:${accountId}`;
    const [o] = await tx`insert into outbox_jobs (workspace_id, draft_id, draft_version_id, email_account_id, action, idempotency_key, rfc_message_id)
      values (${workspaceId}, ${draftId}, ${v.id}, ${accountId}, 'provider_draft', ${key}, ${newRfcMessageId("d" + v.id.replace(/-/g, ""))})
      on conflict (idempotency_key) do nothing returning id`;
    if (!o) return null;
    await enqueue(tx, { workspaceId, projectId: d.project_id, type: "outbox.process", payload: { outboxId: o.id }, priority: 20, idempotencyKey: `outbox:${o.id}` });
    return o.id as string;
  });
}

async function loadOutgoing(sql: Db, o: Record<string, any>) {
  const [v] = await sql`select v.*, d.workspace_id, d.project_id, d.contact_id, d.kind, d.reply_to_thread_id, p.email_config, p.execution_config
    from draft_versions v join email_drafts d on d.id = v.draft_id join projects p on p.id = d.project_id where v.id = ${o.draft_version_id}`;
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

async function recordSent(sql: Db, o: Record<string, any>, v: Record<string, any>, account: { id: string }, res: { messageId: string; threadId: string }) {
  await sql`update outbox_jobs set status = 'succeeded', provider_message_id = ${res.messageId}, provider_thread_id = ${res.threadId}, updated_at = now() where id = ${o.id}`;
  await sql`insert into sent_messages (workspace_id, project_id, contact_id, draft_id, email_account_id, to_email_normalized, subject, provider_message_id, provider_thread_id, rfc_message_id, source)
    values (${o.workspace_id}, ${v.project_id}, ${v.contact_id}, ${o.draft_id}, ${account.id}, ${normalizeEmail(v.to_email)}, ${v.subject}, ${res.messageId}, ${res.threadId}, ${o.rfc_message_id}, 'atlas')
    on conflict do nothing`;
  await sql`update email_drafts set status = 'sent', updated_at = now() where id = ${o.draft_id}`;
  if (v.contact_id) {
    await sql`update project_contacts set status = 'sent', next_action = 'Await reply', updated_at = now() where project_id = ${v.project_id} and contact_id = ${v.contact_id}`;
  }
  // Link the provider thread to the project deterministically, so replies land in the right project inbox.
  const [t] = await sql`insert into email_threads (workspace_id, account_id, provider_thread_id, subject, last_message_at)
    values (${o.workspace_id}, ${account.id}, ${res.threadId}, ${v.subject}, now())
    on conflict (account_id, provider_thread_id) do update set last_message_at = now() returning id`;
  await sql`insert into thread_project_links (thread_id, project_id, source) values (${t.id}, ${v.project_id}, 'provider_thread') on conflict do nothing`;
  if (v.kind === "initial") {
    const days = Number(v.email_config?.follow_up_days ?? 0);
    if (days > 0) {
      await sql`insert into follow_up_tasks (workspace_id, project_id, contact_id, original_draft_id, due_at)
        values (${o.workspace_id}, ${v.project_id}, ${v.contact_id}, ${o.draft_id}, now() + ${days + " days"}::interval) on conflict do nothing`;
    }
  }
  // Pull the sent message into the inbox promptly instead of waiting for the periodic sync.
  await enqueue(sql, { workspaceId: o.workspace_id, type: "mail.sync", payload: { accountId: account.id }, idempotencyKey: `sync-after-send:${o.id}`, priority: 20, runAt: new Date(Date.now() + 5000) });
  await emitEvent(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "email.sent", message: `Email sent to ${v.to_email}: “${v.subject}”`, metadata: { draftId: o.draft_id, providerMessageId: res.messageId } });
}

/**
 * Process one outbox row. Rules:
 *  - never resend if the row already succeeded
 *  - if a previous attempt is 'uncertain' (timeout / 5xx after submission), reconcile with the provider by
 *    Message-ID BEFORE any retry; only resend if the provider definitively has no such message
 *  - re-verify approval hash and duplicate status immediately before sending
 */
export async function processOutbox(sql: Sql, outboxId: string, providerOverride?: EmailProvider): Promise<"succeeded" | "uncertain" | "failed" | "noop" | "retry"> {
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

  if (o.action === "provider_draft") {
    try {
      const r = await provider.createDraft(msg);
      await sql`update outbox_jobs set status = 'succeeded', provider_draft_id = ${r.draftId}, provider_message_id = ${r.messageId}, provider_thread_id = ${r.threadId}, updated_at = now() where id = ${o.id}`;
      await sql`update email_drafts set gmail_draft_id = ${r.draftId}, updated_at = now() where id = ${o.draft_id}`;
      await emitEvent(sql, { workspaceId: o.workspace_id, projectId: v.project_id, type: "draft.uploaded", message: `Draft saved to ${account.provider === "mock" ? "simulated mailbox" : "Gmail"} for ${v.to_email}${attachments.length ? ` with ${attachments.length} attachment(s)` : ""}`, metadata: { draftId: o.draft_id, providerDraftId: r.draftId } });
      return "succeeded";
    } catch (e) {
      if (e instanceof ProviderError && e.kind === "auth") await markAccountError(sql, account, e);
      // Creating a draft twice is harmless but untidy; retry via queue.
      await sql`update outbox_jobs set status = 'pending', last_error = ${(e as Error).message.slice(0, 500)}, updated_at = now() where id = ${o.id}`;
      return "retry";
    }
  }

  // ── send ──
  if (o.prev_status === "uncertain" || o.attempts > 1) {
    let found: { messageId: string; threadId: string } | null;
    try {
      found = await provider.findByRfcMessageId(o.rfc_message_id);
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
      await sql`update outbox_jobs set status = 'uncertain', last_error = 'No indexed sent message yet; automatic resend disabled', updated_at = now() where id = ${o.id}`;
      return "uncertain";
    }
  }

  const approval = await getValidApproval(sql, o.draft_id);
  if (!approval || approval.draft_version_id !== o.draft_version_id) return fail("Approval no longer matches this version.");
  if (v.execution_config?.mode === "research_only") return fail("Research-only projects cannot send email.");
  const allowedDomains = String(v.email_config?.allowed_recipient_domains ?? "").split(/[\s,;]+/).filter(Boolean).map((d) => d.toLowerCase().replace(/^@/, ""));
  const recipientDomain = normalizeEmail(v.to_email).split("@").pop() ?? "";
  if (allowedDomains.length && !allowedDomains.some((d) => recipientDomain === d || recipientDomain.endsWith("." + d))) return fail("Recipient domain is outside this project's allowlist.");
  if (v.kind === "initial") {
    const accounts = (await listEmailAccounts(sql, o.workspace_id)).filter((a) => a.status === 'connected');
    const providers = await Promise.all(accounts.map(async (a) => ({ label: `${a.provider} ${a.email}`, provider: a.id === account.id ? provider : providerFor(sql, await getEmailAccount(sql, o.workspace_id, a.id)) })));
    const dup = await checkDuplicateOutreach(sql, o.workspace_id, v.to_email, { excludeDraftId: o.draft_id, providers });
    if (!dup.allowed) return fail(`Duplicate check failed at send time: ${dup.blockers.join(" ")}`);
  }

  const [suppressed] = await sql`select 1 from contact_suppressions s where s.workspace_id = ${o.workspace_id} and (s.email_normalized = ${normalizeEmail(v.to_email)} or s.email_normalized in (select email_normalized from contact_email_addresses where contact_id = ${v.contact_id})) limit 1`;
  if (suppressed) return fail("Recipient has requested no further contact.");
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
