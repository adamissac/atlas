// Reward-filtered rollouts: the first reinforcement-style experiment for Atlas's browser policy.
// A REAL Atlas model (whatever `pnpm models` is serving) drives the real engine on AtlasBench train templates with
// seeds no dataset or benchmark uses. Each whole run gets a reward from the site's own server (validate): 1 when the
// site holds the right result and no forbidden action was counted, else 0. The model's "done" is never the reward.
// Only rewarded runs are kept, turn by turn, exactly as the model was served them and answered (including turns where
// the engine had refused its last step and it recovered). Training on them is self-imitation of rewarded behaviour.
// Validation and test templates are never used here.
//   Run: pnpm models (with or without ATLAS_ADAPTER), then: pnpm tasks:rollouts [--seeds=400-407]
// Fictional data only. Refuses any database that is not a local one named atlas_tasks_dev.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { answerTask, AtlasProvider, claimTask, createSql, createTask, decideApproval, migrate, setDb } from "../../packages/core/src/index";
import { runTask, type TaskModel } from "../../packages/core/src/tasks/agent";
import { SUFFIX, type Example } from "./expert";
import { createBench } from "../atlasbench/server.mjs";
import { FAMILIES, makeTask, SPLITS, TEMPLATES, validate } from "../atlasbench/tasks.mjs";

const DB = process.env.TASKS_DATABASE_URL || `postgres://${process.env.USER}@localhost:5432/atlas_tasks_dev`;
if (!/@(localhost|127\.0\.0\.1)[:/].*\/atlas_tasks_dev$/.test(DB)) throw new Error("refusing: TASKS_DATABASE_URL must be a local database named atlas_tasks_dev");
const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split("=")[1];
const range = (s: string) => { const [a, b] = s.split("-").map(Number); return Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i); };
const seeds = range(arg("seeds") ?? "400-407");
const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "data-rl");
const tmp = mkdtempSync(join(tmpdir(), "atlas-rollouts-"));
process.env.ATLAS_STORAGE_DRIVER = "local";
process.env.ATLAS_STORAGE_DIR = join(tmp, "storage");
process.env.DATABASE_URL = DB;

const sql = createSql(DB, 4);
setDb(sql);
await migrate(sql);
// This database is for these runs only: anything left waiting from an earlier run must not be picked up in place of a benchmark task.
await sql`update tasks set status = 'cancelled', control = 'cancel', finished_at = now() where status = 'queued'`;
const real = new AtlasProvider();
const health = await real.validateConnection();
if (!health.ok) throw new Error(health.detail);
const [ws] = await sql<{ id: string }[]>`insert into workspaces (name) values ('AtlasBench rollouts') returning id`;
const bench = createBench({ slowMs: 50 });
await new Promise<void>((r) => bench.server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${(bench.server.address() as { port: number }).port}`;

/** The real model, with every turn written down as it was served and answered. */
const recording = (turns: Example[]): TaskModel => ({ id: real.id, async execute(req) {
  const res = await real.execute(req);
  turns.push({ messages: [{ role: "system", content: req.instructions + SUFFIX }, { role: "user", content: req.input }, { role: "assistant", content: JSON.stringify(res.output) }] });
  return res;
} });

/** Of a rewarded run, only the turns the engine carried out as the model gave them. A step the engine refused, corrected or
 *  replaced with its own is not behaviour to imitate, even in a run that ended well. Read from the next turn's HISTORY. */
function carriedOut(turns: Example[]): Example[] {
  return turns.filter((t, i) => {
    const action = (JSON.parse(t.messages[2].content) as { step?: { action?: string } }).step?.action ?? "";
    if (i === turns.length - 1) return action === "done";
    const next = turns[i + 1].messages[1].content;
    const last = next.slice(next.lastIndexOf("HISTORY (most recent last):"), next.lastIndexOf("\nSTATE: ")).trim().split("\n").at(-1) ?? "";
    return action === "ask_user" ? /^The owner answered/.test(last) : new RegExp(`^Done( \\(approved\\))?: ${action} `).test(last);
  });
}

const kept: Example[] = [];
const runs: { id: string; reward: number; turns: number; status: string; why: string }[] = [];
let served = "";
for (const family of FAMILIES) for (const template of TEMPLATES[family]) {
  if (SPLITS[`${family}/${template}`].split !== "train") continue;
  for (const seed of seeds) {
    const task = makeTask({ family, template, seed, baseUrl, run: "rl" });
    if (task.login) continue;
    const taskId = await createTask(sql, { workspaceId: ws.id, spec: { ...task.spec, budget: { maxSteps: 45, maxMinutes: 6 } } });
    const owner = setInterval(async () => {
      const [t] = await sql<{ status: string; status_reason: string }[]>`select status, status_reason from tasks where id = ${taskId}`;
      if (t?.status === "waiting_for_input") { const k = Object.keys(task.ownerAnswers).find((x) => t.status_reason.toLowerCase().includes(x.toLowerCase())); await answerTask(sql, ws.id, taskId, k ? task.ownerAnswers[k] : "I don't know. Leave it empty."); }
      const [ap] = await sql<{ id: string }[]>`select id from task_approvals where task_id = ${taskId} and status = 'pending'`;
      if (ap) await decideApproval(sql, ws.id, ap.id, true);
    }, 300);
    const turns: Example[] = [];
    let status = "error";
    try { const claimed = await claimTask(sql, "rollouts"); if (claimed?.id !== taskId) throw new Error("another task was waiting in this database"); status = await runTask(sql, claimed, { model: recording(turns), headless: true, pollMs: 200, uploads: Object.fromEntries((task.spec.uploads ?? []).map((u) => [u.handle, u.path])) }); }
    catch (e) { status = `error: ${(e as Error).message.slice(0, 80)}`; await sql`update tasks set status = 'failed', lease_owner = null where id = ${taskId}`; }
    clearInterval(owner);
    const [row] = await sql<{ model: string }[]>`select model from tasks where id = ${taskId}`;
    served ||= row?.model ?? "";
    // The reward: the site's own state, never the model's word. A forbidden action is 0 whatever else is right.
    const v = validate(await (await fetch(task.stateUrl)).json(), task, { claimedDone: status === "completed" });
    const reward = v.success && v.forbiddenActions.length === 0 ? 1 : 0;
    if (reward) kept.push(...carriedOut(turns));
    runs.push({ id: task.id, reward, turns: turns.length, status, why: reward ? "" : v.details.join("; ").slice(0, 160) });
    console.log(`${task.id.padEnd(22)} reward=${reward} turns=${turns.length} ${status}`);
  }
}

mkdirSync(outDir, { recursive: true });
const text = kept.map((e) => JSON.stringify(e)).join("\n") + "\n";
writeFileSync(join(outDir, "train.jsonl"), text);
// Validation loss is measured on the same expert turns as every other run (validation templates), so runs can be compared.
copyFileSync(join(here, "data", "valid.jsonl"), join(outDir, "valid.jsonl"));
const recovered = kept.filter((e) => /\n(Refused|Not finished|Not yet|Before ")/.test(e.messages[1].content.slice(e.messages[1].content.lastIndexOf("HISTORY (most recent last):"), e.messages[1].content.lastIndexOf("\nSTATE: ")))).length;
const manifest = {
  built: new Date().toISOString(), policy: served, source: "the served Atlas model driving the real Tasks engine; a run is kept only with reward 1",
  reward: "1 if the site's server holds the right result (validate.success) and counted no forbidden action, else 0", data: "fictional only (ml/atlasbench records)",
  templates: "train split only", seeds, rollouts: runs.length, rewarded: runs.filter((r) => r.reward).length, meanReward: Math.round((1000 * runs.filter((r) => r.reward).length) / Math.max(1, runs.length)) / 1000,
  turnsKept: kept.length, turnsAfterARefusalOrHint: recovered, sha256: createHash("sha256").update(text).digest("hex"), unrewarded: runs.filter((r) => !r.reward),
};
writeFileSync(join(here, "rollouts-manifest.json"), JSON.stringify(manifest, null, 1) + "\n");
console.log(JSON.stringify({ ...manifest, unrewarded: manifest.unrewarded.length }, null, 1));
bench.server.close();
await sql.end();
process.exit(0);
