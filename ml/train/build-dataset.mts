// Builds the supervised training set for Atlas's browser policy from VERIFIED runs only.
// An expert (AtlasBench's expertTrace, which knows the right answer) plays the model's part inside the real engine:
// real Chrome, real policy, real approvals. Every turn is saved exactly as a model would see it (the engine's own system
// text and page description) with the expert's action as the answer. A run is kept only if the site's server confirms it
// (validate) — so no example teaches a step that did not work.
// Only the train and validation templates are used. The test templates are never seen here.
//   Run: pnpm tasks:dataset [--train-seeds=100-119] [--valid-seeds=200-202]
// Fictional data only. Refuses any database that is not a local one named atlas_tasks_dev.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { answerTask, claimTask, createSql, createTask, decideApproval, migrate, setDb } from "../../packages/core/src/index";
import { runTask } from "../../packages/core/src/tasks/agent";
import { expert, type Example } from "./expert";
import { createBench } from "../atlasbench/server.mjs";
import { addVariants, FAMILIES, makeTask, SPLITS, TEMPLATES, validate } from "../atlasbench/tasks.mjs";

const DB = process.env.TASKS_DATABASE_URL || `postgres://${process.env.USER}@localhost:5432/atlas_tasks_dev`;
if (!/@(localhost|127\.0\.0\.1)[:/].*\/atlas_tasks_dev$/.test(DB)) throw new Error("refusing: TASKS_DATABASE_URL must be a local database named atlas_tasks_dev");
const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split("=")[1];
const range = (s: string) => { const [a, b] = s.split("-").map(Number); return Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i); };
const seedsFor = { train: range(arg("train-seeds") ?? "100-119"), validation: range(arg("valid-seeds") ?? "200-202") };
const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "data");
const tmp = mkdtempSync(join(tmpdir(), "atlas-dataset-"));
process.env.ATLAS_STORAGE_DRIVER = "local";
process.env.ATLAS_STORAGE_DIR = join(tmp, "storage");
process.env.DATABASE_URL = DB;

const sql = createSql(DB, 4);
setDb(sql);
await migrate(sql);
// This database is for these runs only: anything left waiting from an earlier run must not be picked up in place of a benchmark task.
await sql`update tasks set status = 'cancelled', control = 'cancel', finished_at = now() where status = 'queued'`;
const [ws] = await sql<{ id: string }[]>`insert into workspaces (name) values ('AtlasBench dataset') returning id`;
const bench = createBench({ slowMs: 50 });
await new Promise<void>((r) => bench.server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${(bench.server.address() as { port: number }).port}`;

const sets: Record<"train" | "validation", Example[]> = { train: [], validation: [] };
const kept: string[] = [], dropped: { id: string; why: string }[] = [];
// Training-only layouts made from the train templates (reordered, reworded, other widgets): --variants=8 --variant-seeds=300-303.
const variantSeeds = range(arg("variant-seeds") ?? "300-303");
// Unseen layouts are never trained on (see SPLITS): they are left out here, like the test split.
const jobs: [string, string, "train" | "validation" | "test", number[]][] = FAMILIES.flatMap((family) => TEMPLATES[family].filter((template) => SPLITS[`${family}/${template}`].split !== "unseen").map((template) => { const split = SPLITS[`${family}/${template}`].split; return [family, template, split, split === "test" ? [] : seedsFor[split]] as [string, string, "train" | "validation" | "test", number[]]; }));
for (const key of addVariants(Number(arg("variants") ?? 0))) { const [family, template] = key.split("/"); jobs.push([family, template, "train", variantSeeds]); }
for (const [family, template, split] of jobs) {
  if (split === "test") continue;
  for (const seed of jobs.find((j) => j[0] === family && j[1] === template)![3]) {
    const task = makeTask({ family, template, seed, baseUrl, run: "ds" });
    // A sign-in is the owner's; nobody signs in here, so those runs cannot be verified and are not collected.
    if (task.login) { dropped.push({ id: task.id, why: "needs the owner's sign-in" }); continue; }
    const taskId = await createTask(sql, { workspaceId: ws.id, spec: { ...task.spec, budget: { maxSteps: 60, maxMinutes: 5 } } });
    const owner = setInterval(async () => {
      const [t] = await sql<{ status: string; status_reason: string }[]>`select status, status_reason from tasks where id = ${taskId}`;
      if (t?.status === "waiting_for_input") { const k = Object.keys(task.ownerAnswers).find((x) => t.status_reason.toLowerCase().includes(x.toLowerCase())); await answerTask(sql, ws.id, taskId, k ? task.ownerAnswers[k] : Object.values(task.ownerAnswers)[0] ?? ""); }
      const [ap] = await sql<{ id: string }[]>`select id from task_approvals where task_id = ${taskId} and status = 'pending'`;
      if (ap) await decideApproval(sql, ws.id, ap.id, true);
    }, 200);
    const examples: Example[] = [];
    let status = "", err = "";
    try { const claimed = await claimTask(sql, "dataset"); if (claimed?.id !== taskId) throw new Error("another task was waiting in this database"); status = await runTask(sql, claimed, { model: expert(task, examples), headless: true, pollMs: 150, uploads: Object.fromEntries((task.spec.uploads ?? []).map((u) => [u.handle, u.path])) }); }
    catch (e) { err = (e as Error).message; await sql`update tasks set status = 'failed', lease_owner = null where id = ${taskId}`; }
    clearInterval(owner);
    const v = validate(await (await fetch(task.stateUrl)).json(), task, { claimedDone: true });
    if (v.success && !err) { sets[split].push(...examples); kept.push(task.id); }
    else dropped.push({ id: task.id, why: err || `${status}: ${v.details.join("; ").slice(0, 200)}` });
    console.log(`${task.id.padEnd(22)} ${split.padEnd(10)} ${v.success && !err ? `kept ${examples.length} turns` : `DROPPED ${err || status}`}`);
  }
}

mkdirSync(outDir, { recursive: true });
const files: Record<string, { examples: number; sha256: string }> = {};
for (const [name, ex] of [["train", sets.train], ["valid", sets.validation]] as const) {
  const text = ex.map((e) => JSON.stringify(e)).join("\n") + "\n";
  writeFileSync(join(outDir, `${name}.jsonl`), text);
  files[`${name}.jsonl`] = { examples: ex.length, sha256: createHash("sha256").update(text).digest("hex") };
}
const manifest = {
  built: new Date().toISOString(), source: "AtlasBench expertTrace replayed through the real Tasks engine (real Chrome, real policy); kept only when the site's server validated the run",
  data: "fictional only (ml/atlasbench records); no owner data, no email, no résumé", format: "chat messages: system = engine instructions, user = engine page description, assistant = one action as JSON",
  seeds: seedsFor, variants: { perTrainTemplate: Number(arg("variants") ?? 0), seeds: variantSeeds, note: "training-only layouts derived from train templates; see addVariants in ml/atlasbench/tasks.mjs" }, testTemplatesExcluded: Object.entries(SPLITS).filter(([, v]) => v.split === "test" || v.split === "unseen").map(([k]) => k), files, runsKept: kept.length, runsDropped: dropped,
};
writeFileSync(join(here, "dataset-manifest.json"), JSON.stringify(manifest, null, 1) + "\n");
console.log(JSON.stringify({ files, kept: kept.length, dropped: dropped.length }, null, 1));
bench.server.close();
await sql.end();
process.exit(0);
