import type { Sql } from "../db/client";
import { approveDraft, type Validation } from "../domain/drafts";
import { audit, emitEvent } from "../domain/events";
import { requestSend } from "../domain/outbox";

export type AutoSendResult = "off" | "sent" | "waiting";

/**
 * The owner's per-project switch "Send without asking" (email_config.auto_send, off by default). When it is on, an email
 * Atlas wrote for that project is approved on the owner's behalf and handed to the send queue, but only if every check
 * passed with no warning. It goes through the same requestSend as a click on Send: the daily limit, do-not-contact list,
 * workspace pause and one-send-per-version rules all still apply. Replies are never sent this way. Anything that does not
 * qualify simply waits for the owner, as before.
 */
export async function autoSendIfOn(sql: Sql, workspaceId: string, draftId: string): Promise<AutoSendResult> {
  const [d] = await sql`select d.id, d.kind, d.status, d.current_version, d.project_id, p.email_config, v.to_email, v.validation
    from email_drafts d join projects p on p.id = d.project_id join draft_versions v on v.draft_id = d.id and v.version = d.current_version
    where d.id = ${draftId} and d.workspace_id = ${workspaceId}`;
  if (!d || !d.email_config?.auto_send || d.kind === "reply" || d.status !== "pending_approval") return "off";
  const wait = async (why: string) => {
    await emitEvent(sql, { workspaceId, projectId: d.project_id, type: "draft.auto_send_skipped", message: `Email to ${d.to_email} is waiting for you: ${why}`, metadata: { draftId }, severity: "warning" });
    return "waiting" as const;
  };
  const v = d.validation as Validation | null;
  const flagged = (v?.checks ?? []).find((c) => c.status !== "pass");
  if (!v?.passed || flagged) return wait(flagged ? `${flagged.name.toLowerCase()} needs a look` : "it didn't pass its checks");
  const accountId = String(d.email_config.account_id || "");
  if (!accountId) return wait("no mailbox is set to send from");
  const [owner] = await sql`select user_id from workspace_members where workspace_id = ${workspaceId} and role = 'owner' limit 1`;
  if (!owner) return wait("no owner found");
  try {
    await approveDraft(sql, workspaceId, owner.user_id, draftId, d.current_version);
  } catch (e) {
    return wait((e as Error).message);
  }
  await audit(sql, { workspaceId, userId: owner.user_id, action: "draft.auto_approved", entity: "draft", entityId: draftId, metadata: { version: d.current_version, rule: "send_without_asking" } });
  try {
    await requestSend(sql, workspaceId, owner.user_id, draftId, accountId);
  } catch (e) {
    // Approved but not queued (for example, today's limit is reached): it stays approved and the owner can send it later.
    return wait((e as Error).message);
  }
  await emitEvent(sql, { workspaceId, projectId: d.project_id, type: "draft.auto_sent", message: `Sending to ${d.to_email} (send without asking is on)`, metadata: { draftId } });
  return "sent";
}
