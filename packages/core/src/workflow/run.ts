import type { Sql } from "../db/client";
import { redact } from "../security/crypto";
import { handleJob } from "./handlers";
import { completeJob, deferJob, extendLease, failJob, RetryLater, type Job } from "./queue";
import { stopRun } from "./runs";

/** Runs one claimed job to its end: keeps the lease alive, then completes, defers or fails it. Shared by the Mac worker and the cloud tick. */
export async function runClaimedJob(
  sql: Sql,
  job: Job,
  o: { workerId: string; leaseSeconds: number; signal?: AbortSignal; shouldStop?: () => boolean; log?: (m: string) => void },
) {
  const log = o.log ?? (() => {});
  let lostLease = false;
  const leaseTimer = setInterval(() => {
    extendLease(sql, job.id, o.workerId, o.leaseSeconds).then((ok) => { if (!ok) lostLease = true; }).catch(() => {});
  }, (o.leaseSeconds / 3) * 1000);
  const started = Date.now();
  try {
    await handleJob(sql, job, {
      shouldAbort: async () => {
        if (lostLease || o.signal?.aborted || o.shouldStop?.()) return true;
        if (job.type !== "project.step") return false;
        const [r] = await sql`select status, generation from ai_runs where id = ${job.payload.runId as string}`;
        const gen = job.payload.generation as number | undefined;
        return !r || !["queued", "running"].includes(r.status) || (gen !== undefined && r.generation !== gen);
      },
    });
    await completeJob(sql, job.id, o.workerId);
    log(`✓ ${job.type} ${job.id.slice(0, 8)} (${Date.now() - started} ms)`);
  } catch (e) {
    if (e instanceof RetryLater) {
      await deferJob(sql, job, o.workerId, e.delaySeconds, e.message);
      log(`↻ ${job.type} ${job.id.slice(0, 8)} deferred: ${e.message}`);
      return;
    }
    const retried = await failJob(sql, job, o.workerId, e);
    log(`✗ ${job.type} ${job.id.slice(0, 8)}: ${redact((e as Error).message)}${retried ? " (will retry)" : " (giving up)"}`);
    if (!retried && job.type === "project.step") {
      const [run] = await sql`select * from ai_runs where id = ${job.payload.runId as string}`;
      if (run) await stopRun(sql, run as never, "paused", `Paused after repeated errors: ${redact((e as Error).message).slice(0, 200)}`, "run.error", "error");
    }
  } finally {
    clearInterval(leaseTimer);
  }
}
