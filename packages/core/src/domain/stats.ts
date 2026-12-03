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

export async function analytics(sql: Db, workspaceId: string, opts: { from: Date; to: Date; projectId?: string }) {
  const pf = opts.projectId ? sql`and project_id = ${opts.projectId}` : sql``;
  const byProject = await sql`
    select p.id, p.title,
      (select count(*)::int from sent_messages s where s.project_id = p.id and s.source = 'atlas' and s.sent_at between ${opts.from} and ${opts.to}) as sent,
      (select count(distinct m.thread_id)::int from email_messages m join thread_project_links l on l.thread_id = m.thread_id
        where l.project_id = p.id and m.direction = 'inbound' and m.classification not in ('automatic_response','delivery_failure') and m.sent_at between ${opts.from} and ${opts.to}) as replied,
      (select count(distinct m.thread_id)::int from email_messages m join thread_project_links l on l.thread_id = m.thread_id
        where l.project_id = p.id and m.direction = 'inbound' and m.classification in ${sql(POSITIVE)} and m.sent_at between ${opts.from} and ${opts.to}) as positive,
      (select count(*)::int from project_contacts pc where pc.project_id = p.id and pc.status not in ('discovered','skipped') and pc.created_at between ${opts.from} and ${opts.to}) as qualified,
      (select count(*)::int from email_drafts d where d.project_id = p.id and d.created_at between ${opts.from} and ${opts.to}) as drafts,
      (select count(*)::int from email_approvals a join email_drafts d on d.id = a.draft_id where d.project_id = p.id and a.created_at between ${opts.from} and ${opts.to}) as approvals,
      (select coalesce(sum(u.estimated_cost_usd),0)::float from usage_records u where u.project_id = p.id and u.created_at between ${opts.from} and ${opts.to}) as cost
    from projects p where p.workspace_id = ${workspaceId} ${opts.projectId ? sql`and p.id = ${opts.projectId}` : sql``} order by p.created_at`;
  const byOrg = await sql`select o.name, count(*)::int as n from project_contacts pc join contacts c on c.id = pc.contact_id join organizations o on o.id = c.organization_id
    join projects p on p.id = pc.project_id where p.workspace_id = ${workspaceId} and pc.status not in ('discovered','skipped') ${pf}
    and pc.created_at between ${opts.from} and ${opts.to} group by o.name order by n desc limit 15`;
  const daily = await sql`select date_trunc('day', created_at)::date as day, count(*) filter (where type = 'contact.discovered')::int as discovered,
      count(*) filter (where type = 'draft.created')::int as drafts, count(*) filter (where type = 'email.sent')::int as sent, count(*) filter (where type = 'reply.received')::int as replies
    from agent_events where workspace_id = ${workspaceId} ${pf} and created_at between ${opts.from} and ${opts.to} group by 1 order by 1`;
  const sources = await sql`select verification_status, count(*)::int as n from research_claims where workspace_id = ${workspaceId} ${pf}
    and retrieved_at between ${opts.from} and ${opts.to} group by 1`;
  const classes = await sql`select m.classification, count(*)::int as n from email_messages m where m.workspace_id = ${workspaceId} and m.direction = 'inbound'
    and m.sent_at between ${opts.from} and ${opts.to} ${opts.projectId ? sql`and exists (select 1 from thread_project_links l where l.thread_id = m.thread_id and l.project_id = ${opts.projectId})` : sql``}
    group by 1 order by 2 desc`;
  return { byProject, byOrg, daily, sources, classes };
}
