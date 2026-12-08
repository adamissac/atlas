import type { Db } from "../db/client";
import { redact } from "../security/crypto";

/** Throw from a handler to put the job back without consuming an attempt. */
export class RetryLater extends Error {
  constructor(message: string, public delaySeconds: number) { super(message); }
}

/** Durable PostgreSQL job queue with leases (FOR UPDATE SKIP LOCKED) and retry backoff. */

export type JobType = "intro.draft" | "brief.prepare" | "bounce.rescue" | "memory.extract" | "project.interpret" | "project.step" | "outbox.process" | "mail.sync" | "mail.backfill" | "draft.regenerate" | "draft.learn" | "draft.retire" | "followups.scan" | "agent.chat" | "provider.check";

/** Jobs that call an AI provider. A worker without a usable AI provider does not claim them. */
export const AI_JOB_TYPES: JobType[] = ["intro.draft", "brief.prepare", "bounce.rescue", "memory.extract", "project.interpret", "project.step", "draft.regenerate", "draft.learn", "agent.chat", "followups.scan"];
export const ALL_JOB_TYPES: JobType[] = ["intro.draft", "brief.prepare", "bounce.rescue", "memory.extract", "project.interpret", "project.step", "outbox.process", "mail.sync", "mail.backfill", "draft.regenerate", "draft.learn", "draft.retire", "followups.scan", "agent.chat", "provider.check"];

export interface Job {
  id: string; workspace_id: string; project_id: string | null; type: JobType; payload: Record<string, unknown>;
  status: string; attempts: number; max_attempts: number; locked_by: string | null; lease_expires_at: Date | null; run_at: Date;
}

export async function enqueue(
  sql: Db,
  j: { workspaceId: string; projectId?: string | null; type: JobType; payload?: Record<string, unknown>; runAt?: Date; priority?: number; idempotencyKey?: string; maxAttempts?: number },
) {
  const [r] = await sql`insert into workflow_jobs (workspace_id, project_id, type, payload, run_at, priority, idempotency_key, max_attempts)
    values (${j.workspaceId}, ${j.projectId ?? null}, ${j.type}, ${sql.json((j.payload ?? {}) as never)}, ${j.runAt ?? new Date()},
      ${j.priority ?? 100}, ${j.idempotencyKey ?? null}, ${j.maxAttempts ?? 5})
    on conflict (idempotency_key) do nothing returning id`;
  return (r?.id as string | undefined) ?? null;
}

/**
 * Claim one runnable job. Jobs whose lease expired (worker crashed / laptop slept) are reclaimed.
 * `types` lets a worker only take work it can execute (e.g. a cloud worker without Codex).
 */
export async function claimJob(sql: Db, workerId: string, leaseSeconds: number, types?: JobType[], o: { cloud?: boolean } = {}): Promise<Job | null> {
  // The cloud has no ChatGPT plan: it takes AI jobs only for projects set to the OpenAI API key.
  const cloud = o.cloud
    ? sql`and (type not in ${sql(AI_JOB_TYPES)} or exists (select 1 from projects p where p.id = workflow_jobs.project_id and p.execution_config->>'provider' = 'openai_api'))`
    : sql``;
  const [j] = await sql<Job[]>`
    update workflow_jobs set status = 'running', locked_by = ${workerId}, attempts = attempts + 1,
      lease_expires_at = now() + ${leaseSeconds + " seconds"}::interval, updated_at = now()
    where id = (
      select id from workflow_jobs
      where ((status = 'queued' and run_at <= now()) or (status = 'running' and lease_expires_at < now()))
        ${types?.length ? sql`and type in ${sql(types)}` : sql``}
        ${cloud}
      order by priority, run_at
      for update skip locked limit 1)
    returning *`;
  return j ?? null;
}

export async function extendLease(sql: Db, jobId: string, workerId: string, leaseSeconds: number) {
  const r = await sql`update workflow_jobs set lease_expires_at = now() + ${leaseSeconds + " seconds"}::interval
    where id = ${jobId} and locked_by = ${workerId} and status = 'running' returning id`;
  return r.length > 0;
}

export async function completeJob(sql: Db, jobId: string, workerId: string) {
  await sql`update workflow_jobs set status = 'succeeded', lease_expires_at = null, updated_at = now() where id = ${jobId} and locked_by = ${workerId}`;
}

export async function failJob(sql: Db, job: Job, workerId: string, err: unknown, opts: { retryable?: boolean; delaySeconds?: number } = {}) {
  const msg = redact(String((err as Error)?.message ?? err));
  const retry = (opts.retryable ?? true) && job.attempts < job.max_attempts;
  const delay = opts.delaySeconds ?? Math.min(15 * 2 ** (job.attempts - 1), 1800);
  await sql`update workflow_jobs set status = ${retry ? "queued" : "failed"}, last_error = ${msg}, lease_expires_at = null,
    run_at = now() + ${delay + " seconds"}::interval, updated_at = now()
    where id = ${job.id} and locked_by = ${workerId}`;
  return retry;
}

/** Put a job back without consuming an attempt (e.g. project paused / provider rate-limited). */
export async function deferJob(sql: Db, job: Job, workerId: string, delaySeconds: number, reason: string) {
  await sql`update workflow_jobs set status = 'queued', attempts = greatest(attempts - 1, 0), last_error = ${reason},
    run_at = now() + ${delaySeconds + " seconds"}::interval, lease_expires_at = null, updated_at = now()
    where id = ${job.id} and locked_by = ${workerId}`;
}

export async function cancelProjectJobs(sql: Db, projectId: string, types: JobType[] = ["project.step", "draft.regenerate"]) {
  await sql`update workflow_jobs set status = 'cancelled', updated_at = now() where project_id = ${projectId} and status = 'queued' and type in ${sql(types)}`;
}

export async function heartbeat(sql: Db, w: { workerId: string; hostname: string; mode: string; version: string; capabilities: Record<string, unknown>; activeJobs: number }) {
  await sql`insert into worker_heartbeats (worker_id, hostname, mode, version, capabilities, active_jobs, last_seen_at)
    values (${w.workerId}, ${w.hostname}, ${w.mode}, ${w.version}, ${sql.json(w.capabilities as never)}, ${w.activeJobs}, now())
    on conflict (worker_id) do update set hostname = excluded.hostname, mode = excluded.mode, version = excluded.version,
      capabilities = excluded.capabilities, active_jobs = excluded.active_jobs, last_seen_at = now()`;
}

export const WORKER_OFFLINE_AFTER_SECONDS = 45; // the cloud worker reports once a minute, so it gets 150

export async function workerStatus(sql: Db) {
  const rows = await sql<{ worker_id: string; hostname: string; mode: string; version: string; capabilities: Record<string, unknown>; active_jobs: number; started_at: Date; last_seen_at: Date; online: boolean }[]>`
    select *, last_seen_at > now() - (case when mode = 'cloud' then 150 else ${WORKER_OFFLINE_AFTER_SECONDS} end * interval '1 second') as online
    from worker_heartbeats where mode <> 'tasks' order by last_seen_at desc limit 10`; // the tasks runner is not an outreach worker
  const [q] = await sql`select count(*) filter (where status = 'queued')::int as queued, count(*) filter (where status = 'running')::int as running,
    count(*) filter (where status = 'failed' and updated_at > now() - interval '24 hours')::int as failed_24h from workflow_jobs`;
  const macOnline = rows.some((r) => r.online && r.mode !== "cloud");
  const cloudOnline = rows.some((r) => r.online && r.mode === "cloud");
  return { workers: rows, online: macOnline || cloudOnline, macOnline, cloudOnline, queue: q as { queued: number; running: number; failed_24h: number } };
}
