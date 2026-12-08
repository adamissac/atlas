import type { Db, Sql } from "../db/client";
import { suppressEmail } from "../domain/contacts";
import { emitEvent, notify } from "../domain/events";
import { normalizeEmail } from "../domain/normalize";
import { redact } from "../security/crypto";
import { getEmailAccount, markAccountError, providerFor } from "./accounts";
import { CLASSIFICATION_LABEL, classifyMessage, POSITIVE } from "./classify";
import type { EmailProvider, ProviderMessage } from "./types";
import { ProviderError } from "./types";
import { enqueue } from "../workflow/queue";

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
  let stored = 0, looked = 0, full = false;
  const started = Date.now();
  // Kept on the sync state, newest first, last 12: what Inbox's "Mail" line shows when opened.
  const record = (check: Record<string, unknown>) => sql`update email_sync_state set recent_checks = (select coalesce(jsonb_agg(x.e order by x.i), '[]'::jsonb)
      from jsonb_array_elements(${sql.json([{ at: new Date().toISOString(), ms: Date.now() - started, full, looked, stored, ...check }] as never)}::jsonb || coalesce(recent_checks, '[]'::jsonb)) with ordinality x(e, i)
      where x.i <= 12) where account_id = ${accountId}`.catch(() => {});
  try {
    let historyId: string | undefined = state.history_id ?? undefined;
    if (historyId) {
      const h = await provider.history(historyId);
      if (h.expired) {
        await emitEvent(sql, { workspaceId, type: "mail.resync", severity: "warning", message: `Gmail history expired for ${account.email}; running full reconciliation` });
        historyId = undefined;
      } else {
        looked += h.messageIds.length;
        for (const id of h.messageIds) {
          const m = await provider.getMessage(id).catch((e) => (e instanceof ProviderError && e.kind === "not_found" ? null : Promise.reject(e)));
          if (m && !m.isDraft && (await isRelevant(sql, workspaceId, account.id, m))) {
            if ((await storeMessage(sql, workspaceId, account.id, account.email, m)).stored) stored++;
          }
        }
        await sql`update email_sync_state set history_id = ${h.historyId}, last_incremental_at = now(), status = 'idle' where account_id = ${accountId}`;
      }
    }
    if (!historyId) {
      full = true;
      const profile = await provider.getProfile();
      const r = await fullReconcile(sql, workspaceId, account.id, account.email, provider);
      stored += r.stored; looked += r.looked;
      await sql`update email_sync_state set history_id = ${profile.historyId ?? null}, last_full_sync_at = now(), last_incremental_at = now(), status = 'idle' where account_id = ${accountId}`;
    }
    stored += await reconcileActiveDrafts(sql, workspaceId, account.id, account.email, provider);
    await sql`update email_accounts set last_verified_at = now(), status = 'connected', last_error = null where id = ${accountId}`;
    await record({});
    return { stored };
  } catch (e) {
    await sql`update email_sync_state set status = 'error', error = ${(e as Error).message.slice(0, 500)} where account_id = ${accountId}`;
    await record({ error: redact((e as Error).message).slice(0, 200) });
    if (e instanceof ProviderError && (e.kind === "auth" || e.kind === "permission")) await markAccountError(sql, account, e);
    throw e;
  }
}

async function fullReconcile(sql: Sql, workspaceId: string, accountId: string, accountEmail: string, provider: EmailProvider) {
  // Per-project history searches are paginated and resumable (email/backfill.ts); here only known contacts.
  const ids = new Set<string>();
  const addrs = (await sql`select email from contact_email_addresses where workspace_id = ${workspaceId}`).map((r) => r.email as string);
  for (let i = 0; i < addrs.length; i += 15) {
    const group = addrs.slice(i, i + 15).join(" OR ");
    (await provider.search(`from:(${group}) OR to:(${group})`, 200)).forEach((id) => ids.add(id));
  }
  let n = 0;
  for (const id of ids) {
    const m = await provider.getMessage(id);
    if (m.isDraft) continue;
    if ((await storeMessage(sql, workspaceId, accountId, accountEmail, m, { historical: true })).stored) n++;
  }
  await emitEvent(sql, { workspaceId, type: "mail.reconciled", message: `Mailbox reconciliation for ${accountEmail}: ${n} relevant message(s) imported` });
  return { stored: n, looked: ids.size };
}

/**
 * Checks every Gmail draft Atlas saved that is still marked active. A draft that disappeared was either sent
 * from Gmail (its thread then holds a sent message to the recipient) or deleted by the user.
 */
async function reconcileActiveDrafts(sql: Sql, workspaceId: string, accountId: string, accountEmail: string, provider: EmailProvider) {
  const rows = await sql`select o.id, o.provider_draft_id, o.provider_thread_id, o.draft_id, d.recipient_email_normalized, d.project_id
    from outbox_jobs o join email_drafts d on d.id = o.draft_id
    where o.workspace_id = ${workspaceId} and o.email_account_id = ${accountId} and o.action = 'provider_draft'
      and o.status = 'succeeded' and o.mailbox_state = 'active' order by o.updated_at limit 100`;
  let stored = 0;
  for (const r of rows) {
    if (await provider.getDraft(r.provider_draft_id)) continue;
    const thread = r.provider_thread_id ? await provider.getThread(r.provider_thread_id).catch(() => []) : [];
    const sent = thread.filter((m) => !m.isDraft && m.labels.includes("SENT") && m.to.map(normalizeEmail).includes(r.recipient_email_normalized));
    for (const m of sent) if ((await storeMessage(sql, workspaceId, accountId, accountEmail, m)).stored) stored++;
    const [still] = await sql`select mailbox_state from outbox_jobs where id = ${r.id}`;
    if (still?.mailbox_state === "active") {
      await sql`update outbox_jobs set mailbox_state = 'missing', updated_at = now() where id = ${r.id}`;
      await emitEvent(sql, { workspaceId, projectId: r.project_id, type: "draft.mailbox_missing", severity: "warning", message: `The Gmail draft to ${r.recipient_email_normalized} was deleted in Gmail. The draft is still in Atlas.`, metadata: { draftId: r.draft_id } });
    }
  }
  return stored;
}

async function isRelevant(sql: Sql, workspaceId: string, accountId: string, m: ProviderMessage) {
  const [t] = await sql`select 1 from email_threads where account_id = ${accountId} and provider_thread_id = ${m.threadId}
    union all select 1 from outbox_jobs where email_account_id = ${accountId} and provider_thread_id = ${m.threadId} limit 1`;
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

/**
 * Idempotent ingestion. A message that is already stored is still (re)associated with projects, so a
 * project created later, or a contact added later, picks up existing correspondence (F13).
 */
export async function storeMessage(sql: Sql, workspaceId: string, accountId: string, accountEmail: string, m: ProviderMessage, opts: { historical?: boolean } = {}) {
  const outbound = normalizeEmail(m.from) === normalizeEmail(accountEmail) || m.labels.includes("SENT");
  return sql.begin(async (tx) => {
    const [thread] = await tx`insert into email_threads (workspace_id, account_id, provider_thread_id, subject, last_message_at)
      values (${workspaceId}, ${accountId}, ${m.threadId}, ${m.subject}, ${m.date})
      on conflict (account_id, provider_thread_id) do update set last_message_at = greatest(email_threads.last_message_at, excluded.last_message_at)
      returning id`;
    const [existing] = await tx`select id from email_messages where account_id = ${accountId} and provider_message_id = ${m.id}`;
    if (existing) {
      await associate(tx, workspaceId, thread.id, m);
      return { stored: false };
    }
    const classification = outbound ? null : classifyMessage({ from: m.from, subject: m.subject, body: m.bodyText });
    await tx`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, rfc_message_id, in_reply_to, references_header,
        from_email, from_name, reply_to_email, to_emails, cc_emails, subject, snippet, body_text, sent_at, direction, is_unread, classification, classification_source, attachments)
      values (${workspaceId}, ${accountId}, ${thread.id}, ${m.id}, ${m.rfcMessageId ?? null}, ${m.inReplyTo ?? null}, ${m.references ?? null},
        ${m.from}, ${m.fromName ?? null}, ${!outbound && m.replyTo && normalizeEmail(m.replyTo) !== normalizeEmail(m.from) ? normalizeEmail(m.replyTo) : null}, ${m.to}, ${m.cc}, ${m.subject}, ${m.snippet}, ${m.bodyText}, ${m.date}, ${outbound ? "outbound" : "inbound"},
        ${m.isUnread && !outbound}, ${classification}, ${classification ? "rules" : null}, ${tx.json(m.attachments)})
      on conflict (account_id, provider_message_id) do nothing`;

    if (outbound) {
      // Gmail may replace the Message-ID Atlas set; replies quote the real one, so record it.
      if (m.rfcMessageId) await tx`update sent_messages set rfc_message_id = ${m.rfcMessageId} where email_account_id = ${accountId} and provider_message_id = ${m.id}`;
      const fromAtlasDraft = await reconcileSentFromMailbox(tx, workspaceId, accountId, thread.id, m);
      if (!fromAtlasDraft) {
        for (const to of m.to) {
          await tx`insert into sent_messages (workspace_id, email_account_id, to_email_normalized, subject, provider_message_id, provider_thread_id, rfc_message_id, source, sent_at)
            values (${workspaceId}, ${accountId}, ${normalizeEmail(to)}, ${m.subject}, ${m.id}, ${m.threadId}, ${m.rfcMessageId ?? null}, 'historical', ${m.date})
            on conflict do nothing`;
        }
      }
    }
    const links = await associate(tx, workspaceId, thread.id, m);
    if (!outbound && !opts.historical) await onInbound(tx, workspaceId, thread.id, m, classification!, links);
    return { stored: true };
  });
}

/**
 * The user pressed Send on an Atlas-created draft inside Gmail. Match it to the Atlas draft (by our Message-ID,
 * or by the draft's thread plus recipient) and record it as that project's sent email, so duplicate checks,
 * follow-ups and the tracker all see it.
 */
async function reconcileSentFromMailbox(sql: Db, workspaceId: string, accountId: string, threadId: string, m: ProviderMessage) {
  const recipients = m.to.map(normalizeEmail);
  if (!recipients.length) return false;
  const [o] = await sql`select o.id, o.draft_id, o.draft_version_id, d.project_id, d.contact_id, d.kind, d.status as draft_status, p.email_config
    from outbox_jobs o join email_drafts d on d.id = o.draft_id left join projects p on p.id = d.project_id
    where o.workspace_id = ${workspaceId} and o.email_account_id = ${accountId} and o.action = 'provider_draft' and o.status = 'succeeded'
      and d.recipient_email_normalized in ${sql(recipients)}
      and (o.rfc_message_id = ${m.rfcMessageId ?? ""} or o.provider_thread_id = ${m.threadId})
    order by o.created_at desc limit 1`;
  if (!o) return false;
  await sql`insert into sent_messages (workspace_id, project_id, contact_id, draft_id, email_account_id, to_email_normalized, subject, provider_message_id, provider_thread_id, rfc_message_id, source, sent_at)
    values (${workspaceId}, ${o.project_id}, ${o.contact_id}, ${o.draft_id}, ${accountId}, ${recipients[0]}, ${m.subject}, ${m.id}, ${m.threadId}, ${m.rfcMessageId ?? null}, 'atlas', ${m.date})
    on conflict do nothing`;
  await sql`update outbox_jobs set mailbox_state = 'sent_from_mailbox', updated_at = now() where draft_id = ${o.draft_id} and action = 'provider_draft' and mailbox_state = 'active'`;
  if (o.draft_status !== "sent") {
    await sql`update email_drafts set status = 'sent', updated_at = now() where id = ${o.draft_id}`;
    await sql`update email_approvals set revoked_at = coalesce(revoked_at, now()) where draft_id = ${o.draft_id}`;
    if (o.contact_id && o.project_id) await sql`update project_contacts set status = 'sent', next_action = 'Await reply', updated_at = now() where project_id = ${o.project_id} and contact_id = ${o.contact_id}`;
    const days = Number(o.email_config?.follow_up_days ?? 0);
    if (o.kind === "initial" && o.project_id && days > 0) {
      await sql`insert into follow_up_tasks (workspace_id, project_id, contact_id, original_draft_id, due_at)
        values (${workspaceId}, ${o.project_id}, ${o.contact_id}, ${o.draft_id}, ${m.date}::timestamptz + ${days + " days"}::interval) on conflict do nothing`;
    }
    await emitEvent(sql, { workspaceId, projectId: o.project_id, type: "email.sent_from_mailbox", message: `You sent the draft to ${recipients[0]} from Gmail; Atlas recorded it.`, metadata: { draftId: o.draft_id } });
  }
  if (o.project_id) await sql`insert into thread_project_links (thread_id, project_id, source) values (${threadId}, ${o.project_id}, 'provider_thread') on conflict do nothing`;
  return true;
}

/** Deterministic association, in priority order; AI is never used when evidence exists. */
async function associate(sql: Db, workspaceId: string, threadId: string, m: ProviderMessage) {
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

/** Replies that mean "yes, let's talk": a call, a meeting or an interview. A friendly "interesting, thanks" is not a yes. */
export const SAID_YES = ["meeting_invitation", "interview_invitation"];
/** Replies that take a yes back. The latest reply in a conversation decides. */
export const SAID_NO = ["rejection", "no_positions", "unsubscribe", "meeting_cancelled"];

async function onInbound(sql: Db, workspaceId: string, threadId: string, m: ProviderMessage, cls: ReturnType<typeof classifyMessage>, projectIds: string[]) {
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
    // They said yes: get a short brief ready before the call. Written on the worker; one per conversation.
    // A later no takes the "said yes" off Home.
    if (SAID_NO.includes(cls)) await sql`update notifications set read_at = now() where workspace_id = ${workspaceId} and kind = 'brief' and read_at is null and link = ${`/inbox?thread=${threadId}`}`;
    if (SAID_YES.includes(cls)) await enqueue(sql, { workspaceId, projectId: projectIds[0] ?? null, type: "brief.prepare", payload: { threadId }, idempotencyKey: `brief:${threadId}`, priority: 20, maxAttempts: 3 });
  }
  if (cls === "delivery_failure") {
    const bounced = m.bodyText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)?.map(normalizeEmail) ?? [];
    if (bounced.length) await sql`update follow_up_tasks f set status = 'cancelled', cancel_reason = 'Delivery failed' from contact_email_addresses a
      where a.contact_id = f.contact_id and a.email_normalized in ${sql(bounced)} and f.status = 'pending'`;
    // An email Atlas sent to one of these addresses: look for another address for that person (workflow/bounce.ts).
    if (bounced.length) {
      const hit = await sql`select distinct on (s.draft_id) s.draft_id, s.project_id from sent_messages s join email_drafts d on d.id = s.draft_id
        where s.workspace_id = ${workspaceId} and s.source = 'atlas' and s.to_email_normalized in ${sql(bounced)} and d.kind in ('initial', 'intro') and d.contact_id is not null`;
      for (const h of hit) await enqueue(sql, { workspaceId, projectId: h.project_id, type: "bounce.rescue", payload: { draftId: h.draft_id }, idempotencyKey: `rescue:${h.draft_id}`, priority: 30, maxAttempts: 2 });
    }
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
