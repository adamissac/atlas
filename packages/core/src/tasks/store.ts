import { config } from "../config";
import type { Sql } from "../db/client";
import { audit } from "../domain/events";
import { checkUrl } from "./policy";
import { storage } from "../storage";
import { TASK_FINAL, TaskSpecZ, type TaskSpec, type TaskStatus, type TaskVerification } from "./schemas";

/** Everything about tasks that only touches the database. Safe to import from the web app: no browser in here. */
export interface TaskRow {
  id: string; workspace_id: string; user_id: string | null; parent_id: string | null; goal: string; spec: TaskSpec; status: TaskStatus; status_reason: string | null;
  control: "run" | "pause" | "cancel" | "takeover"; owner_input: { answer?: string } | null; provider: string | null; model: string | null;
  result: TaskResult | null; steps_used: number; lease_token: string; created_at: Date; updated_at: Date; finished_at: Date | null;
}
export interface TaskResult { summary?: string; verification?: TaskVerification; question?: string; receipt?: string; blocked?: string[]; submitted?: boolean; siteSaved?: string[]; downloads?: { name: string; size: number; sha256: string }[] }

export async function createTask(sql: Sql, t: { workspaceId: string; userId?: string | null; parentId?: string | null; spec: unknown }) {
  const spec = TaskSpecZ.parse(t.spec);
  const start = checkUrl(spec.startUrl, spec, { hosted: config.isHosted });
  if (!start.ok) throw new Error(start.reason);
  const [row] = await sql<{ id: string }[]>`insert into tasks (workspace_id, user_id, parent_id, goal, spec)
    values (${t.workspaceId}, ${t.userId ?? null}, ${t.parentId ?? null}, ${spec.goal}, ${sql.json(spec as never)}) returning id`;
  await audit(sql, { workspaceId: t.workspaceId, userId: t.userId, action: "task.created", entity: "task", entityId: row.id, metadata: { host: start.url.host, allow: spec.allow } });
  return row.id;
}

/**
 * Several tasks from one request (the same goal on several links). The parent row only groups them: it is never run
 * (control stays "pause"), and what it shows is worked out from its children. Each child runs, asks and waits for its own OK.
 */
export async function createTaskBatch(sql: Sql, t: { workspaceId: string; userId?: string | null; specs: unknown[] }) {
  if (t.specs.length < 2 || t.specs.length > 20) throw new Error("A batch is 2 to 20 links.");
  return sql.begin(async (tx) => {
    const first = TaskSpecZ.parse(t.specs[0]);
    const [parent] = await tx<{ id: string }[]>`insert into tasks (workspace_id, user_id, goal, spec, control)
      values (${t.workspaceId}, ${t.userId ?? null}, ${first.goal}, ${tx.json(first as never)}, 'pause') returning id`;
    for (const spec of t.specs) await createTask(tx as unknown as Sql, { workspaceId: t.workspaceId, userId: t.userId, parentId: parent.id, spec });
    return parent.id;
  });
}

/** Take the oldest waiting task. The lease token only grows, so an older runner can be told apart from the current one. */
export async function claimTask(sql: Sql, owner: string, leaseSeconds = 120): Promise<TaskRow | null> {
  const [row] = await sql<TaskRow[]>`update tasks set status = 'planning', lease_owner = ${owner}, lease_token = lease_token + 1,
      lease_until = now() + make_interval(secs => ${leaseSeconds}), updated_at = now()
    where id = (select id from tasks where status = 'queued' and control = 'run' order by created_at for update skip locked limit 1) returning *`;
  return row ?? null;
}

/** The owner's controls. Cancel is final; a cancelled task is never picked up again. */
export async function controlTask(sql: Sql, workspaceId: string, taskId: string, control: "run" | "pause" | "cancel" | "takeover", userId?: string | null) {
  const [row] = await sql<{ status: TaskStatus }[]>`update tasks set control = ${control}, updated_at = now(),
      status = case when ${control} = 'cancel' and status = 'queued' then 'cancelled' else status end,
      finished_at = case when ${control} = 'cancel' and status = 'queued' then now() else finished_at end
    where id = ${taskId} and workspace_id = ${workspaceId} and status not in ('cancelled','completed','failed') returning status`;
  if (row) await audit(sql, { workspaceId, userId, action: `task.${control}`, entity: "task", entityId: taskId });
  // Cancelling a batch cancels every task in it that is not over.
  if (row && control === "cancel") for (const c of await sql<{ id: string }[]>`select id from tasks where parent_id = ${taskId} and workspace_id = ${workspaceId}`) await controlTask(sql, workspaceId, c.id, "cancel", userId);
  return !!row;
}

/** Deletes a finished task (and a batch with all its tasks), its steps and the screenshots and files it kept. */
export async function deleteTask(sql: Sql, workspaceId: string, taskId: string, userId?: string | null) {
  const ids = (await sql<{ id: string; status: TaskStatus }[]>`select id, status from tasks where workspace_id = ${workspaceId} and (id = ${taskId} or parent_id = ${taskId})`);
  if (!ids.length) throw new Error("That task is already gone.");
  if (ids.some((t) => !TASK_FINAL.includes(t.status))) throw new Error("Stop the task before deleting it.");
  const keys = await sql<{ k: string }[]>`select storage_key as k from task_artifacts where task_id in ${sql(ids.map((t) => t.id))}
    union select screenshot_key from task_steps where task_id in ${sql(ids.map((t) => t.id))} and screenshot_key is not null`;
  await sql`delete from tasks where workspace_id = ${workspaceId} and id = ${taskId}`;
  for (const { k } of keys) await storage().remove(k).catch(() => {});
  await audit(sql, { workspaceId, userId, action: "task.delete", entity: "task", entityId: taskId });
}

export async function answerTask(sql: Sql, workspaceId: string, taskId: string, answer: string, userId?: string | null) {
  const [row] = await sql`update tasks set owner_input = ${sql.json({ answer: answer.slice(0, 2000) })}, control = 'run', updated_at = now()
    where id = ${taskId} and workspace_id = ${workspaceId} and status = 'waiting_for_input' returning id`;
  if (row) await audit(sql, { workspaceId, userId, action: "task.answered", entity: "task", entityId: taskId });
  return !!row;
}

/** The owner's yes or no to one exact action. Only a pending, unexpired request of this workspace can be decided, once. */
export async function decideApproval(sql: Sql, workspaceId: string, approvalId: string, approve: boolean, userId?: string | null) {
  const [row] = await sql<{ task_id: string }[]>`update task_approvals set status = ${approve ? "approved" : "rejected"}, decided_by = ${userId ?? null}, decided_at = now()
    where id = ${approvalId} and workspace_id = ${workspaceId} and status = 'pending' and expires_at > now() returning task_id`;
  if (row) await audit(sql, { workspaceId, userId, action: approve ? "task.approval.approved" : "task.approval.rejected", entity: "task", entityId: row.task_id, metadata: { approvalId } });
  return !!row;
}

/**
 * The owner changes one answer instead of giving the OK. The pending request is refused (so the old values can never be
 * sent on that OK), and the runner enters the new value and asks again with the new values listed.
 */
export async function correctApproval(sql: Sql, workspaceId: string, approvalId: string, field: string, value: string, userId?: string | null) {
  const ok = await sql.begin(async (tx) => {
    const [row] = await tx<{ task_id: string }[]>`update task_approvals set status = 'rejected', decided_by = ${userId ?? null}, decided_at = now()
      where id = ${approvalId} and workspace_id = ${workspaceId} and status = 'pending' and expires_at > now() returning task_id`;
    if (!row) return null;
    await tx`update tasks set owner_input = ${tx.json({ correct: { field: field.slice(0, 300), value: value.slice(0, 2000) } })}, updated_at = now() where id = ${row.task_id} and workspace_id = ${workspaceId}`;
    return row.task_id;
  });
  if (ok) await audit(sql, { workspaceId, userId, action: "task.approval.corrected", entity: "task", entityId: ok, metadata: { approvalId, field: field.slice(0, 300) } });
  return !!ok;
}

/** Is a tasks runner alive? (It reports like the other workers, with mode "tasks".) */
export async function tasksRunnerOnline(sql: Sql): Promise<boolean> {
  return (await sql`select 1 from worker_heartbeats where mode = 'tasks' and last_seen_at > now() - interval '45 seconds' limit 1`).length > 0;
}
