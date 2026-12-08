import { z } from "zod";
import { STOP_EVENTS } from "../workflow/stop";
import type { Db, Sql } from "../db/client";
import { audit, emitEvent } from "./events";
import { assertTransition, ProjectTransitions } from "./state";

export const ExecutionConfigSchema = z.object({
  provider: z.enum(["atlas", "codex_local", "openai_api", "simulated"]).default("codex_local"),
  model: z.string().max(100).optional().default(""),
  reasoning_effort: z.enum(["minimal", "low", "medium", "high"]).optional().default("medium"),
  mode: z.enum(["research_only", "research_and_drafts", "research_with_approved_outreach"]).default("research_and_drafts"),
  max_runtime_minutes: z.coerce.number().int().min(1).max(24 * 60).default(60),
  max_candidates_per_step: z.coerce.number().int().min(1).max(10).default(2),
  max_qualified_total: z.coerce.number().int().min(1).max(1000).default(25),
  max_steps_per_run: z.coerce.number().int().min(1).max(500).default(20),
  token_budget: z.coerce.number().int().min(0).default(0), // 0 = no app-level token cap
  budget_usd: z.coerce.number().min(0).default(0), // API providers only; 0 = no spending allowed beyond free/subscription
  retry_limit: z.coerce.number().int().min(0).max(10).default(3),
});
export type ExecutionConfig = z.infer<typeof ExecutionConfigSchema>;

export const EmailConfigSchema = z.object({
  account_id: z.string().uuid().optional().or(z.literal("")).default(""),
  sender_name: z.string().max(200).optional().default(""),
  signature: z.string().max(2000).optional().default(""),
  // What the emails are for (domain/prompt.ts EMAIL_PURPOSES): it decides the ask and the ending. "" = as the request says.
  purpose: z.enum(["", "research_position", "discussion", "job", "networking", "other"]).catch("").optional().default(""),
  // B01: the rest of what the emails are for. All optional; "" = not said. Atlas fills them from the request while they
  // are still its own guess; the owner's edits win. Read by emailGuide (domain/prompt.ts).
  audience: z.string().max(300).catch("").optional().default(""),
  relationship: z.enum(["", "first_contact", "met_before", "referred", "existing"]).catch("").optional().default(""),
  desired_result: z.string().max(300).catch("").optional().default(""),
  soft_ask: z.string().max(300).catch("").optional().default(""),
  tone: z.string().max(200).optional().default("warm, concise, professional"),
  target_length: z.string().max(100).optional().default("150-220 words"),
  follow_up_days: z.coerce.number().int().min(0).max(90).default(12),
  daily_send_limit: z.coerce.number().int().min(0).max(50).default(10),
  approval_policy: z.enum(["every_email"]).default("every_email"),
  // "Send without asking": the owner's own switch, off by default. See workflow/autosend.ts for exactly what it allows.
  auto_send: z.preprocess((v) => v === true || v === "true" || v === "on", z.boolean()).default(false),
  allowed_recipient_domains: z.string().max(2000).optional().default(""),
  historical_search_query: z.string().max(500).optional().default(""),
});
export type EmailConfig = z.infer<typeof EmailConfigSchema>;

/** outreach: people → verified email → draft. research: sourced findings. opportunities: postings with deadlines. */
export const WORKFLOWS = ["outreach", "research", "opportunities"] as const;
export type Workflow = (typeof WORKFLOWS)[number];

export const ProjectInputSchema = z.object({
  workflow: z.enum(WORKFLOWS).default("outreach"),
  title: z.string().min(1).max(200),
  description: z.string().max(5000).optional().default(""),
  type: z.string().max(50).default("custom"),
  objective: z.string().max(5000).default(""),
  success_criteria: z.string().max(5000).optional().default(""),
  priority: z.enum(["low", "normal", "high"]).default("normal"),
  start_date: z.string().optional().nullable(),
  deadline: z.string().optional().nullable(),
  targets: z.record(z.string(), z.string()).default({}),
  personal_context: z.record(z.string(), z.unknown()).default({}),
  email_config: EmailConfigSchema.default(EmailConfigSchema.parse({})),
  execution_config: ExecutionConfigSchema.default(ExecutionConfigSchema.parse({})),
  master_prompt: z.string().max(200_000).default(""),
  documents: z.array(z.object({ documentId: z.string().uuid(), usage: z.enum(["context", "required_attachment", "optional_attachment", "internal"]) })).default([]),
});
export type ProjectInput = z.input<typeof ProjectInputSchema>;

/** Preserve the user's raw brief; missing fields are conveniences, not mandatory duplicates. (From PR #3.) */
export function normalizeProjectBrief(input: ProjectInput): ProjectInput {
  const title = input.title?.trim() ?? "";
  const objective = input.objective?.trim() ?? "";
  const prompt = input.master_prompt?.trim() ?? "";
  const brief = prompt || objective;
  if (!title && !brief) throw new Error("Write a project name or describe what you want to do.");
  return { ...input, title: title || brief.replace(/\s+/g, " ").slice(0, 100), objective: objective || prompt.slice(0, 5000), master_prompt: prompt || objective };
}

export async function createProject(sql: Sql, workspaceId: string, userId: string | null, raw: ProjectInput) {
  const input = ProjectInputSchema.parse(raw);
  // Research and Opportunities projects never write email: force the mode so no draft path can run.
  if (input.workflow !== "outreach") input.execution_config.mode = "research_only";
  return sql.begin(async (tx) => {
    const [p] = await tx`
      insert into projects (workspace_id, workflow, title, description, type, objective, success_criteria, priority, start_date, deadline,
        targets, personal_context, email_config, execution_config)
      values (${workspaceId}, ${input.workflow}, ${input.title}, ${input.description}, ${input.type}, ${input.objective}, ${input.success_criteria},
        ${input.priority}, ${input.start_date || null}, ${input.deadline || null}, ${tx.json(input.targets)},
        ${tx.json(input.personal_context as never)}, ${tx.json(input.email_config)}, ${tx.json(input.execution_config)})
      returning id`;
    await tx`insert into prompt_versions (project_id, version, content, note) values (${p.id}, 1, ${input.master_prompt}, 'Initial version')`;
    for (const d of input.documents) {
      await tx`insert into project_documents (project_id, document_id, usage)
        select ${p.id}, id, ${d.usage} from documents where id = ${d.documentId} and workspace_id = ${workspaceId}`;
    }
    await emitEvent(tx, { workspaceId, projectId: p.id, type: "project.created", message: `Project “${input.title}” created` });
    await audit(tx, { workspaceId, userId, action: "project.created", entity: "project", entityId: p.id });
    // Every new outreach project searches its own mailbox history (paginated, resumable) for past correspondence.
    if (input.workflow === "outreach") await (await import("../email/backfill")).startProjectBackfill(tx, workspaceId, p.id);
    return p.id as string;
  });
}

export async function updateProject(sql: Db, workspaceId: string, projectId: string, patch: Partial<z.infer<typeof ProjectInputSchema>>) {
  const p = await getProject(sql, workspaceId, projectId);
  const merged = {
    title: patch.title ?? p.title,
    description: patch.description ?? p.description,
    objective: patch.objective ?? p.objective,
    success_criteria: patch.success_criteria ?? p.success_criteria,
    priority: patch.priority ?? p.priority,
    targets: patch.targets ?? p.targets,
    personal_context: patch.personal_context ?? p.personal_context,
    email_config: EmailConfigSchema.parse({ ...p.email_config, ...(patch.email_config ?? {}) }),
    execution_config: ExecutionConfigSchema.parse({ ...p.execution_config, ...(patch.execution_config ?? {}) }),
  };
  if (p.workflow !== "outreach") merged.execution_config.mode = "research_only";
  await sql`update projects set title = ${merged.title}, description = ${merged.description}, objective = ${merged.objective},
    success_criteria = ${merged.success_criteria}, priority = ${merged.priority}, targets = ${sql.json(merged.targets as never)},
    personal_context = ${sql.json(merged.personal_context as never)}, email_config = ${sql.json(merged.email_config)},
    execution_config = ${sql.json(merged.execution_config)}, updated_at = now()
    where id = ${projectId} and workspace_id = ${workspaceId}`;
  if (p.workflow === "outreach" && (merged.email_config.historical_search_query ?? "") !== (p.email_config.historical_search_query ?? "")) {
    await (await import("../email/backfill")).startProjectBackfill(sql, workspaceId, projectId);
  }
}

export interface ProjectRow {
  id: string; workspace_id: string; workflow: Workflow; title: string; description: string; type: string; objective: string; success_criteria: string;
  priority: string; status: string; start_date: string | null; deadline: string | null; targets: Record<string, string>;
  personal_context: Record<string, unknown>; email_config: EmailConfig; execution_config: ExecutionConfig; current_step: string | null;
  /** The user's original request, untouched, and what Atlas made of it. */
  brief: string | null; understanding: Record<string, unknown>;
  last_activity_at: Date | null; created_at: Date; updated_at: Date;
  /** Scheduled re-checks of a research project (workflow/monitor.ts). */
  monitor_every: "daily" | "weekly" | null; monitor_next_at: Date | null; monitor_last_at: Date | null;
}

export async function getProject(sql: Db, workspaceId: string, projectId: string): Promise<ProjectRow> {
  const [p] = await sql`select * from projects where id = ${projectId} and workspace_id = ${workspaceId}`;
  if (!p) throw new Error("Project not found");
  p.execution_config = ExecutionConfigSchema.parse(p.execution_config ?? {});
  p.email_config = EmailConfigSchema.parse(p.email_config ?? {});
  return p as unknown as ProjectRow;
}

export async function listProjects(sql: Db, workspaceId: string, opts: { includeArchived?: boolean } = {}) {
  return sql`
    select p.*,
      (select count(*)::int from project_contacts pc where pc.project_id = p.id) as contacts,
      (select count(*)::int from project_contacts pc where pc.project_id = p.id and pc.status not in ('discovered','skipped')) as qualified,
      (select count(*)::int from sent_messages s where s.project_id = p.id and s.source = 'atlas') as sent,
      (select count(*)::int from research_items r where r.project_id = p.id and r.kind in ('finding','opportunity') and coalesce(r.user_status, '') <> 'dismissed') as results,
      (select count(distinct l.thread_id)::int from thread_project_links l join email_messages m on m.thread_id = l.thread_id
         where l.project_id = p.id and m.direction = 'inbound' and coalesce(m.classification, '') not in ('automatic_response', 'delivery_failure')) as replies,
      (select count(*)::int from email_drafts d where d.project_id = p.id and d.status = 'pending_approval') as pending_approval,
      (select r.status from ai_runs r where r.project_id = p.id order by r.created_at desc limit 1) as run_status,
      (select r.stop_reason from ai_runs r where r.project_id = p.id order by r.created_at desc limit 1) as run_stop_reason,
      (select e.type from ai_runs r join agent_events e on e.run_id = r.id and e.type in ${sql(STOP_EVENTS)}
         where r.project_id = p.id and r.id = (select r2.id from ai_runs r2 where r2.project_id = p.id order by r2.created_at desc limit 1)
         order by e.id desc limit 1) as run_stop_type
    from projects p
    where p.workspace_id = ${workspaceId} ${opts.includeArchived ? sql`` : sql`and p.status <> 'archived'`}
    order by p.status = 'active' desc, coalesce(p.last_activity_at, p.created_at) desc`;
}

export async function setProjectStatus(sql: Db, workspaceId: string, projectId: string, to: string) {
  const p = await getProject(sql, workspaceId, projectId);
  if (p.status === to) return;
  assertTransition("project", ProjectTransitions, p.status, to);
  await sql`update projects set status = ${to}, updated_at = now() where id = ${projectId}`;
}

// ─── master prompt versions ───
export async function getPromptVersions(sql: Db, projectId: string) {
  return sql<{ id: string; version: number; content: string; note: string | null; created_at: Date }[]>`
    select * from prompt_versions where project_id = ${projectId} order by version desc`;
}

export async function getCurrentPrompt(sql: Db, projectId: string) {
  const [v] = await sql<{ version: number; content: string }[]>`select version, content from prompt_versions where project_id = ${projectId} order by version desc limit 1`;
  return v ?? { version: 0, content: "" };
}

/** Saves a new immutable version (no-op when content is unchanged). */
export async function savePromptVersion(sql: Sql, workspaceId: string, projectId: string, content: string, note?: string) {
  await getProject(sql, workspaceId, projectId);
  return sql.begin(async (tx) => {
    const [cur] = await tx`select version, content from prompt_versions where project_id = ${projectId} order by version desc limit 1 for update`;
    if (cur && cur.content === content) return cur.version as number;
    const next = (cur?.version ?? 0) + 1;
    await tx`insert into prompt_versions (project_id, version, content, note) values (${projectId}, ${next}, ${content}, ${note ?? null})`;
    await emitEvent(tx, { workspaceId, projectId, type: "prompt.updated", message: `Master prompt saved as version ${next}` });
    return next;
  });
}

/**
 * Deletes a project with its people, findings and emails. Refused while one of its emails is going out (queued, sending or
 * not yet confirmed), so a send is never left without its record. Emails already sent stay in the mailbox they went from.
 */
export async function deleteProject(sql: Sql, workspaceId: string, userId: string | null, projectId: string) {
  return sql.begin(async (tx) => {
    const [p] = await tx`select id, title from projects where id = ${projectId} and workspace_id = ${workspaceId} for update`;
    if (!p) throw new Error("That project is already gone.");
    const [busy] = await tx`select count(*)::int as n from email_drafts where project_id = ${projectId} and workspace_id = ${workspaceId} and status in ('queued', 'sending', 'uncertain')`;
    if (busy.n) throw new Error(`${busy.n === 1 ? "An email" : `${busy.n} emails`} from this project ${busy.n === 1 ? "is" : "are"} going out right now. Try again in a minute.`);
    await tx`update workflow_jobs set status = 'cancelled', updated_at = now() where project_id = ${projectId} and workspace_id = ${workspaceId} and status = 'queued'`;
    await tx`delete from projects where id = ${projectId} and workspace_id = ${workspaceId}`;
    await audit(tx, { workspaceId, userId, action: "project.deleted", entity: "project", entityId: projectId, metadata: { title: p.title } });
    return p.title as string;
  });
}
