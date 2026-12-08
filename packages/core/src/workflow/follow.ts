// What a project started from the chat is doing, shown in the chat itself: its real steps (from agent_events), the
// counts that say whether it is getting anywhere, and the emails it wrote, each with Send / Edit / Skip.
// Sending stays exactly as everywhere else: the shown version is approved, then it goes through the outbox.
import type { Sql } from "../db/client";
import { approveDraft, rejectDraft, type Validation } from "../domain/drafts";
import { audit } from "../domain/events";
import { requestSend } from "../domain/outbox";

export type FollowStep = { text: string; at: string; tone?: "ok" | "warn" | "err"; /** A raw search or checkpoint: the chat shows it, the project page keeps it in the full log. */ raw?: boolean };
export type FollowDraft = {
  id: string; version: number; status: string; to: string; name: string | null; subject: string; body: string;
  /** Checked and passed. An email whose checks never ran is not "passed". */
  passed: boolean; checked: boolean; problems: string[];
  /** The mailbox it goes out from (null: none chosen or that mailbox isn't connected) and the files it carries. */
  from: string | null; attachments: string[];
};
export type ProjectFollow = {
  id: string; title: string; status: string; running: boolean; question: string | null; reading: boolean;
  /** Counted for the latest run only (searches made, new things found), so they are never mixed with project totals. */
  searches: number; foundThisRun: number;
  /** Project totals: everything found, emails waiting for you (and how many of those need fixing first), emails sent. */
  results: number; steps: FollowStep[]; drafts: FollowDraft[]; sent: number; waiting: number; needsFixing: number;
  /** While it runs: what it is doing now, from the last thing it recorded ("Searching the web"). Null when idle. */
  phase: string | null;
  /** When the latest run started (ISO), so "last run" can say when. */
  runAt: string | null;
  /** People this run (outreach only): found, checked, and what became of them. Null for other projects or no run. */
  pipeline: { found: number; checked: number; alreadyEmailed: number; notFit: number; unconfirmed: number; noAddress: number; written: number } | null;
};

/** Raw steps (search queries, checkpoints, malformed model output): marked, so the project page can keep them to its full log. */
const RAW = new Set(["tool.web_search", "tool.command", "checkpoint.saved", "research.deep_started", "research.invalid_output", "research.candidate_rejected"]);

/** What the latest recorded step says Atlas is doing. Only real events; nothing estimated. */
export function phaseOf(type: string | undefined): string {
  if (!type) return "Starting";
  if (type === "tool.web_search" || type === "research.started") return "Searching the web";
  if (type === "research.deep_started" || type === "research.deep") return "Reading their work";
  if (type === "research.deep_skipped" || type === "contact.discovered" || type === "contact.duplicate_detected" || type === "research.result" || type === "candidate.failed") return "Checking what it found";
  if (type === "draft.repair" || type === "approval.requested" || type.startsWith("intro.")) return "Writing emails";
  if (type === "checkpoint.saved") return "Saving progress";
  if (type === "provider.rate_limited") return "Waiting for the AI to accept more requests";
  return "Working";
}

const NOISY = new Set(["ai.usage", "agent.retry", "agent.message", "agent.reasoning"]);

/** One project, as the chat shows it under "Started …". Read-only. */
export async function followProject(sql: Sql, workspaceId: string, projectId: string): Promise<ProjectFollow | null> {
  const [p] = await sql`select id, title, status, understanding, workflow from projects where id = ${projectId} and workspace_id = ${workspaceId}`;
  if (!p) return null;
  const [run] = await sql`select id, status, created_at from ai_runs where project_id = ${projectId} and workspace_id = ${workspaceId} order by created_at desc limit 1`;
  const reading = !run && (await sql`select 1 from workflow_jobs where project_id = ${projectId} and type = 'project.interpret' and status in ('queued', 'running') limit 1`).length > 0;
  const events = await sql`select type, severity, message, created_at from agent_events
    where workspace_id = ${workspaceId} and project_id = ${projectId} ${run ? sql`and (run_id = ${run.id} or run_id is null)` : sql``}
    order by created_at desc limit 40`;
  const steps: FollowStep[] = events.filter((e) => !NOISY.has(e.type) && e.message).slice(0, 14).reverse().map((e) => ({
    text: String(e.message).slice(0, 240), at: new Date(e.created_at).toISOString(),
    tone: e.severity === "error" ? "err" : e.severity === "warning" ? "warn" : undefined, ...(RAW.has(e.type) ? { raw: true } : {}),
  }));
  const [c] = await sql`select
      (select count(*)::int from agent_events where workspace_id = ${workspaceId} and project_id = ${projectId} and type = 'tool.web_search' ${run ? sql`and run_id = ${run.id}` : sql``}) as searches,
      (select count(*)::int from research_items where project_id = ${projectId} and workspace_id = ${workspaceId} and kind in ('finding', 'opportunity')) +
      (select count(*)::int from project_contacts where project_id = ${projectId}) as results,
      ${run ? sql`(select count(*)::int from research_items where project_id = ${projectId} and workspace_id = ${workspaceId} and kind in ('finding', 'opportunity') and created_at >= ${run.created_at}) +
      (select count(*)::int from project_contacts where project_id = ${projectId} and created_at >= ${run.created_at})` : sql`0`} as found_this_run`;
  const drafts = await sql`select d.id, d.current_version as version, d.status, v.to_email, c.full_name, v.subject, v.body_text, v.validation,
      (select a.email from email_accounts a where a.workspace_id = d.workspace_id and a.status = 'connected'
        and a.id = coalesce((select t.account_id from email_threads t where t.id = d.reply_to_thread_id), nullif(p.email_config->>'account_id', '')::uuid)) as from_email,
      coalesce((select array_agg(x.filename order by x.filename) from draft_attachments x where x.draft_version_id = v.id), '{}') as files
    from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version join projects p on p.id = d.project_id left join contacts c on c.id = d.contact_id
    where d.project_id = ${projectId} and d.workspace_id = ${workspaceId} and d.status in ('pending_approval', 'approved', 'queued', 'sending')
    order by d.created_at limit 10`;
  const [o] = await sql`select count(*) filter (where d.status = 'sent')::int as sent, count(*) filter (where d.status in ('pending_approval', 'approved'))::int as waiting,
      count(*) filter (where d.status = 'pending_approval' and not coalesce((v.validation->>'passed')::boolean, false))::int as needs_fixing
    from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version where d.project_id = ${projectId} and d.workspace_id = ${workspaceId}`;
  const u = (p.understanding ?? {}) as { question?: string | null };
  const running = run?.status === "running" || run?.status === "queued" || reading;
  const pipeline = run && p.workflow === "outreach" ? (await sql`select
      count(*) filter (where created_at >= ${run.created_at})::int as found,
      count(*) filter (where updated_at >= ${run.created_at} and stage <> 'discovered')::int as checked,
      count(*) filter (where updated_at >= ${run.created_at} and stage = 'skipped' and last_error like 'Already contacted%')::int as already_emailed,
      count(*) filter (where updated_at >= ${run.created_at} and stage = 'rejected')::int as not_fit,
      count(*) filter (where updated_at >= ${run.created_at} and stage = 'needs_review')::int as unconfirmed,
      count(*) filter (where updated_at >= ${run.created_at} and stage = 'skipped' and last_error like 'No verified email%')::int as no_address,
      count(*) filter (where updated_at >= ${run.created_at} and stage = 'drafted')::int as written
    from project_candidates where project_id = ${projectId} and workspace_id = ${workspaceId}`)[0] : null;
  return {
    id: p.id, title: p.title, status: p.status, running, question: u.question ?? null, reading,
    phase: running ? (reading ? "Reading your request" : phaseOf(events.find((e) => !NOISY.has(e.type))?.type)) : null,
    runAt: run ? new Date(run.created_at).toISOString() : null,
    pipeline: pipeline && { found: pipeline.found, checked: pipeline.checked, alreadyEmailed: pipeline.already_emailed, notFit: pipeline.not_fit, unconfirmed: pipeline.unconfirmed, noAddress: pipeline.no_address, written: pipeline.written },
    searches: Number(c.searches), foundThisRun: Number(c.found_this_run), results: Number(c.results), steps,
    drafts: drafts.map((d) => {
      const v = checkState(d.validation);
      return {
        id: d.id, version: d.version, status: d.status, to: d.to_email, name: d.full_name, subject: d.subject ?? "", body: d.body_text ?? "",
        passed: v.passed, checked: v.checked, problems: v.problems, from: d.from_email ?? null, attachments: d.files ?? [],
      };
    }),
    sent: o.sent, waiting: o.waiting, needsFixing: o.needs_fixing,
  };
}

/**
 * What an email's checks say, the same way everywhere (review screen, chat, project page). Checks that never ran are not
 * a pass: "checked" is false and the email can't be sent until they run.
 */
export function checkState(validation: unknown): { checked: boolean; passed: boolean; problems: string[]; warnings: string[] } {
  const v = (validation ?? {}) as Partial<Validation>;
  const checked = typeof v.passed === "boolean" && Array.isArray(v.checks);
  const list = (status: "fail" | "warn") => (v.checks ?? []).filter((x) => x.status === status).map((x) => x.detail || x.name).filter(Boolean).slice(0, 5);
  return { checked, passed: checked && v.passed === true, problems: list("fail"), warnings: list("warn") };
}

/**
 * Send pressed on one email (review screen or chat). The person saw version `version`; that exact version is approved
 * (refused if it changed) and handed to the outbox, with every usual check: limits, do-not-contact, duplicates, pause.
 * It goes out from the mailbox that owns the conversation (replies), the one chosen for the project, or a standalone
 * email's own; `accountId`, when
 * given, must be that same mailbox.
 */
export async function sendThisVersion(sql: Sql, workspaceId: string, userId: string, draftId: string, version: number, accountId?: string) {
  const [d] = await sql`select d.status, d.current_version, d.reply_to_thread_id, d.project_id, coalesce(p.email_config->>'account_id', d.account_id::text) as project_account,
      (select t.account_id from email_threads t where t.id = d.reply_to_thread_id and t.workspace_id = d.workspace_id) as thread_account
    from email_drafts d left join projects p on p.id = d.project_id where d.id = ${draftId} and d.workspace_id = ${workspaceId}`;
  if (!d) throw new Error("That email is gone.");
  if (d.current_version !== version) throw new Error("This email changed since you saw it. Look at the new version first.");
  let account = d.reply_to_thread_id ? d.thread_account : d.project_account;
  if (!account && !d.project_id && !d.reply_to_thread_id && accountId) {
    // An email outside any project with no mailbox yet: it goes from the mailbox shown on screen, which is now bound to it.
    const [a] = await sql`select id from email_accounts where id = ${accountId} and workspace_id = ${workspaceId} and status = 'connected'`;
    if (a) { await sql`update email_drafts set account_id = ${a.id} where id = ${draftId} and workspace_id = ${workspaceId} and account_id is null`; account = a.id; }
  }
  if (!account) throw new Error(d.project_id ? "Pick which mailbox this project sends from (open the project, Settings), then press Send again." : "Connect a Gmail mailbox first (Settings › Mailboxes), then press Send again.");
  if (accountId && accountId !== account) throw new Error("This email goes out from a different mailbox than the one shown. Reload and look again.");
  if (d.status === "pending_approval") await approveDraft(sql, workspaceId, userId, draftId, version);
  else if (d.status !== "approved") throw new Error(`That email is already ${String(d.status).replace(/_/g, " ")}.`);
  await requestSend(sql, workspaceId, userId, draftId, account, { expectedVersion: version });
  await audit(sql, { workspaceId, userId, action: "email.send_confirmed", entity: "draft", entityId: draftId, metadata: { version } });
}

/** Send pressed under an email in the chat: the same as on the review screen. */
export async function sendFromChat(sql: Sql, workspaceId: string, userId: string, draftId: string, version: number) {
  await sendThisVersion(sql, workspaceId, userId, draftId, version);
}

/** Skip pressed: the email is not sent (rejected, with no reason). Refused if it changed since it was shown. */
export async function skipFromChat(sql: Sql, workspaceId: string, userId: string, draftId: string, version?: number) {
  if (version !== undefined) {
    const [d] = await sql`select current_version from email_drafts where id = ${draftId} and workspace_id = ${workspaceId}`;
    if (d && d.current_version !== version) throw new Error("This email changed since you saw it. Look at the new version first.");
  }
  await rejectDraft(sql, workspaceId, userId, draftId, "");
}
