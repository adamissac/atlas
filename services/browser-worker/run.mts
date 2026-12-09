// The Tasks runner: its own process, separate from the web app and the outreach worker. It takes queued tasks one at a
// time and runs each in its own throwaway browser.   Run: pnpm tasks:worker   (on your own computer the browser window is visible, so you can sign in when a site asks; ATLAS_TASKS_HEADLESS=1 hides it)
import { hostname } from "node:os";
import { atlasModelsOnline, claimTask, createSql, config, heartbeat, loadEnv, schemaStatus, workerVersion } from "../../packages/core/src/index";
import { reapLostTasks, runTask } from "../../packages/core/src/tasks/agent";

loadEnv();
const sql = createSql(config.databaseUrl, 3);
const owner = `tasks-${process.pid}`;
const once = process.argv.includes("--once");
const schema = await schemaStatus(sql);
if (!schema.ok) { console.error(`Database is behind this code (missing ${schema.missing.join(", ")}). Run pnpm db:migrate.`); process.exit(1); }
let stopping = false;
process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });
console.log(`Tasks runner ${owner} ready.`);
const beat = async () => heartbeat(sql, { workerId: owner, hostname: hostname(), mode: "tasks", version: workerVersion(), capabilities: { browser: true, models: await atlasModelsOnline() }, activeJobs: 0 }).catch(() => {});
await beat();
const beating = setInterval(beat, 15_000);
while (!stopping) {
  await reapLostTasks(sql).catch(() => 0);
  const task = await claimTask(sql, owner);
  if (!task) { if (once) break; await new Promise((r) => setTimeout(r, 2000)); continue; }
  console.log(`▶ ${task.id} ${task.goal.slice(0, 80)}`);
  const status = await runTask(sql, task, { headless: config.isHosted || process.env.ATLAS_TASKS_HEADLESS === "1", owner });
  console.log(`■ ${task.id} ${status}`);
}
clearInterval(beating);
await sql.end();
