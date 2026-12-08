import type { Db } from "../db/client";

/**
 * A fingerprint of when anything Atlas shows last changed, for the whole workspace (the sidebar and Inbox counts are
 * workspace-wide, so every page depends on all of it). Pages ask for it every few seconds (a handful of max() reads)
 * and re-read themselves only when it differs from the one they were rendered with. Compared for equality, never by
 * clock, so neither the browser's clock nor a write that commits late can make a page miss a change.
 */
export async function changeMark(sql: Db, workspaceId: string): Promise<string> {
  const [r] = await sql<{ mark: string }[]>`
    select concat_ws(':',
      (select max(id)::text from agent_events where workspace_id = ${workspaceId} and severity <> 'debug'),
      (select max(updated_at)::text from email_drafts where workspace_id = ${workspaceId}),
      (select max(updated_at)::text from outbox_jobs where workspace_id = ${workspaceId}),
      (select max(updated_at)::text from projects where workspace_id = ${workspaceId}),
      (select max(c.updated_at)::text from project_contacts c join projects p on p.id = c.project_id where p.workspace_id = ${workspaceId}),
      (select max(updated_at)::text from workflow_jobs where workspace_id = ${workspaceId}),
      (select max(greatest(created_at, started_at, ended_at))::text from ai_runs where workspace_id = ${workspaceId}),
      (select max(created_at)::text from email_messages where workspace_id = ${workspaceId}),
      (select concat(max(created_at), '/', count(*) filter (where read_at is null)) from notifications where workspace_id = ${workspaceId}),
      (select max(greatest(s.last_incremental_at, s.last_full_sync_at))::text from email_sync_state s join email_accounts a on a.id = s.account_id where a.workspace_id = ${workspaceId}),
      (select count(*)::text from email_drafts where workspace_id = ${workspaceId}),
      (select count(*)::text from email_messages where workspace_id = ${workspaceId}),
      (select max(updated_at)::text from tasks where workspace_id = ${workspaceId})
    ) as mark`;
  return r.mark;
}
