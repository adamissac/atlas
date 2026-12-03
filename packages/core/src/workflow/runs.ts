import type { Db, Sql } from "../db/client";
import { emitEvent, notify } from "../domain/events";
import { getProject, setProjectStatus } from "../domain/projects";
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
    if (run && run.status === "paused") {
      assertTransition("run", RunTransitions, run.status, "queued");
      await tx`update ai_runs set status = 'queued', stop_reason = null, checkpoint = checkpoint - 'started_at' where id = ${run.id}`;
      await emitEvent(tx, { workspaceId, projectId, runId: run.id, type: "project.resumed", message: `Resumed from checkpoint (step ${run.step_count})` });
    } else if (!run) {
      [run] = await tx`insert into ai_runs (workspace_id, project_id, provider, model, status, checkpoint)
        values (${workspaceId}, ${projectId}, ${p.execution_config.provider}, ${p.execution_config.model || null}, 'queued',
          ${tx.json(await carryOverCheckpoint(tx, projectId))}) returning *`;
      await emitEvent(tx, { workspaceId, projectId, runId: run.id, type: "project.started", message: `Agent run started with ${p.execution_config.provider.replace("_", " ")}` });
    }
    if (p.status !== "active") {
      await tx`update projects set status = 'active', updated_at = now() where id = ${projectId}`;
    }
    await enqueue(tx, { workspaceId, projectId, type: "project.step", payload: { runId: run.id }, idempotencyKey: `step:${run.id}:${run.step_count + 1}:${Date.now()}` });
    return run.id as string;
  });
}

/** A new run continues from what previous runs learned (seen candidates), so nothing is re-researched. */
async function carryOverCheckpoint(sql: Db, projectId: string) {
  const seen = await sql`select c.full_name from project_contacts pc join contacts c on c.id = pc.contact_id where pc.project_id = ${projectId}`;
  return { step: 0, seen: seen.map((s) => s.full_name), qualified: 0, exhausted: false };
}

export async function pauseProject(sql: Sql, workspaceId: string, projectId: string, reason = "Paused by user") {
  await sql.begin(async (tx) => {
    await getProject(tx, workspaceId, projectId);
    const run = await getLiveRun(tx, projectId);
    if (run && run.status !== "paused") {
      await tx`update ai_runs set status = 'paused', stop_reason = ${reason} where id = ${run.id}`;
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
    await tx`update ai_runs set status = 'cancelled', stop_reason = 'Cancelled by user', ended_at = now() where id = ${run.id}`;
    await cancelProjectJobs(tx, projectId);
    await tx`update projects set status = 'paused', updated_at = now() where id = ${projectId} and status = 'active'`;
    await emitEvent(tx, { workspaceId, projectId, runId: run.id, type: "run.cancelled", message: "Execution cancelled" });
  });
}

/** Used by the worker when a stop condition is hit. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function stopRun(sql: Db, run: Record<string, any>, status: "paused" | "completed" | "failed", reason: string, eventType: string, severity: "info" | "warning" | "error" = "info") {
  await sql`update ai_runs set status = ${status}, stop_reason = ${reason}, ended_at = case when ${status} = 'paused' then null else now() end where id = ${run.id} and status in ('queued','running','paused')`;
  await sql`update projects set current_step = ${status === "paused" ? "Paused: " + reason : reason}, status = case when ${status} = 'completed' then 'completed' when status = 'active' then 'paused' else status end, updated_at = now() where id = ${run.project_id}`;
  await emitEvent(sql, { workspaceId: run.workspace_id, projectId: run.project_id, runId: run.id, type: eventType, severity, message: reason });
  if (severity !== "info" || status === "completed") {
    await notify(sql, { workspaceId: run.workspace_id, kind: eventType, title: status === "completed" ? "Agent run finished" : "Agent paused", body: reason, link: `/projects/${run.project_id}?tab=agent` });
  }
}
