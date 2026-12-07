import type { Db, Sql } from "../db/client";
import { audit, emitEvent, notify } from "../domain/events";
import { getCurrentPrompt, getProject, setProjectStatus } from "../domain/projects";
import { assertTransition, RunTransitions } from "../domain/state";
import { cancelProjectJobs, enqueue } from "./queue";

export async function getLiveRun(sql: Db, projectId: string) {
  const [r] = await sql`select * from ai_runs where project_id = ${projectId} and status in ('queued','running','paused') order by created_at desc limit 1`;
  return r ?? null;
}

/** Start (or resume) the project's goal loop. Exactly one live run per project (DB-enforced). */
export async function startProject(sql: Sql, workspaceId: string, projectId: string) {
  return sql.begin(async (tx) => {
    await tx`select id from projects where id = ${projectId} and workspace_id = ${workspaceId} for update`;
    const p = await getProject(tx, workspaceId, projectId);
    if (p.status === "archived") throw new Error("Archived projects cannot run.");
    let run = await getLiveRun(tx, projectId);
    if (run && ["queued", "running"].includes(run.status)) return run.id as string;
    if (!p.objective?.trim() && !p.brief?.trim() && !(await getCurrentPrompt(tx, projectId)).content.trim()) throw new Error("Describe what you want Atlas to do before starting.");
    if (run && run.status === "paused") {
      assertTransition("run", RunTransitions, run.status, "queued");
      // New generation: any step job queued before the pause is now stale and exits without writing.
      [run] = await tx`update ai_runs set status = 'queued', stop_reason = null, generation = generation + 1,
        checkpoint = checkpoint - 'started_at' - 'step_owner' - 'step_owner_until' where id = ${run.id} returning *`;
      await emitEvent(tx, { workspaceId, projectId, runId: run.id, type: "project.resumed", message: `Resumed from checkpoint (step ${run.step_count})` });
    } else if (!run) {
      // Progress lives in project_candidates / discovery_frontier, so a new run continues where the last one stopped.
      [run] = await tx`insert into ai_runs (workspace_id, project_id, provider, model, status, checkpoint, generation)
        values (${workspaceId}, ${projectId}, ${p.execution_config.provider}, ${p.execution_config.model || null}, 'queued',
          ${tx.json({ step: 0, qualified: 0, exhausted: false })}, 1) returning *`;
      await emitEvent(tx, { workspaceId, projectId, runId: run.id, type: "project.started", message: `Agent run started with ${p.execution_config.provider.replace("_", " ")}` });
    }
    // The line under the title said why the last run stopped ("Paused: …") until the first step wrote over it.
    await tx`update projects set current_step = 'Starting' where id = ${projectId}`;
    if (p.status !== "active") {
      await tx`update projects set status = 'active', updated_at = now() where id = ${projectId}`;
    }
    await enqueue(tx, { workspaceId, projectId, type: "project.step", payload: { runId: run.id, generation: run.generation }, idempotencyKey: `step:${run.id}:g${run.generation}:${run.step_count + 1}` });
    return run.id as string;
  });
}

export async function pauseProject(sql: Sql, workspaceId: string, projectId: string, reason = "Paused by user") {
  await sql.begin(async (tx) => {
    await getProject(tx, workspaceId, projectId);
    const run = await getLiveRun(tx, projectId);
    if (run && run.status !== "paused") {
      await tx`update ai_runs set status = 'paused', stop_reason = ${reason}, generation = generation + 1 where id = ${run.id}`;
    }
    await cancelProjectJobs(tx, projectId);
    await setProjectStatus(tx, workspaceId, projectId, "paused").catch(() => {});
    await emitEvent(tx, { workspaceId, projectId, runId: run?.id, type: "project.paused", message: reason });
  });
}

export async function cancelRun(sql: Sql, workspaceId: string, projectId: string) {
  await sql.begin(async (tx) => {
    const run = await getLiveRun(tx, projectId);
    if (!run) return;
    await tx`update ai_runs set status = 'cancelled', stop_reason = 'Cancelled by user', ended_at = now(), generation = generation + 1 where id = ${run.id}`;
    await cancelProjectJobs(tx, projectId);
    await tx`update projects set status = 'paused', updated_at = now() where id = ${projectId} and status = 'active'`;
    await emitEvent(tx, { workspaceId, projectId, runId: run.id, type: "run.cancelled", message: "Execution cancelled" });
  });
}

/** Used by the worker when a stop condition is hit. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
// goalMet: false when the run ended without what was asked for (step limit, nothing left to find): the project is then
// paused, not "completed", so it never reads as done.
export async function stopRun(sql: Db, run: Record<string, any>, status: "paused" | "completed" | "failed", reason: string, eventType: string, severity: "info" | "warning" | "error" = "info", goalMet = status === "completed") {
  await sql`update ai_runs set status = ${status}, stop_reason = ${reason}, ended_at = case when ${status} = 'paused' then null else now() end where id = ${run.id} and status in ('queued','running','paused')`;
  await sql`update projects set current_step = ${status === "paused" ? "Paused: " + reason : reason}, status = case when ${goalMet} then 'completed' when status = 'active' then 'paused' else status end, updated_at = now() where id = ${run.project_id}`;
  await emitEvent(sql, { workspaceId: run.workspace_id, projectId: run.project_id, runId: run.id, type: eventType, severity, message: reason });
  if (severity !== "info" || status === "completed") {
    await notify(sql, { workspaceId: run.workspace_id, kind: eventType, title: goalMet ? "Done" : status === "completed" ? "Stopped short of the goal" : "Paused", body: reason, link: `/projects/${run.project_id}` });
  }
}

/**
 * "Pause all" (F18). Durable: the flag lives in the database and is checked again right before every send, every
 * follow-up draft and every research step, so a job that was already queued or running can't slip through.
 */
export async function pauseAllOutreach(sql: Sql, workspaceId: string, userId?: string) {
  await sql`update workspaces set outreach_paused = true where id = ${workspaceId}`;
  const ps = await sql`select id from projects where workspace_id = ${workspaceId} and status = 'active'`;
  for (const p of ps) await pauseProject(sql, workspaceId, p.id, "Paused by “Pause all”");
  await sql.begin(async (tx) => {
    const cancelled = await tx`update outbox_jobs set status = 'cancelled', last_error = 'Cancelled by Pause all', updated_at = now()
      where workspace_id = ${workspaceId} and status = 'pending' and action = 'send' returning draft_id`;
    if (cancelled.length) {
      // Restore them to "approved" so nothing is lost: the user can send them again after resuming.
      await tx`update email_drafts set status = 'approved', updated_at = now() where id in ${tx(cancelled.map((c) => c.draft_id))} and status = 'queued'`;
    }
    await tx`update workflow_jobs set status = 'cancelled', updated_at = now()
      where workspace_id = ${workspaceId} and status = 'queued' and type in ('followups.scan','draft.regenerate','project.step')`;
    await emitEvent(tx, { workspaceId, type: "workspace.paused", severity: "warning", message: `Pause all: ${ps.length} project(s) paused, ${cancelled.length} queued send(s) returned to approved` });
    if (userId) await audit(tx, { workspaceId, userId, action: "workspace.paused", entity: "workspace", entityId: workspaceId });
  });
  return ps.length;
}

export async function resumeAllOutreach(sql: Sql, workspaceId: string) {
  await sql`update workspaces set outreach_paused = false where id = ${workspaceId}`;
  await emitEvent(sql, { workspaceId, type: "workspace.resumed", message: "Outreach resumed" });
}

/**
 * Research that ran blind (its AI had no web search: several turns, not one search, nothing found) is started again once,
 * on a worker whose code has the fix. Only research restarts: every email still waits for the owner's OK. Each blind run
 * is restarted at most once (marked on the run), and only within a day of it ending.
 */
export async function restartBlindRuns(sql: Sql) {
  const runs = await sql<{ id: string; workspace_id: string; project_id: string }[]>`
    select r.id, r.workspace_id, r.project_id from ai_runs r join projects p on p.id = r.project_id
    where r.status in ('completed', 'paused', 'failed') and coalesce(r.ended_at, r.created_at) > now() - interval '24 hours'
      and not (r.checkpoint ? 'restarted_after_blind') and p.status not in ('archived', 'draft')
      and r.id = (select r2.id from ai_runs r2 where r2.project_id = r.project_id order by r2.created_at desc limit 1)
      and (select count(*) from usage_records u where u.run_id = r.id) >= 3
      and not exists (select 1 from usage_records u where u.run_id = r.id and u.tool_calls > 0)
      and not exists (select 1 from research_items i where i.run_id = r.id)
      and not exists (select 1 from project_candidates c where c.project_id = r.project_id and c.created_at >= r.created_at)`;
  // Also a run that stopped because the plan refused the model Atlas asked for (gpt-5.5 on a ChatGPT account), once.
  const refused = await sql<{ id: string; workspace_id: string; project_id: string }[]>`
    select r.id, r.workspace_id, r.project_id from ai_runs r join projects p on p.id = r.project_id
    where r.status in ('paused', 'failed', 'running') and r.created_at > now() - interval '24 hours'
      and not (r.checkpoint ? 'restarted_after_blind') and p.status not in ('archived', 'draft')
      and r.id = (select r2.id from ai_runs r2 where r2.project_id = r.project_id order by r2.created_at desc limit 1)
      and not exists (select 1 from workflow_jobs j where j.project_id = r.project_id and j.status in ('queued', 'running'))
      and exists (select 1 from workflow_jobs j where j.project_id = r.project_id and j.updated_at >= r.created_at and j.last_error ilike '%model is not supported%')`;
  for (const r of refused) if (!runs.some((x) => x.id === r.id)) runs.push(r);
  for (const r of runs) {
    await sql`update ai_runs set checkpoint = checkpoint || '{"restarted_after_blind": true}'::jsonb where id = ${r.id}`;
    await startProject(sql, r.workspace_id, r.project_id);
    await emitEvent(sql, { workspaceId: r.workspace_id, projectId: r.project_id, type: "project.restarted", message: "Started again: the last run's AI couldn't search the web, and that is fixed." });
  }
  return runs.length;
}
