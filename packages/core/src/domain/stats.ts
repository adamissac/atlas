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
