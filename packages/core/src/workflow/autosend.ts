import type { Sql } from "../db/client";
import { emitEvent } from "../domain/events";

export type AutoSendResult = "off" | "sent" | "waiting";

/**
 * "Send without asking" (email_config.auto_send) is PAUSED: every email waits for the owner's own Send on that exact
 * version, first emails and follow-ups alike. A project that had the switch on keeps the setting (nothing is deleted), and
 * its emails simply wait; the first one written after the pause says so once in the project's activity. Nothing here
 * approves or queues anything. To bring automatic sending back, it needs a new, explicit decision (see EMAIL_UX_PROGRESS.md).
 */
export async function autoSendIfOn(sql: Sql, workspaceId: string, draftId: string): Promise<AutoSendResult> {
  const [d] = await sql`select d.project_id, d.kind, p.email_config from email_drafts d left join projects p on p.id = d.project_id
    where d.id = ${draftId} and d.workspace_id = ${workspaceId}`;
  if (!d || !d.email_config?.auto_send || d.kind === "reply") return "off";
  const [told] = await sql`select 1 from agent_events where workspace_id = ${workspaceId} and project_id = ${d.project_id} and type = 'draft.auto_send_paused' limit 1`;
  if (!told) {
    await emitEvent(sql, { workspaceId, projectId: d.project_id, type: "draft.auto_send_paused",
      message: "“Send without asking” is paused for now: every email waits for you to press Send.", metadata: { draftId }, severity: "warning" });
  }
  return "waiting";
}
