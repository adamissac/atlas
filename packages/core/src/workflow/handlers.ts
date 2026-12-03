import type { Sql } from "../db/client";
import { getProvider } from "../ai/registry";
import { projectScope, runAI } from "../ai/gate";
import { ChatSchemaJson, ChatZ, EmailSchemaJson, EmailZ } from "../ai/schemas";
import { AIProviderError } from "../ai/types";
import { addDraftVersion, createDraft, getDraft, validateDraftContent } from "../domain/drafts";
import { verifyAttachments } from "../domain/documents";
import { emitEvent, notify } from "../domain/events";
import { processOutbox, retireMailboxDrafts } from "../domain/outbox";
import { assembleContext, EMAIL_RULES, SECURITY_POLICY } from "../domain/prompt";
import { getProject } from "../domain/projects";
import { assertOutreachAllowed, isWorkspacePaused, PolicyError } from "../domain/policy";
import { syncAccount } from "../email/sync";
import { enqueue, RetryLater, type Job } from "./queue";
import { runProjectStep, type StepDeps } from "./goal-loop";

export { RetryLater };

/** Dispatch a claimed job. Throwing → retry with backoff (up to max_attempts). */
export async function handleJob(sql: Sql, job: Job, deps: StepDeps = {}) {
  switch (job.type) {
    case "project.step":
      return runProjectStep(sql, job, deps);
    case "outbox.process": {
      const r = await processOutbox(sql, job.payload.outboxId as string);
      if (r === "uncertain") throw new RetryLater("Send outcome uncertain; reconciling", 60);
      if (r === "retry") throw new RetryLater("Provider asked us to retry later", 120);
      return; // succeeded, failed, noop, or needs_review (waits for the user in Approvals)
    }
    case "draft.retire":
      await retireMailboxDrafts(sql, job.workspace_id, job.payload.draftId as string);
      return;
    case "mail.backfill": {
      const { runBackfill } = await import("../email/backfill");
      await runBackfill(sql, job.workspace_id, job.payload.accountId as string, job.payload.projectId as string);
      return;
    }
    case "mail.sync":
      await syncAccount(sql, job.workspace_id, job.payload.accountId as string);
      return;
    case "followups.scan":
      return scanFollowUps(sql, job.workspace_id, deps);
    case "draft.regenerate":
      return regenerateDraft(sql, job.workspace_id, job.payload.draftId as string, String(job.payload.instructions ?? ""), deps);
    case "provider.check": {
      const { CodexLocalProvider } = await import("../ai/codex");
      const { recordCodexStatus } = await import("../ai/registry");
      const d = await new CodexLocalProvider().detect();
      await recordCodexStatus(sql, job.workspace_id, d.installed && d.loggedIn, d.loggedIn ? `${d.version} — ${d.detail}` : d.detail, { version: d.version, authMode: d.authMode, checkedBy: job.locked_by });
      await emitEvent(sql, { workspaceId: job.workspace_id, type: d.loggedIn ? "worker.connected" : "provider.disconnected", severity: d.loggedIn ? "info" : "warning", message: d.loggedIn ? `Codex verified on worker: ${d.version} (${d.authMode})` : `Codex not ready on worker: ${d.detail}` });
      return;
    }
    case "agent.chat":
      return answerChat(sql, job.workspace_id, job.project_id!, job.payload.messageId as string, deps);
    default:
      throw new Error(`Unknown job type ${job.type}`);
  }
}

async function generateEmail(sql: Sql, workspaceId: string, projectId: string, task: string, deps: StepDeps) {
  const ctx = await assembleContext(sql, workspaceId, projectId);
  const provider = deps.provider ?? (await getProvider(sql, workspaceId, ctx.project.execution_config.provider));
  const r = await runAI(sql, provider, projectScope(ctx.project), {
    instructions: `${SECURITY_POLICY}\n\nYou write one individually personalized email.\n\n${EMAIL_RULES}`, input: `${ctx.text}\n\n## TASK\n${task}`,
    schema: EmailSchemaJson, schemaName: "personalized_email", model: ctx.project.execution_config.model || undefined, webSearch: false,
  });
  const g = EmailZ.safeParse(r.output);
  if (!g.success) throw new Error("Generated email failed schema validation");
  return { email: g.data, ctx };
}

async function regenerateDraft(sql: Sql, workspaceId: string, draftId: string, instructions: string, deps: StepDeps) {
  const { draft, current, attachments, claims } = await getDraft(sql, workspaceId, draftId);
  await assertOutreachAllowed(sql, { workspaceId, projectId: draft.project_id, email: current.to_email, contactId: draft.contact_id });
  const task = `Rewrite this email draft. ${instructions ? `User feedback: ${instructions}` : "Improve specificity and concision."}
Keep only facts that are supported by the sources below and the user profile.
Current subject: ${current.subject}
Current body:
${current.body_text}
Supporting sources:
${claims.map((c) => `- ${c.claim} (${c.source_url})`).join("\n")}`;
  const { email, ctx } = await generateEmail(sql, workspaceId, draft.project_id, task, deps);
  const sig = (ctx.project.email_config.signature || "").trim();
  const body = sig && !email.body.includes(sig) ? `${email.body.trim()}\n\n${sig}` : email.body.trim();
  const problems = await verifyAttachments(sql, attachments);
  const validation = validateDraftContent({
    to: current.to_email, subject: email.subject, body, verifiedEmails: [current.to_email], requiredAttachmentCount: attachments.length, attachedCount: attachments.length,
    attachmentProblems: problems, referenceTitles: [], targetLength: ctx.project.email_config.target_length, kind: draft.kind,
  });
  await addDraftVersion(sql, workspaceId, draftId, { subject: email.subject, body, generatedBy: "ai", validation, rationale: email.rationale, promptVersion: ctx.promptVersion });
}

async function answerChat(sql: Sql, workspaceId: string, projectId: string, messageId: string, deps: StepDeps) {
  const ctx = await assembleContext(sql, workspaceId, projectId);
  const history = await sql`select role, content from agent_messages where project_id = ${projectId} and created_at <= (select created_at from agent_messages where id = ${messageId}) order by created_at desc limit 20`;
  const research = await sql`select c.full_name, o.name as org, pc.status, pc.relevance_score, pc.alignment from project_contacts pc join contacts c on c.id = pc.contact_id
    left join organizations o on o.id = c.organization_id where pc.project_id = ${projectId} order by pc.updated_at desc limit 30`;
  const provider = deps.provider ?? (await getProvider(sql, workspaceId, ctx.project.execution_config.provider));
  try {
    const r = await runAI(sql, provider, projectScope(ctx.project), {
      instructions: `${SECURITY_POLICY}\n\nYou are the project's agent answering the user in a chat. You cannot change settings yourself; if the user asks for a permanent configuration change, describe it in suggested_permanent_change so Atlas can ask them to confirm.`,
      input: `${ctx.text}\n\n## CURRENT RESEARCH STATE\n${research.map((x) => `- ${x.full_name} (${x.org ?? ""}): ${x.status}, relevance ${x.relevance_score ?? "?"} — ${x.alignment ?? ""}`).join("\n") || "(none yet)"}\n\n## CONVERSATION (oldest first)\n${[...history].reverse().map((h) => `${h.role.toUpperCase()}: ${h.content}`).join("\n")}`,
      schema: ChatSchemaJson, schemaName: "agent_chat", model: ctx.project.execution_config.model || undefined, webSearch: true,
    });
    const c = ChatZ.parse(r.output);
    await sql`insert into agent_messages (workspace_id, project_id, role, content) values (${workspaceId}, ${projectId}, 'agent', ${c.reply})`;
    if (c.suggested_permanent_change) {
      await sql`insert into agent_messages (workspace_id, project_id, role, kind, content, status) values (${workspaceId}, ${projectId}, 'system', 'permanent_change_request', ${c.suggested_permanent_change}, 'pending_answer')`;
    }
    await sql`update agent_messages set status = 'answered' where id = ${messageId} and status = 'new' and kind = 'chat'`;
  } catch (e) {
    const msg = e instanceof AIProviderError ? e.message : `Agent error: ${(e as Error).message}`;
    await sql`insert into agent_messages (workspace_id, project_id, role, content) values (${workspaceId}, ${projectId}, 'system', ${msg})`;
    if (!(e instanceof AIProviderError)) throw e;
  }
}

/** Follow-ups: re-checks the conversation before preparing anything. Never sends. */
export async function scanFollowUps(sql: Sql, workspaceId: string, deps: StepDeps) {
  if (await isWorkspacePaused(sql, workspaceId)) return; // durable stop: nothing is drafted while paused
  // A follow-up is only prepared from a fresh view of the mailbox; if any account can't sync, wait.
  const accounts = await sql`select id, email from email_accounts where workspace_id = ${workspaceId} and status = 'connected'`;
  for (const a of accounts) {
    try { await syncAccount(sql, workspaceId, a.id); } catch (e) {
      throw new RetryLater(`Mailbox ${a.email} could not be synced (${(e as Error).message.slice(0, 120)}); follow-ups wait for a fresh sync`, 900);
    }
  }
  const due = await sql`select f.*, d.recipient_email_normalized, s.provider_thread_id, s.subject, t.id as thread_id
    from follow_up_tasks f join email_drafts d on d.id = f.original_draft_id
    left join sent_messages s on s.draft_id = d.id left join email_threads t on t.provider_thread_id = s.provider_thread_id
    where f.workspace_id = ${workspaceId} and f.status = 'pending' and f.due_at <= now() limit 10`;
  for (const f of due) {
    const [reply] = f.thread_id ? await sql`select classification from email_messages where thread_id = ${f.thread_id} and direction = 'inbound' limit 1` : [];
    const [supp] = await sql`select 1 from contact_suppressions where workspace_id = ${workspaceId} and email_normalized = ${f.recipient_email_normalized}`;
    const [prior] = await sql`select count(*)::int as n from email_drafts where workspace_id = ${workspaceId} and kind = 'follow_up' and recipient_email_normalized = ${f.recipient_email_normalized}`;
    if (reply || supp || prior.n >= 1 || !f.thread_id) {
      const reason = reply ? "Reply received" : supp ? "Recipient suppressed" : prior.n ? "A follow-up already exists" : "Original message not found";
      await sql`update follow_up_tasks set status = 'cancelled', cancel_reason = ${reason} where id = ${f.id}`;
      continue;
    }
    const p = await getProject(sql, workspaceId, f.project_id);
    try {
      await assertOutreachAllowed(sql, { workspaceId, projectId: f.project_id, email: f.recipient_email_normalized, contactId: f.contact_id });
    } catch (e) {
      if (!(e instanceof PolicyError)) throw e;
      await sql`update follow_up_tasks set status = 'cancelled', cancel_reason = ${e.message} where id = ${f.id}`;
      continue;
    }
    const thread = await sql`select direction, body_text, sent_at from email_messages where thread_id = ${f.thread_id} order by sent_at`;
    const { email } = await generateEmail(sql, workspaceId, f.project_id, `Write a brief, polite follow-up (60-110 words) to an unanswered email sent on ${new Date(thread[0]?.sent_at ?? f.created_at).toDateString()}. Do not repeat the original verbatim; add one new, genuinely relevant point if available, otherwise keep it short. Original email:\n${thread[0]?.body_text ?? ""}`, deps);
    const original = await getDraft(sql, workspaceId, f.original_draft_id);
    const body = p.email_config.signature ? `${email.body.trim()}\n\n${p.email_config.signature}` : email.body.trim();
    const validation = validateDraftContent({ to: original.current.to_email, subject: email.subject, body, verifiedEmails: [original.current.to_email], requiredAttachmentCount: 0, attachedCount: 0, attachmentProblems: [], referenceTitles: [], targetLength: "60-110 words", kind: "follow_up" });
    await createDraft(sql, { workspaceId, projectId: f.project_id, contactId: f.contact_id, kind: "follow_up", to: original.current.to_email, subject: `Re: ${f.subject ?? original.current.subject}`, body, attachments: [], validation, generatedBy: "ai", replyToThreadId: f.thread_id, rationale: email.rationale });
    await sql`update follow_up_tasks set status = 'drafted' where id = ${f.id}`;
    await emitEvent(sql, { workspaceId, projectId: f.project_id, type: "followup.drafted", message: `Follow-up drafted for ${original.current.to_email}` });
    await notify(sql, { workspaceId, kind: "followup", title: "Follow-up ready for review", body: original.current.to_email, link: "/approvals" });
  }
}

/** Periodic scheduler (called by the worker every few minutes). */
export async function scheduleRecurring(sql: Sql) {
  const slot = Math.floor(Date.now() / (15 * 60_000));
  const accounts = await sql`select id, workspace_id from email_accounts where status = 'connected'`;
  for (const a of accounts) await enqueue(sql, { workspaceId: a.workspace_id, type: "mail.sync", payload: { accountId: a.id }, idempotencyKey: `sync:${a.id}:p${slot}`, priority: 60 });
  const ws = await sql`select distinct workspace_id from follow_up_tasks where status = 'pending' and due_at <= now()`;
  for (const w of ws) await enqueue(sql, { workspaceId: w.workspace_id, type: "followups.scan", idempotencyKey: `fu:${w.workspace_id}:${slot}`, priority: 70 });
}

/** Applies each workspace's log-retention setting (agent events, read notifications, finished jobs). */
export async function applyRetention(sql: Sql) {
  const ws = await sql`select id, (settings->>'retention_days')::int as days from workspaces where coalesce((settings->>'retention_days')::int, 0) > 0`;
  for (const w of ws) {
    const cutoff = `${w.days} days`;
    await sql`delete from agent_events where workspace_id = ${w.id} and created_at < now() - ${cutoff}::interval`;
    await sql`delete from notifications where workspace_id = ${w.id} and read_at is not null and created_at < now() - ${cutoff}::interval`;
    await sql`delete from workflow_jobs where workspace_id = ${w.id} and status in ('succeeded','cancelled') and updated_at < now() - ${cutoff}::interval`;
  }
}
