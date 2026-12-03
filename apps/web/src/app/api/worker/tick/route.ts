import { randomUUID, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { ALL_JOB_TYPES, claimJob, db, heartbeat, redact, runClaimedJob, scheduleRecurring } from "@atlas/core";

/**
 * Cloud worker: a scheduler (Supabase pg_cron) calls this every minute, so mail sync and approved sends run while the Mac is off.
 * It takes jobs that need no AI, plus AI jobs of projects set to the OpenAI API key. ChatGPT-plan work stays on the Mac.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const LEASE_SECONDS = 120;
const CLAIM_FOR_MS = 45_000; // stop taking new jobs after this; the next tick continues
const STOP_AT_MS = 270_000; // ask a long job to stop before the platform kills the function
const TYPES = ALL_JOB_TYPES.filter((t) => t !== "provider.check"); // provider.check looks for the Codex CLI on a Mac

function allowed(req: Request) {
  const want = Buffer.from(`Bearer ${process.env.ATLAS_CRON_SECRET ?? ""}`);
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  return !!process.env.ATLAS_CRON_SECRET && got.length === want.length && timingSafeEqual(got, want);
}

async function tick() {
  const sql = db();
  const started = Date.now();
  const workerId = `cloud-${randomUUID().slice(0, 8)}`; // own lease owner per call: overlapping ticks can't finish each other's jobs
  const beat = (activeJobs: number) => heartbeat(sql, { workerId: "cloud", hostname: "vercel", mode: "cloud", version: "0.1.0", capabilities: { jobTypes: TYPES }, activeJobs });
  await beat(0);
  await scheduleRecurring(sql);
  while (Date.now() - started < CLAIM_FOR_MS) {
    const job = await claimJob(sql, workerId, LEASE_SECONDS, TYPES, { cloud: true });
    if (!job) break;
    await beat(1);
    await runClaimedJob(sql, job, { workerId, leaseSeconds: LEASE_SECONDS, shouldStop: () => Date.now() - started > STOP_AT_MS, log: (m) => console.log(m) });
  }
  await beat(0);
}

export async function GET(req: Request) {
  if (!allowed(req)) return new Response("Not found", { status: 404 });
  // Answer at once and keep working: the scheduler only waits a few seconds.
  after(() => tick().catch((e) => console.error("tick failed:", redact((e as Error).message))));
  return Response.json({ ok: true }, { status: 202 });
}
