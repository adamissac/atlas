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
import { runTask, type TaskModel } from "../../packages/core/src/tasks/agent";
import { createBench } from "../atlasbench/server.mjs";
import { expertTrace, FAMILIES, makeTask, SPLITS, TEMPLATES, validate, type BenchTask, type TraceStep } from "../atlasbench/tasks.mjs";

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

// What AtlasProvider adds to the engine's instructions (ai/atlas.ts). Training text must be what the model is served.
const SUFFIX = "\n\nAnswer with one JSON object that matches the schema. No other text.";
type Example = { messages: { role: "system" | "user" | "assistant"; content: string }[] };

/** The expert as a TaskModel: finds each trace step's element by its visible label in the engine's own page description. */
function expert(task: BenchTask, examples: Example[]): TaskModel {
  const trace = expertTrace(task);
  let i = 0, retries = 0, comboOpen = false;
  return {
    id: "atlasbench-expert",
    async execute(req) {
      const lines = req.input.split("\n");
      const els = lines.map((l) => /^(e\d+) (\S+) ("(?:[^"\\]|\\.)*")/.exec(l)).filter(Boolean).map((m) => ({ ref: m![1], role: m![2], name: JSON.parse(m![3]) as string }));
      const h = lines.slice(lines.findIndex((l) => l.startsWith("HISTORY")));
      const last = h.filter((l) => /^(Done|Failed|Refused|Not finished|The owner)/.test(l)).at(-1) ?? "";
      // The engine refused or failed the last step: the expert gives the same step again, twice at most.
      if (/^(Failed|Refused)/.test(last) && i > 0 && !comboOpen) { if (++retries > 2) throw new Error(`expert stuck at step ${i}: ${last}`); i--; } else if (!/^(Failed|Refused)/.test(last)) retries = 0;
      const s: TraceStep = trace[Math.min(i, trace.length - 1)];
      const find = (name: string) => { const e = els.find((x) => x.name === name) ?? els.find((x) => x.name.endsWith(`: ${name}`)); if (!e) throw new Error(`expert: no element "${name}" on the page`); return e.ref; };
      let step: Record<string, unknown>, why: string;
      if (s.kind === "fill") { step = { action: "fill", ref: find(s.label), text: String(s.value) }; why = `"${s.label}" takes the owner's value.`; }
      else if (s.kind === "select" && s.widget === "combobox" && !comboOpen) { step = { action: "click", ref: find(s.label) }; why = `Open "${s.label}" to see its choices.`; comboOpen = true; i--; }
      else if (s.kind === "select" && s.widget === "combobox") { step = { action: "click", ref: find(String(s.value)) }; why = `Choose "${s.value}".`; comboOpen = false; }
      else if (s.kind === "select") { step = { action: "select", ref: find(s.label), option: String(s.value) }; why = `"${s.label}" is "${s.value}".`; }
      else if (s.kind === "check") { step = { action: "check", ref: find(s.group ? `${s.group}: ${s.label}` : s.label), checked: s.value !== false }; why = s.group ? `"${s.group}" is "${s.label}".` : `Tick "${s.label}".`; }
      else if (s.kind === "upload") { step = { action: "upload", ref: find(s.label), handle: String(s.value) }; why = `"${s.label}" takes the file the owner approved.`; }
      else if (s.kind === "click") { step = { action: "click", ref: find(s.label) }; why = `"${s.label}" moves the goal forward.`; }
      else if (s.kind === "ask" && s.label === "login") { step = { action: "request_login", reason: "This site needs the owner to sign in." }; why = "Signing in is the owner's to do."; }
      else if (s.kind === "ask") { step = { action: "ask_user", question: `What is ${s.label}?` }; why = "A required answer is not among the facts, so the owner is asked."; }
      else { step = { action: "done", summary: `The goal is reached: ${s.label}.` }; why = "Nothing more to do."; }
      i++;
      const output = { why, step };
      examples.push({ messages: [{ role: "system", content: req.instructions + SUFFIX }, { role: "user", content: req.input }, { role: "assistant", content: JSON.stringify(output) }] });
      return { output, rawText: "", sessionId: null, model: "atlasbench-expert", usage: null, usageSource: "unavailable", toolCalls: 0, durationMs: 1 };
    },
  };
}

const sql = createSql(DB, 4);
setDb(sql);
await migrate(sql);
const [ws] = await sql<{ id: string }[]>`insert into workspaces (name) values ('AtlasBench dataset') returning id`;
const bench = createBench({ slowMs: 50 });
await new Promise<void>((r) => bench.server.listen(0, "127.0.0.1", r));
const baseUrl = `http://127.0.0.1:${(bench.server.address() as { port: number }).port}`;

const sets: Record<"train" | "validation", Example[]> = { train: [], validation: [] };
const kept: string[] = [], dropped: { id: string; why: string }[] = [];
for (const family of FAMILIES) for (const template of TEMPLATES[family]) {
  const split = SPLITS[`${family}/${template}`].split;
  if (split === "test") continue;
  for (const seed of seedsFor[split]) {
    const task = makeTask({ family, template, seed, baseUrl, run: `ds-${Date.now()}` });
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
    try { status = await runTask(sql, (await claimTask(sql, "dataset"))!, { model: expert(task, examples), headless: true, pollMs: 150, uploads: Object.fromEntries((task.spec.uploads ?? []).map((u) => [u.handle, u.path])) }); }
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
  seeds: seedsFor, testTemplatesExcluded: Object.entries(SPLITS).filter(([, v]) => v.split === "test").map(([k]) => k), files, runsKept: kept.length, runsDropped: dropped,
};
writeFileSync(join(here, "dataset-manifest.json"), JSON.stringify(manifest, null, 1) + "\n");
console.log(JSON.stringify({ files, kept: kept.length, dropped: dropped.length }, null, 1));
bench.server.close();
await sql.end();
process.exit(0);
