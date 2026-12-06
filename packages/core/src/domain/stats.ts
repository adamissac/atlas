import type { Db } from "../db/client";
import { POSITIVE } from "../email/classify";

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
    (select coalesce(sum(estimated_cost_usd),0)::float from usage_records where workspace_id = ${workspaceId} and created_at > date_trunc('month', now())) as api_spend_month,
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
