import type { Db, Sql } from "../db/client";
import { emitEvent, notify } from "../domain/events";
import { isWorkspacePaused } from "../domain/policy";
import { enqueue } from "./queue";

/**
 * Scheduled re-checks of research projects ("check weekly for new internships, tell me only when there's something new").
 * Each check is an ordinary run on the durable queue, marked in its checkpoint as a monitor run: it looks for up to
 * MONITOR_BATCH results Atlas doesn't hold yet and stops after the first step that finds nothing new. Nothing is said
 * when nothing is new; a notification only when something is. A paused or archived project, or "Pause all", is skipped.
 * Outreach projects are not re-checked this way: a weekly batch of emails to new people is not something to do unasked.
 */
export const MONITOR_BATCH = 10;
const STEP = { daily: "1 day", weekly: "7 days" } as const;

export async function setMonitor(sql: Db, workspaceId: string, projectId: string, every: "daily" | "weekly" | null) {
  const [p] = await sql`update projects set monitor_every = ${every},
      monitor_next_at = case when ${every}::text is null then null else coalesce(monitor_next_at, now() + ${every ? STEP[every] : "1 day"}::interval) end
    where id = ${projectId} and workspace_id = ${workspaceId} and workflow <> 'outreach' returning id`;
  if (!p && every) throw new Error("Only research projects can be re-checked on a schedule.");
}

/** Called by the worker's scheduler: starts every re-check that is due. Safe to call often (one per project per slot). */
export async function startDueMonitors(sql: Sql, now = new Date()) {
  // A scheduled check whose job gave up (no job left queued or running for it after 6 hours) is closed as failed, so it
  // doesn't block every later check of that project. The project goes back to how the check found it.
  const stale = await sql`update ai_runs r set status = 'failed', stop_reason = 'The scheduled check stopped before it finished. It runs again at the next check.', ended_at = now()
    where r.status in ('queued', 'running') and r.checkpoint ? 'monitor' and r.created_at < ${now}::timestamptz - interval '6 hours'
      and not exists (select 1 from workflow_jobs j where j.project_id = r.project_id and j.status in ('queued', 'running'))
    returning r.project_id, r.workspace_id, r.checkpoint`;
  for (const r of stale) {
    await sql`update projects set status = ${r.checkpoint?.monitor?.was === "paused" ? "paused" : "completed"}, current_step = 'The last scheduled check stopped early', updated_at = now()
      where id = ${r.project_id} and workspace_id = ${r.workspace_id} and status = 'active'`;
  }
  // A project the owner paused (Pause, or a budget stop) is skipped; one that stopped because there was nothing more
  // to find (project 'paused', last run 'completed') is exactly what a re-check is for.
  const due = await sql`select p.id, p.workspace_id, p.status, p.monitor_every, p.monitor_next_at from projects p
    where p.monitor_every is not null and p.monitor_next_at <= ${now} and p.workflow <> 'outreach' and p.status in ('active', 'completed', 'paused')
      and not exists (select 1 from ai_runs r where r.project_id = p.id and r.status in ('queued', 'running', 'paused'))
      and coalesce((select r.status from ai_runs r where r.project_id = p.id order by r.created_at desc limit 1), 'completed') in ('completed', 'failed', 'cancelled')
      and not (p.status = 'paused' and exists (select 1 from agent_events e where e.project_id = p.id and e.type = 'project.paused'
        and e.created_at >= coalesce((select max(coalesce(r.ended_at, r.created_at)) from ai_runs r where r.project_id = p.id), '-infinity')))
    limit 50`;
  let started = 0;
  for (const p of due) {
    if (await isWorkspacePaused(sql, p.workspace_id)) continue;
    // One project's trouble (e.g. the owner pressed Start a moment ago) must not stop the checks of the others.
    const ok = await sql.begin(async (tx) => {
      if ((await tx`select 1 from ai_runs where project_id = ${p.id} and status in ('queued', 'running', 'paused') limit 1`).length) return false;
      // Move the next check first, under the row lock: two schedulers can't start the same check.
      const [moved] = await tx`update projects set monitor_next_at = greatest(monitor_next_at + ${STEP[p.monitor_every as "daily" | "weekly"]}::interval, now() + interval '1 hour')
        where id = ${p.id} and monitor_next_at <= ${now} returning id`;
      if (!moved) return false;
      const [{ n }] = await tx`select count(*)::int as n from research_items where project_id = ${p.id} and kind in ('finding', 'opportunity') and verification_status = 'verified'`; // the same count the run's stop checks use
      const [proj] = await tx`select execution_config from projects where id = ${p.id}`;
      const [run] = await tx`insert into ai_runs (workspace_id, project_id, provider, model, status, checkpoint, generation)
        values (${p.workspace_id}, ${p.id}, ${proj.execution_config.provider}, ${proj.execution_config.model || null}, 'queued',
          ${tx.json({ step: 0, qualified: n, exhausted: false, monitor: { base: n, want: MONITOR_BATCH, was: p.status } })}, 1) returning id, generation`;
      await tx`update projects set status = 'active', current_step = 'Checking for anything new', updated_at = now() where id = ${p.id}`;
      await enqueue(tx, { workspaceId: p.workspace_id, projectId: p.id, type: "project.step", payload: { runId: run.id, generation: run.generation }, idempotencyKey: `monitor:${p.id}:${new Date(p.monitor_next_at).toISOString()}` });
      return true;
    }).catch((e) => { console.error(`monitor ${p.id}: ${(e as Error).message}`); return false; });
    if (ok) started++;
  }
  return started;
}

/** Ends a re-check. Quiet when nothing is new; one notification when something is. The project is left as it was found. */
export async function finishMonitor(sql: Db, run: Record<string, any>, found: number) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const [p] = await sql`select title, monitor_every, monitor_next_at from projects where id = ${run.project_id} and workspace_id = ${run.workspace_id}`;
  const when = p?.monitor_next_at ? new Date(p.monitor_next_at).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : null;
  const msg = found > 0 ? `Checked again: ${found} new.` : "Checked again: nothing new.";
  await sql`update ai_runs set status = 'completed', stop_reason = ${msg}, ended_at = now() where id = ${run.id} and status in ('queued', 'running')`;
  const was = run.checkpoint?.monitor?.was === "paused" ? "paused" : "completed";
  await sql`update projects set status = ${was}, monitor_last_at = now(), current_step = ${`${msg}${when ? ` Next check ${when}.` : ""}`}, updated_at = now() where id = ${run.project_id} and workspace_id = ${run.workspace_id}`;
  await emitEvent(sql, { workspaceId: run.workspace_id, projectId: run.project_id, runId: run.id, type: "monitor.checked", message: msg, metadata: { found } });
  if (found > 0) await notify(sql, { workspaceId: run.workspace_id, kind: "monitor", title: `${found} new in “${p?.title ?? "your project"}”`, body: "Found on the scheduled check", link: `/projects/${run.project_id}?tab=results` });
}
