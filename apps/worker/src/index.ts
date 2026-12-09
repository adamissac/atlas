import { randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { resolve } from "node:path";
import {
  atlasModelsOnline,
  claimJob, CodexLocalProvider, config, createSql, emitEvent, heartbeat,
  AI_JOB_TYPES, ALL_JOB_TYPES, restartBlindRuns, schemaStatus, workerVersion, repoRoot, applyRetention, bindInstallation, loadEnv, migrate, recordCodexStatus, runClaimedJob, scheduleRecurring, setDb, type Job, type JobType,
} from "@atlas/core";

/**
 * Atlas persistent worker. Runs on your Mac (local Codex) or on Railway (OpenAI API only).
 * All state lives in Postgres: if this process dies, leases expire and another start resumes the work.
 */
loadEnv();
const VERSION = workerVersion();
const LEASE_SECONDS = 120;
const CONCURRENCY = Math.max(1, Number(process.env.ATLAS_WORKER_CONCURRENCY || 2));
const MODE = process.env.ATLAS_WORKER_MODE || "local";
// Unique per process: two workers on one machine never share a lease owner, so one can't complete the other's job.
const WORKER_ID = `${process.env.ATLAS_WORKER_ID || `${MODE}-${hostname()}`}-${process.pid}-${randomUUID().slice(0, 6)}`;
/** Optional explicit allowlist, e.g. ATLAS_WORKER_TYPES=mail.sync,outbox.process for a mail-only worker. */
const ONLY = (process.env.ATLAS_WORKER_TYPES || "").split(",").map((t) => t.trim()).filter(Boolean) as JobType[];
let claimable: JobType[] = ALL_JOB_TYPES;

const sql = createSql(config.databaseUrl, CONCURRENCY + 3);
setDb(sql);
let stopping = false;
const active = new Map<string, AbortController>();
let capabilities: Record<string, unknown> = {};

function log(...a: unknown[]) {
  console.log(new Date().toISOString(), ...a);
}

let codex: Awaited<ReturnType<CodexLocalProvider["detect"]>> = { installed: false, loggedIn: false, detail: "not checked" };
/** Codex CLI detection spawns processes, so it runs every 10 minutes; the cheap database part runs every minute (e.g. right after Continue with ChatGPT). */
async function detectCapabilities(checkCli = true) {
  if (checkCli) codex = await new CodexLocalProvider().detect();
  const [openai] = await sql`select 1 from ai_connections where provider = 'openai_api' and status = 'connected' limit 1`;
  const [chatgpt] = await sql`select 1 from ai_connections where provider = 'chatgpt' and encrypted_secret is not null limit 1`;
  const models = await atlasModelsOnline();
  const canRunAI = (codex.installed && (codex.loggedIn || !!chatgpt)) || !!openai || models || config.simulatedProviders;
  // A worker without any usable AI provider leaves AI jobs for a worker that has one (capability routing).
  claimable = (ONLY.length ? ONLY : ALL_JOB_TYPES).filter((t) => canRunAI || !AI_JOB_TYPES.includes(t));
  capabilities = { codex: { installed: codex.installed, version: codex.version, loggedIn: codex.loggedIn, authMode: codex.authMode }, chatgptSignIn: !!chatgpt, openai: !!openai, models, simulated: config.simulatedProviders, jobTypes: claimable };
  if (!checkCli) return;
  const workspaces = await sql`select id from workspaces`;
  for (const w of workspaces) {
    await recordCodexStatus(sql, w.id, codex.installed && codex.loggedIn, codex.loggedIn ? `${codex.version} — ${codex.detail}` : codex.detail, { version: codex.version, authMode: codex.authMode, checkedBy: WORKER_ID });
  }
  log(`Codex: ${codex.installed ? codex.version : "not installed"}; ${codex.loggedIn ? `authenticated (${codex.authMode})` : "not authenticated — run `codex login`"}`);
}

/**
 * While Atlas has work in hand, keep this Mac from idle-sleeping (macOS `caffeinate -i`, which ends on its own after 3 minutes
 * unless renewed). Research runs in steps a few seconds apart; without this the Mac dozed off mid-project. A closed lid still
 * sleeps. Off with ATLAS_KEEP_AWAKE=0.
 */
let awakeUntil = 0;
function stayAwake() {
  if (process.platform !== "darwin" || MODE === "cloud" || process.env.ATLAS_KEEP_AWAKE === "0" || Date.now() < awakeUntil - 60_000) return;
  awakeUntil = Date.now() + 180_000;
  try { spawn("caffeinate", ["-i", "-t", "180"], { stdio: "ignore", detached: true }).on("error", () => {}).unref(); } catch { /* not available */ }
}
let lastWork = 0;

async function beat() {
  if (active.size || Date.now() - lastWork < 120_000) stayAwake(); // also across the short gap between two research steps
  await heartbeat(sql, { workerId: WORKER_ID, hostname: hostname(), mode: MODE, version: VERSION, capabilities, activeJobs: active.size }).catch((e) => log("heartbeat failed", e.message));
}

async function runJob(job: Job) {
  const ac = new AbortController();
  active.set(job.id, ac);
  lastWork = Date.now();
  stayAwake();
  try {
    await runClaimedJob(sql, job, { workerId: WORKER_ID, leaseSeconds: LEASE_SECONDS, signal: ac.signal, shouldStop: () => stopping, log });
  } finally {
    active.delete(job.id);
    lastWork = Date.now();
  }
}

async function loop(slot: number) {
  while (!stopping) {
    let job: Job | null = null;
    if (draining) { await new Promise((r) => setTimeout(r, 2000)); continue; }
    try {
      job = await claimJob(sql, WORKER_ID, LEASE_SECONDS, claimable);
    } catch (e) {
      log(`claim failed (database unreachable?): ${(e as Error).message}`);
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    if (!job) {
      await new Promise((r) => setTimeout(r, 1500 + slot * 250));
      continue;
    }
    await runJob(job);
  }
}

/**
 * The website deploys first and updates the database; this Mac's copy then lags behind. When the database has
 * migrations this code doesn't know, run `./atlas update` (backup, pull, install, restart) once, detached, so the
 * Mac catches up by itself. Off with ATLAS_AUTO_UPDATE=0, and only when started by the ./atlas launcher.
 */
let updateStarted = false;
let draining = false; // an update is waiting for the job in hand to finish: take no new ones
/** Commits on this checkout's branch on GitHub that this Mac doesn't have yet (0 when it can't tell: no upstream, offline). */
function commitsBehind(root: string) {
  try {
    execFileSync("git", ["fetch", "-q"], { cwd: root, timeout: 60_000, stdio: "ignore" });
    return Number(execFileSync("git", ["rev-list", "--count", "HEAD..@{u}"], { cwd: root, encoding: "utf8", timeout: 10_000 }).trim()) || 0;
  } catch {
    return 0;
  }
}

async function updateIfBehind() {
  if (updateStarted || process.env.ATLAS_AUTO_UPDATE === "0" || process.env.ATLAS_LAUNCHER !== "1") return;
  const root = repoRoot();
  if (!existsSync(resolve(root, "atlas"))) return;
  const s = await schemaStatus(sql);
  // Newer code on GitHub counts as well as a newer database: the Mac then runs the same version as the website without anyone
  // typing ./atlas update. A job in hand is never cut off: new jobs stop being taken, and the update runs once it finishes
  // (research runs step after step, so waiting for an idle moment alone could wait for hours).
  const behind = s.newer.length ? 0 : commitsBehind(root);
  if (!s.newer.length && !behind) return;
  updateStarted = true; // one update at a time, even while waiting below
  if (active.size) {
    draining = true;
    while (active.size && !stopping) await new Promise((r) => setTimeout(r, 1000));
    if (stopping) return;
  }
  if (!s.newer.length) s.newer.push(`${behind} new commit(s)`);
  // Try once per code version: if an update already ran from this commit for these migrations and the pull brought
  // nothing new (the migration comes from another branch), don't restart again and again. Just say so.
  const mark = resolve(config.dataDir, "update-attempt.json");
  const attempt = `${process.env.ATLAS_GIT_SHA ?? ""}|${s.newer.join(",")}`;
  if (existsSync(mark) && readFileSync(mark, "utf8") === attempt) {
    draining = false; // nothing to update to: carry on working
    log(`⚠ The database has migrations this code doesn't know (${s.newer.join(", ")}), and ./atlas update found no newer code. Check which branch this Mac runs.`);
    return;
  }
  writeFileSync(mark, attempt);
  log(`The database is newer than this code (${s.newer.join(", ")}): running ./atlas update (log: .atlas/logs/update.log).`);
  const out = openSync(resolve(config.dataDir, "logs/update.log"), "a");
  // Said where the website can show it: if this Mac is still on old code a while later, the update didn't finish.
  for (const w of await sql`select id from workspaces`) await emitEvent(sql, { workspaceId: w.id, type: "worker.update_started", message: `Updating this Mac's Atlas (${s.newer.join(", ")})` }).catch(() => {});
  try { execFileSync("git", ["checkout", "--", "apps/web/next-env.d.ts"], { cwd: root, stdio: "ignore" }); } catch { /* not tracked here */ } // rewritten by every build; never blocks an update
  spawn("bash", ["./atlas", "update"], { cwd: root, detached: true, stdio: ["ignore", out, out], env: { ...process.env, ATLAS_NO_OPEN: "1" } }).unref();
  // A good update restarts this worker within minutes. If it is still here, the update failed: go back to work.
  setTimeout(() => { draining = false; }, 15 * 60_000).unref();
}

async function main() {
  const applied = await migrate(sql);
  if (applied.length) log(`Applied migrations: ${applied.join(", ")}`);
  const schema = await schemaStatus(sql);
  if (schema.newer.length) log(`⚠ The database is newer than this worker's code (it has ${schema.newer.join(", ")}). Run ./atlas update.`);
  try {
    await bindInstallation(sql);
  } catch (e) {
    log(`✗ ${(e as Error).message}`);
    process.exit(2);
  }
  log(`Atlas worker ${WORKER_ID} starting (mode=${MODE}, concurrency=${CONCURRENCY})`);
  await detectCapabilities().catch((e) => log("capability detection failed", e.message));
  await beat();
  const workspaces = await sql`select id from workspaces`;
  for (const w of workspaces) await emitEvent(sql, { workspaceId: w.id, type: "worker.connected", message: `Worker ${WORKER_ID} online` });

  const timers = [
    setInterval(beat, 10_000),
    setInterval(() => scheduleRecurring(sql).catch((e) => log("scheduler", e.message)), 5 * 60_000),
    setInterval(() => applyRetention(sql).catch((e) => log("retention", e.message)), 6 * 60 * 60_000),
    setInterval(() => detectCapabilities().catch(() => {}), 10 * 60_000),
    setInterval(() => detectCapabilities(false).catch(() => {}), 60_000),
    setInterval(() => updateIfBehind().catch((e) => log("update check", e.message)), 10 * 60_000),
  ];
  await updateIfBehind().catch((e) => log("update check", e.message));
  if (MODE !== "cloud") await restartBlindRuns(sql).then((n) => n && log(`Restarted ${n} research run(s) that ran without web search.`)).catch((e) => log("restart blind runs", e.message));
  await scheduleRecurring(sql).catch((e) => log("scheduler", e.message));

  const shutdown = async (sig: string) => {
    if (stopping) return;
    stopping = true;
    log(`${sig}: finishing ${active.size} active job(s)…`);
    timers.forEach(clearInterval);
    for (const ac of active.values()) ac.abort();
    const deadline = Date.now() + 20_000;
    while (active.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
    for (const w of workspaces) await emitEvent(sql, { workspaceId: w.id, type: "worker.disconnected", message: `Worker ${WORKER_ID} stopped` }).catch(() => {});
    await sql`update worker_heartbeats set last_seen_at = now() - interval '1 hour' where worker_id = ${WORKER_ID}`.catch(() => {});
    await sql.end({ timeout: 5 });
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => loop(i)));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
