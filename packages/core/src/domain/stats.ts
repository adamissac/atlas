import type { Db } from "../db/client";
import { POSITIVE } from "../email/classify";
import { addReminder } from "./reminders";

/** Real aggregates for the dashboard. Every number comes from a query; nothing is illustrative. */
export async function overviewStats(sql: Db, workspaceId: string) {
  const [s] = await sql`select
    (select count(*)::int from projects where workspace_id = ${workspaceId} and status <> 'archived') as total_projects,
    (select count(*)::int from projects where workspace_id = ${workspaceId} and status = 'active') as active_projects,
    (select count(*)::int from projects where workspace_id = ${workspaceId} and status = 'paused') as paused_projects,
    (select count(*)::int from contacts where workspace_id = ${workspaceId} and merged_into is null) as contacts,
    (select count(*)::int from project_contacts pc join projects p on p.id = pc.project_id where p.workspace_id = ${workspaceId} and pc.status not in ('discovered','skipped')) as qualified,
    (select count(*)::int from email_drafts where workspace_id = ${workspaceId} and status in ('pending_approval','approved')) as drafts,
    (select count(*)::int from email_drafts where workspace_id = ${workspaceId} and status = 'pending_approval') as awaiting_approval,
    (select count(*)::int from sent_messages where workspace_id = ${workspaceId} and source = 'atlas') as sent,
    (select count(*)::int from email_messages m where m.workspace_id = ${workspaceId} and m.direction = 'inbound'
       and m.classification not in ('automatic_response','delivery_failure') and exists (select 1 from thread_project_links l where l.thread_id = m.thread_id)) as replies,
    (select count(*)::int from email_messages m where m.workspace_id = ${workspaceId} and m.direction = 'inbound' and m.classification in ${sql(POSITIVE)}) as positive_replies,
    (select count(*)::int from email_messages m where m.workspace_id = ${workspaceId} and m.direction = 'inbound' and m.classification in ('meeting_invitation','interview_invitation')) as meetings,
    (select count(*)::int from follow_up_tasks where workspace_id = ${workspaceId} and status = 'pending') as followups,
    (select coalesce(sum(estimated_cost_usd),0)::float from usage_records where workspace_id = ${workspaceId} and usage_source <> 'reserved' and created_at > date_trunc('month', now())) as api_spend_month,
    (select coalesce(sum(coalesce(input_tokens,0)+coalesce(output_tokens,0)),0)::bigint from usage_records where workspace_id = ${workspaceId} and created_at > date_trunc('month', now())) as tokens_month,
    (select count(*)::int from usage_records where workspace_id = ${workspaceId} and usage_source = 'unavailable' and created_at > date_trunc('month', now())) as unreported_usage_calls,
    (select count(*)::int from email_threads where workspace_id = ${workspaceId} and needs_review) as unassigned_threads,
    (select count(*)::int from notifications where workspace_id = ${workspaceId} and read_at is null) as unread_notifications`;
  return s as Record<string, number>;
}

type Side = { label: string; answered: number; sent: number };
/** caveat: what the numbers can't say (few emails, different people), always shown with them. */
export type ReplyInsight = { key: string; title: string; a: Side; b: Side; rule: string; caveat: string };

/** What can be read off a first email, each with the words to say it either way round. */
const TRAITS: { key: string; has: (e: { words: number; subject: string; namedWork: boolean }) => boolean; yes: string; no: string;
  win: { title: string; rule: string }; lose: { title: string; rule: string } }[] = [
  { key: "short", has: (e) => e.words <= 120, yes: "Under 120 words", no: "Longer",
    win: { title: "So far, your shorter emails got more answers.", rule: "Keep first emails under 120 words." },
    lose: { title: "So far, your longer emails got more answers.", rule: "First emails may run past 120 words when there is something real to say." } },
  { key: "question_subject", has: (e) => /\?\s*$/.test(e.subject), yes: "Question as subject", no: "Other subjects",
    win: { title: "So far, a question as the subject got more answers.", rule: "Make the subject of first emails a short, specific question." },
    lose: { title: "So far, plain subjects got more answers.", rule: "Give first emails a plain, specific subject, not a question." } },
  { key: "named_work", has: (e) => e.namedWork, yes: "Named their work", no: "Didn't",
    win: { title: "So far, naming their work went with more answers.", rule: "In first emails, name one specific piece of the person's work." },
    lose: { title: "So far, getting to the point went with more answers.", rule: "In first emails, get to the ask quickly instead of describing their work." } },
];

/**
 * One pattern in which of the owner's first emails got answers, only if the numbers really show one: at least 10 emails sent
 * a week or more ago, at least 5 on each side, and a gap of 20 points or more. Counts only; no guessing. A pattern the owner
 * already took or waved off (its rule is in Memory, on or off) is not shown again.
 */
export async function replyInsight(sql: Db, workspaceId: string): Promise<ReplyInsight | null> {
  const rows = await sql<{ subject: string; body_text: string; validation: { checks?: { name: string; status: string }[] } | null; answered: boolean }[]>`
    select v.subject, v.body_text, v.validation,
      exists (select 1 from email_messages m join email_threads t on t.id = m.thread_id
        where m.workspace_id = ${workspaceId} and t.account_id = s.email_account_id and t.provider_thread_id = s.provider_thread_id
          and m.direction = 'inbound' and coalesce(m.classification, '') not in ('automatic_response', 'delivery_failure')) as answered
    from sent_messages s join email_drafts d on d.id = s.draft_id join draft_versions v on v.draft_id = d.id and v.version = d.current_version
    where s.workspace_id = ${workspaceId} and s.source = 'atlas' and d.kind = 'initial' and s.sent_at < now() - interval '7 days'`;
  if (rows.length < 10) return null;
  const emails = rows.map((r) => ({
    words: r.body_text.trim().split(/\s+/).filter(Boolean).length, subject: r.subject, answered: r.answered,
    namedWork: !!r.validation?.checks?.some((c) => c.name === "Research reference" && c.status === "pass"),
  }));
  const taken = new Set((await sql`select lower(value) as v from profile_facts where workspace_id = ${workspaceId} and kind = 'preference'`).map((r) => r.v as string));
  let best: (ReplyInsight & { gap: number }) | null = null;
  for (const t of TRAITS) {
    const side = (yes: boolean, label: string): Side => { const g = emails.filter((e) => t.has(e) === yes); return { label, sent: g.length, answered: g.filter((e) => e.answered).length }; };
    const a = side(true, t.yes), b = side(false, t.no);
    if (a.sent < 5 || b.sent < 5) continue;
    const diff = a.answered / a.sent - b.answered / b.sent;
    if (Math.abs(diff) < 0.2) continue;
    const say = diff > 0 ? t.win : t.lose;
    if (taken.has(say.rule.toLowerCase())) continue;
    if (!best || Math.abs(diff) > best.gap) best = { key: t.key, title: say.title, rule: say.rule, a: diff > 0 ? a : b, b: diff > 0 ? b : a, gap: Math.abs(diff), caveat: "" };
  }
  if (!best) return null;
  const total = best.a.sent + best.b.sent;
  // Observed, not proven: the groups went to different people at different times. With few emails it may be chance.
  const caveat = total < 40 ? `Only ${total} emails, and they went to different people, so this may be chance.` : "They went to different people, so this shows what went together, not what caused it.";
  return { key: best.key, title: best.title, rule: best.rule, a: best.a, b: best.b, caveat };
}

export type HomeDigest = {
  /** The visit before this one; null on the first visit (nothing to compare with). */
  since: Date | null;
  results: number; sent: number; replies: number; finished: { id: string; title: string }[];
  working: { id: string; title: string; step: string | null }[];
};

/**
 * "Since you were last here": what Atlas did while the owner was away, and what it is doing now. Counts come straight
 * from the records (results kept, emails that left, real replies, runs that ended); auto-replies and bounces aren't
 * replies. Marks this visit: a visit starts after 30 minutes away, so a refresh doesn't empty it.
 */
export async function homeDigest(sql: Db, workspaceId: string, now = new Date()): Promise<HomeDigest> {
  const [w] = await sql`update workspaces set
      digest_from = case when home_seen_at is null or home_seen_at < ${now}::timestamptz - interval '30 minutes' then home_seen_at else digest_from end,
      home_seen_at = case when home_seen_at is null or home_seen_at < ${now}::timestamptz - interval '30 minutes' then ${now} else home_seen_at end
    where id = ${workspaceId} returning digest_from`;
  const since: Date | null = w?.digest_from ?? null;
  const working = (await sql`select p.id, p.title, p.current_step as step from projects p
    where p.workspace_id = ${workspaceId} and exists (select 1 from ai_runs r where r.project_id = p.id and r.status in ('queued', 'running'))
    order by p.updated_at desc limit 3`) as unknown as HomeDigest["working"];
  if (!since) return { since, results: 0, sent: 0, replies: 0, finished: [], working };
  const [c] = await sql`select
    (select count(*)::int from research_items r where r.workspace_id = ${workspaceId} and r.kind in ('finding', 'opportunity') and r.created_at > ${since})
      + (select count(*)::int from project_contacts pc join projects p on p.id = pc.project_id where p.workspace_id = ${workspaceId}
          and pc.status not in ('discovered', 'skipped') and pc.created_at > ${since}) as results,
    (select count(*)::int from sent_messages where workspace_id = ${workspaceId} and source = 'atlas' and sent_at > ${since}) as sent,
    (select count(*)::int from email_messages m where m.workspace_id = ${workspaceId} and m.direction = 'inbound' and m.sent_at > ${since}
      and m.classification not in ('automatic_response', 'delivery_failure') and exists (select 1 from thread_project_links l where l.thread_id = m.thread_id)) as replies`;
  const finished = (await sql`select distinct on (p.id) p.id, p.title from ai_runs r join projects p on p.id = r.project_id
    where p.workspace_id = ${workspaceId} and r.status = 'completed' and r.ended_at > ${since} and not (r.checkpoint ? 'monitor')
    order by p.id, r.ended_at desc limit 3`) as unknown as HomeDigest["finished"];
  return { since, results: c.results, sent: c.sent, replies: c.replies, finished, working };
}

/** Replies that need no answer: automatic, bounced, a no, or an unsubscribe. */
export const NO_ANSWER_NEEDED = ["automatic_response", "delivery_failure", "rejection", "no_positions", "unsubscribe"];

/**
 * A conversation waits on the owner when its newest message is a real reply from someone (not an auto-reply, bounce,
 * no, or unsubscribe), nobody has answered it since, no reply to it is waiting for approval, and the owner hasn't
 * marked it done after that message. Independent of whether it's filed under a project, and of read/unread.
 * `t` is the email_threads alias.
 */
export function waitsOnYou(sql: Db) {
  return sql`(select m.direction = 'inbound' and coalesce(m.classification, 'unclassified') not in ${sql(NO_ANSWER_NEEDED)}
      and (t.done_at is null or t.done_at < m.sent_at)
    from email_messages m where m.thread_id = t.id order by m.sent_at desc nulls last limit 1)
    and not exists (select 1 from email_drafts d where d.reply_to_thread_id = t.id and d.status in ('pending_approval', 'approved', 'queued', 'sending'))`;
}

/**
 * A conversation waits on them when you wrote last, it isn't marked done, and it didn't bounce. `t` is the
 * email_threads alias. Inbox's "Waiting on them" and Home's "Waiting on others" use this one definition.
 */
export function waitsOnThem(sql: Db) {
  return sql`t.done_at is null and (select m.direction from email_messages m where m.thread_id = t.id and not m.is_draft order by m.sent_at desc limit 1) = 'outbound'
    and not exists (select 1 from email_messages m where m.thread_id = t.id and m.classification = 'delivery_failure')`;
}

export async function repliesWaiting(sql: Db, workspaceId: string): Promise<number> {
  const [r] = await sql`select count(*)::int as n from email_threads t where t.workspace_id = ${workspaceId} and ${waitsOnYou(sql)}`;
  return r.n;
}

export async function markThreadDone(sql: Db, workspaceId: string, threadId: string, done: boolean) {
  await sql`update email_threads set done_at = case when ${done} then now() end where id = ${threadId} and workspace_id = ${workspaceId}`;
}

/**
 * "Later" on a conversation: it leaves your list now and comes back as a reminder on Home on that day, or sooner
 * if they write again (a new message always brings a done conversation back).
 */
export async function snoozeThread(sql: Db, workspaceId: string, threadId: string, days: number) {
  const [t] = await sql`select t.subject, (select l.project_id from thread_project_links l where l.thread_id = t.id limit 1) as project_id,
      (select a.contact_id from email_messages m join contact_email_addresses a on a.workspace_id = m.workspace_id and a.email_normalized = lower(m.from_email)
        where m.thread_id = t.id and m.direction = 'inbound' order by m.sent_at desc limit 1) as contact_id
    from email_threads t where t.id = ${threadId} and t.workspace_id = ${workspaceId}`;
  if (!t) throw new Error("Conversation not found");
  const dueOn = new Date(Date.now() + Math.min(90, Math.max(1, Math.round(days))) * 86_400_000).toISOString().slice(0, 10);
  await markThreadDone(sql, workspaceId, threadId, true);
  await addReminder(sql, workspaceId, { text: `Look again: ${(t.subject || "a conversation").slice(0, 200)}`, dueOn, threadId, projectId: t.project_id, contactId: t.contact_id, source: "inbox" });
  return dueOn;
}
