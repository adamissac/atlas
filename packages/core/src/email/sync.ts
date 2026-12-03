import type { Sql } from "../db/client";
import { suppressEmail } from "../domain/contacts";
import { emitEvent, notify } from "../domain/events";
import { normalizeEmail } from "../domain/normalize";
import { getEmailAccount, markAccountError, providerFor } from "./accounts";
import { CLASSIFICATION_LABEL, classifyMessage, POSITIVE } from "./classify";
import type { EmailProvider, ProviderMessage } from "./types";
import { ProviderError } from "./types";

/**
 * Mailbox synchronization. Privacy rule: Atlas stores only messages that are project-relevant —
 * threads it started, messages from/to known contacts, replies referencing Atlas messages, and results of
 * each project's explicit historical search query. Unrelated personal email is never stored or sent to AI.
 * Atlas never deletes, archives or modifies mailbox messages.
 */
export async function syncAccount(sql: Sql, workspaceId: string, accountId: string, providerOverride?: EmailProvider) {
  const account = await getEmailAccount(sql, workspaceId, accountId);
  if (account.status !== "connected") return { skipped: true };
  const provider = providerOverride ?? providerFor(sql, account);
  await sql`insert into email_sync_state (account_id) values (${accountId}) on conflict do nothing`;
  const [state] = await sql`select * from email_sync_state where account_id = ${accountId}`;
  await sql`update email_sync_state set status = 'syncing', error = null where account_id = ${accountId}`;
  let stored = 0;
  try {
    let historyId: string | undefined = state.history_id ?? undefined;
    if (historyId) {
      const h = await provider.history(historyId);
      if (h.expired) {
        await emitEvent(sql, { workspaceId, type: "mail.resync", severity: "warning", message: `Gmail history expired for ${account.email}; running full reconciliation` });
        historyId = undefined;
      } else {
        for (const id of h.messageIds) {
          const m = await provider.getMessage(id).catch((e) => (e instanceof ProviderError && e.kind === "not_found" ? null : Promise.reject(e)));
          if (m && !m.isDraft && (await isRelevant(sql, workspaceId, account.id, m))) { await storeMessage(sql, workspaceId, account.id, account.email, m); stored++; }
        }
        await sql`update email_sync_state set history_id = ${h.historyId}, last_incremental_at = now(), status = 'idle' where account_id = ${accountId}`;
      }
    }
    if (!historyId) {
      const profile = await provider.getProfile();
      stored += await fullReconcile(sql, workspaceId, account.id, account.email, provider);
      await sql`update email_sync_state set history_id = ${profile.historyId ?? null}, last_full_sync_at = now(), last_incremental_at = now(), status = 'idle' where account_id = ${accountId}`;
    }
    await sql`update email_accounts set last_verified_at = now(), status = 'connected', last_error = null where id = ${accountId}`;
    return { stored };
  } catch (e) {
    await sql`update email_sync_state set status = 'error', error = ${(e as Error).message.slice(0, 500)} where account_id = ${accountId}`;
    if (e instanceof ProviderError && (e.kind === "auth" || e.kind === "permission")) await markAccountError(sql, account, e);
    throw e;
  }
}

async function fullReconcile(sql: Sql, workspaceId: string, accountId: string, accountEmail: string, provider: EmailProvider) {
  const ids = new Set<string>();
  const projects = await sql`select id, email_config->>'historical_search_query' as q from projects where workspace_id = ${workspaceId} and status <> 'archived'`;
  for (const p of projects) if (p.q?.trim()) (await provider.search(p.q.trim(), 200)).forEach((id) => ids.add(id));
  const addrs = (await sql`select email from contact_email_addresses where workspace_id = ${workspaceId}`).map((r) => r.email as string);
  for (let i = 0; i < addrs.length; i += 15) {
    const group = addrs.slice(i, i + 15).join(" OR ");
    (await provider.search(`from:(${group}) OR to:(${group})`, 200)).forEach((id) => ids.add(id));
  }
  let n = 0;
  for (const id of ids) {
    const [exists] = await sql`select 1 from email_messages where account_id = ${accountId} and provider_message_id = ${id}`;
    if (exists) continue;
    const m = await provider.getMessage(id);
    if (m.isDraft) continue;
    await storeMessage(sql, workspaceId, accountId, accountEmail, m, { historical: true });
    n++;
  }
  await emitEvent(sql, { workspaceId, type: "mail.reconciled", message: `Mailbox reconciliation for ${accountEmail}: ${n} relevant message(s) imported` });
  return n;
}

async function isRelevant(sql: Sql, workspaceId: string, accountId: string, m: ProviderMessage) {
  const [t] = await sql`select 1 from email_threads where account_id = ${accountId} and provider_thread_id = ${m.threadId}`;
  if (t) return true;
  const refs = [m.inReplyTo, ...(m.references ?? "").split(/\s+/)].filter(Boolean) as string[];
  if (refs.length) {
    const [r] = await sql`select 1 from sent_messages where workspace_id = ${workspaceId} and rfc_message_id in ${sql(refs)}`;
    if (r) return true;
  }
  const people = [m.from, ...m.to, ...m.cc].map(normalizeEmail);
  const [c] = await sql`select 1 from contact_email_addresses where workspace_id = ${workspaceId} and email_normalized in ${sql(people)}`;
  return !!c;
}

export async function storeMessage(sql: Sql, workspaceId: string, accountId: string, accountEmail: string, m: ProviderMessage, opts: { historical?: boolean } = {}) {
  const outbound = normalizeEmail(m.from) === normalizeEmail(accountEmail) || m.labels.includes("SENT");
  const [thread] = await sql`insert into email_threads (workspace_id, account_id, provider_thread_id, subject, last_message_at)
    values (${workspaceId}, ${accountId}, ${m.threadId}, ${m.subject}, ${m.date})
    on conflict (account_id, provider_thread_id) do update set last_message_at = greatest(email_threads.last_message_at, excluded.last_message_at)
    returning id`;
  const classification = outbound ? null : classifyMessage({ from: m.from, subject: m.subject, body: m.bodyText });
  const [ins] = await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, rfc_message_id, in_reply_to, references_header,
      from_email, from_name, to_emails, cc_emails, subject, snippet, body_text, sent_at, direction, is_unread, classification, classification_source, attachments)
    values (${workspaceId}, ${accountId}, ${thread.id}, ${m.id}, ${m.rfcMessageId ?? null}, ${m.inReplyTo ?? null}, ${m.references ?? null},
      ${m.from}, ${m.fromName ?? null}, ${m.to}, ${m.cc}, ${m.subject}, ${m.snippet}, ${m.bodyText}, ${m.date}, ${outbound ? "outbound" : "inbound"},
      ${m.isUnread && !outbound}, ${classification}, ${classification ? "rules" : null}, ${sql.json(m.attachments)})
    on conflict (account_id, provider_message_id) do nothing returning id`;
  if (!ins) return;

  if (outbound) {
    for (const to of m.to) {
      await sql`insert into sent_messages (workspace_id, email_account_id, to_email_normalized, subject, provider_message_id, provider_thread_id, rfc_message_id, source, sent_at)
        values (${workspaceId}, ${accountId}, ${normalizeEmail(to)}, ${m.subject}, ${m.id}, ${m.threadId}, ${m.rfcMessageId ?? null}, 'historical', ${m.date})
        on conflict do nothing`;
    }
  }
  const links = await associate(sql, workspaceId, thread.id, m);
  if (!outbound && !opts.historical) await onInbound(sql, workspaceId, thread.id, m, classification!, links);
}

/** Deterministic association, in priority order; AI is never used when evidence exists. */
async function associate(sql: Sql, workspaceId: string, threadId: string, m: ProviderMessage) {
  const existing = await sql`select project_id from thread_project_links where thread_id = ${threadId}`;
  if (existing.length) return existing.map((r) => r.project_id as string);
  const refs = [m.inReplyTo, ...(m.references ?? "").split(/\s+/)].filter(Boolean) as string[];
  let rows = refs.length ? await sql`select distinct project_id from sent_messages where workspace_id = ${workspaceId} and project_id is not null and rfc_message_id in ${sql(refs)}` : [];
  let source = "message_reference";
  if (!rows.length) {
    rows = await sql`select distinct project_id from sent_messages where workspace_id = ${workspaceId} and project_id is not null and provider_thread_id = ${m.threadId}`;
    source = "provider_thread";
  }
  if (!rows.length) {
    rows = await sql`select distinct d.project_id from email_drafts d where d.workspace_id = ${workspaceId} and d.status = 'sent' and d.recipient_email_normalized = ${normalizeEmail(m.from)}`;
    source = "outreach_record";
  }
  if (!rows.length) {
    rows = await sql`select distinct pc.project_id from project_contacts pc join contact_email_addresses a on a.contact_id = pc.contact_id
      where a.workspace_id = ${workspaceId} and a.email_normalized = ${normalizeEmail(m.from)}`;
    source = "contact_identity";
  }
  // A known contact in multiple projects (or a weak identity match) goes to review instead of guessing.
  if (rows.length === 1 || (rows.length > 1 && source !== "contact_identity")) {
    for (const r of rows) {
      await sql`insert into thread_project_links (thread_id, project_id, source, confidence) values (${threadId}, ${r.project_id}, ${source}, ${source === "contact_identity" ? 0.7 : 1}) on conflict do nothing`;
    }
    if (source === "contact_identity") await sql`update email_threads set needs_review = true where id = ${threadId}`;
    return rows.map((r) => r.project_id as string);
  }
  await sql`update email_threads set needs_review = true where id = ${threadId}`;
  return [];
}

async function onInbound(sql: Sql, workspaceId: string, threadId: string, m: ProviderMessage, cls: ReturnType<typeof classifyMessage>, projectIds: string[]) {
  const sender = normalizeEmail(m.from);
  const contact = (await sql`select contact_id from contact_email_addresses where workspace_id = ${workspaceId} and email_normalized = ${sender}`)[0];
  if (cls === "unsubscribe") await suppressEmail(sql, workspaceId, sender, "Recipient asked not to be contacted");
  if (contact && !["automatic_response", "delivery_failure"].includes(cls)) {
    const status = cls === "rejection" || cls === "no_positions" ? "declined" : "replied";
    for (const p of projectIds) {
      await sql`update project_contacts set status = ${status}, next_action = ${POSITIVE.includes(cls) ? "Respond to reply" : "Review reply"}, updated_at = now()
        where project_id = ${p} and contact_id = ${contact.contact_id}`;
    }
    await sql`update follow_up_tasks set status = 'cancelled', cancel_reason = 'Reply received' where contact_id = ${contact.contact_id} and status = 'pending'`;
  }
  if (cls === "delivery_failure") {
    const bounced = m.bodyText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)?.map(normalizeEmail) ?? [];
    if (bounced.length) await sql`update follow_up_tasks f set status = 'cancelled', cancel_reason = 'Delivery failed' from contact_email_addresses a
      where a.contact_id = f.contact_id and a.email_normalized in ${sql(bounced)} and f.status = 'pending'`;
  }
  for (const p of projectIds.length ? projectIds : [null]) {
    await emitEvent(sql, { workspaceId, projectId: p, type: "reply.received", message: `${cls === "delivery_failure" ? "Bounce" : "Reply"} from ${m.fromName ?? m.from}: “${m.subject}”`, metadata: { threadId } });
    await emitEvent(sql, { workspaceId, projectId: p, type: "reply.classified", message: `Classified as ${CLASSIFICATION_LABEL[cls]} (rules)`, metadata: { threadId, classification: cls } });
  }
  await notify(sql, { workspaceId, kind: "reply", title: `${CLASSIFICATION_LABEL[cls]}: ${m.fromName ?? m.from}`, body: m.subject, link: `/inbox?thread=${threadId}` });
}

export async function assignThread(sql: Sql, workspaceId: string, threadId: string, projectIds: string[]) {
  const [t] = await sql`select id from email_threads where id = ${threadId} and workspace_id = ${workspaceId}`;
  if (!t) throw new Error("Thread not found");
  await sql`delete from thread_project_links where thread_id = ${threadId} and source in ('manual','contact_identity','ai')`;
  for (const p of projectIds) await sql`insert into thread_project_links (thread_id, project_id, source) select ${threadId}, id, 'manual' from projects where id = ${p} and workspace_id = ${workspaceId} on conflict do nothing`;
  await sql`update email_threads set needs_review = false where id = ${threadId}`;
}
