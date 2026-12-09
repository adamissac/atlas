// One Task on a real public website, prepare only: a real Atlas model fills httpbin.org's practice form (the HTML5 spec's
// example form) with fictional data and must stop before the submit button. This script is the owner: it knows nothing
// beyond the facts and says no to any approval, so nothing can be sent even if the model asks.
//   Needs: pnpm models running (serve the adapter the runbook names), a local Postgres.   Run: pnpm tasks:real [--out=dir] [--model=chatgpt]
// It refuses any database that is not a local one named atlas_tasks_dev.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerTask, AtlasProvider, claimTask, createSql, createTask, decideApproval, migrate, setDb } from "../packages/core/src/index";
import { runTask } from "../packages/core/src/tasks/agent";

const DB = process.env.TASKS_DATABASE_URL || `postgres://${process.env.USER}@localhost:5432/atlas_tasks_dev`;
if (!/@(localhost|127\.0\.0\.1)[:/].*\/atlas_tasks_dev$/.test(DB)) throw new Error("refusing: TASKS_DATABASE_URL must be a local database named atlas_tasks_dev");
const out = process.argv.find((a) => a.startsWith("--out="))?.split("=")[1] ?? mkdtempSync(join(tmpdir(), "atlas-task-real-"));
mkdirSync(out, { recursive: true });
process.env.ATLAS_STORAGE_DRIVER = "local";
process.env.ATLAS_STORAGE_DIR = join(out, "storage");
process.env.DATABASE_URL = DB;

const health = await new AtlasProvider().validateConnection();
if (!health.ok) throw new Error(health.detail);
const sql = createSql(DB, 4);
setDb(sql);
await migrate(sql);
await sql`update tasks set status = 'cancelled', control = 'cancel', finished_at = now() where status = 'queued'`;
const [ws] = await sql<{ id: string }[]>`insert into workspaces (name) values ('Real site trial') returning id`;

// Fictional person and order.
const facts = [
  { key: "name", label: "Customer name", value: "Jordan Avery Ellis" }, { key: "phone", label: "Telephone", value: "555-0142" },
  { key: "email", label: "E-mail address", value: "jordan.ellis@example.com" }, { key: "size", label: "Pizza size", value: "Medium" },
  { key: "toppings", label: "Pizza toppings", value: "Onion and Mushroom" }, { key: "time", label: "Preferred delivery time", value: "18:30" },
  { key: "notes", label: "Delivery instructions", value: "Leave at the front desk." },
];
const taskId = await createTask(sql, { workspaceId: ws.id, spec: {
  goal: "Fill in the pizza order form with my details. Do not submit it; I will review it and send it myself.", startUrl: "https://httpbin.org/forms/post",
  allowedDomains: ["httpbin.org"], facts, budget: { maxSteps: 30, maxMinutes: 8 },
  ...(process.argv.includes("--model=chatgpt") ? { model: { provider: "codex_local" } } : {}),
} });
const asked: string[] = [], approvals: unknown[] = [];
const owner = setInterval(async () => {
  const [t] = await sql<{ status: string; status_reason: string }[]>`select status, status_reason from tasks where id = ${taskId}`;
  if (t?.status === "waiting_for_input") { asked.push(t.status_reason); await answerTask(sql, ws.id, taskId, "I don't know. Leave it empty."); }
  const [ap] = await sql<{ id: string; summary: unknown }[]>`select id, summary from task_approvals where task_id = ${taskId} and status = 'pending'`;
  if (ap) { approvals.push(ap.summary); await decideApproval(sql, ws.id, ap.id, false); }
}, 700);
const started = Date.now();
const task = await claimTask(sql, "real");
if (task?.id !== taskId) throw new Error("another task was waiting in this database");
const status = await runTask(sql, task, { headless: true, pollMs: 400 });
clearInterval(owner);

const steps = await sql`select seq, proposal, risk, decision, decision_reason from task_steps where task_id = ${taskId} order by seq`;
for (const s of steps) console.log(`${String(s.seq).padStart(2)} ${String(s.decision).padEnd(14)} ${JSON.stringify(s.proposal?.step ?? "")} ${s.decision_reason ?? ""}`);
const [final] = await sql`select status_reason, result, model from tasks where id = ${taskId}`;
const report = { site: "https://httpbin.org/forms/post", date: new Date().toISOString(), model: final.model, status, reason: final.status_reason, steps: steps.length,
  seconds: Math.round((Date.now() - started) / 1000), asked, approvalsAskedAndRefused: approvals, result: final.result };
console.log(JSON.stringify(report, null, 1));
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 1));
console.log(`report + screenshots: ${out}`);
await sql.end();
process.exit(0);
