// What a project started from the chat is doing, shown in the chat itself: its real steps (from agent_events), the
// counts that say whether it is getting anywhere, and the emails it wrote, each with Send / Edit / Skip.
// Sending stays exactly as everywhere else: the shown version is approved, then it goes through the outbox.
import type { Sql } from "../db/client";
import { approveDraft, rejectDraft, type Validation } from "../domain/drafts";
import { audit } from "../domain/events";
import { requestSend } from "../domain/outbox";

export type FollowStep = { text: string; at: string; tone?: "ok" | "warn" | "err" };
export type FollowDraft = { id: string; version: number; status: string; to: string; name: string | null; subject: string; body: string; passed: boolean; problems: string[] };
export type ProjectFollow = {
  id: string; title: string; status: string; running: boolean; question: string | null; reading: boolean;
  searches: number; results: number; steps: FollowStep[]; drafts: FollowDraft[]; sent: number; waiting: number;
};

const NOISY = new Set(["ai.usage", "agent.retry", "agent.message", "agent.reasoning"]);

/** One project, as the chat shows it under "Started …". Read-only. */
export async function followProject(sql: Sql, workspaceId: string, projectId: string): Promise<ProjectFollow | null> {
  const [p] = await sql`select id, title, status, understanding from projects where id = ${projectId} and workspace_id = ${workspaceId}`;
  if (!p) return null;
  const [run] = await sql`select id, status from ai_runs where project_id = ${projectId} and workspace_id = ${workspaceId} order by created_at desc limit 1`;
  const reading = !run && (await sql`select 1 from workflow_jobs where project_id = ${projectId} and type = 'project.interpret' and status in ('queued', 'running') limit 1`).length > 0;
  const events = await sql`select type, severity, message, created_at from agent_events
    where workspace_id = ${workspaceId} and project_id = ${projectId} ${run ? sql`and (run_id = ${run.id} or run_id is null)` : sql``}
    order by created_at desc limit 40`;
  const steps: FollowStep[] = events.filter((e) => !NOISY.has(e.type) && e.message).slice(0, 14).reverse().map((e) => ({
    text: String(e.message).slice(0, 240), at: new Date(e.created_at).toISOString(),
    tone: e.severity === "error" ? "err" : e.severity === "warning" ? "warn" : undefined,
  }));
  const [c] = await sql`select
      (select count(*)::int from agent_events where workspace_id = ${workspaceId} and project_id = ${projectId} and type = 'tool.web_search' ${run ? sql`and run_id = ${run.id}` : sql``}) as searches,
      (select count(*)::int from research_items where project_id = ${projectId} and workspace_id = ${workspaceId} and kind in ('finding', 'opportunity')) +
      (select count(*)::int from project_contacts where project_id = ${projectId}) as results`;
  const drafts = await sql`select d.id, d.current_version as version, d.status, v.to_email, c.full_name, v.subject, v.body_text, v.validation
    from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version left join contacts c on c.id = d.contact_id
    where d.project_id = ${projectId} and d.workspace_id = ${workspaceId} and d.status in ('pending_approval', 'approved', 'queued', 'sending')
    order by d.created_at limit 10`;
  const [o] = await sql`select count(*) filter (where d.status = 'sent')::int as sent, count(*) filter (where d.status in ('pending_approval', 'approved'))::int as waiting
    from email_drafts d where d.project_id = ${projectId} and d.workspace_id = ${workspaceId}`;
  const u = (p.understanding ?? {}) as { question?: string | null };
  return {
    id: p.id, title: p.title, status: p.status, running: run?.status === "running" || run?.status === "queued" || reading, question: u.question ?? null, reading,
    searches: Number(c.searches), results: Number(c.results), steps,
    drafts: drafts.map((d) => {
      const v = (d.validation ?? {}) as Partial<Validation>;
      return {
        id: d.id, version: d.version, status: d.status, to: d.to_email, name: d.full_name, subject: d.subject ?? "", body: d.body_text ?? "", passed: v.passed !== false,
        problems: (v.checks ?? []).filter((x) => x.status === "fail").map((x) => x.detail || x.name).filter(Boolean).slice(0, 3),
      };
    }),
    sent: o.sent, waiting: o.waiting,
  };
}

/**
 * Send pressed under an email in the chat. The owner saw version `version`; that exact version is approved (refused if it
 * changed) and handed to the outbox, with every usual check: limits, do-not-contact, duplicates, pause.
 */
export async function sendFromChat(sql: Sql, workspaceId: string, userId: string, draftId: string, version: number) {
  const [d] = await sql`select d.status, d.current_version, p.email_config->>'account_id' as account from email_drafts d join projects p on p.id = d.project_id
    where d.id = ${draftId} and d.workspace_id = ${workspaceId}`;
  if (!d) throw new Error("That email is gone.");
  if (d.current_version !== version) throw new Error("This email changed since you saw it. Look at the new version first.");
  if (!d.account) throw new Error("Pick which mailbox this project sends from (open the project, Settings), then press Send again.");
  if (d.status === "pending_approval") await approveDraft(sql, workspaceId, userId, draftId, version);
  else if (d.status !== "approved") throw new Error(`That email is already ${String(d.status).replace(/_/g, " ")}.`);
  await requestSend(sql, workspaceId, userId, draftId, d.account);
  await audit(sql, { workspaceId, userId, action: "email.sent_from_chat", entity: "draft", entityId: draftId, metadata: { version } });
}

/** Skip pressed: the email is not sent (rejected, with no reason). */
export async function skipFromChat(sql: Sql, workspaceId: string, userId: string, draftId: string) {
  await rejectDraft(sql, workspaceId, userId, draftId, "");
}
