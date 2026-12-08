// One real email written by Atlas's own model with ChatGPT not connected: fictional sender, nothing is saved as a draft
// and nothing can be sent. Prints the email for a person to judge.
//   Needs: pnpm models. Run: node --import tsx scripts/eval-atlas-writing.mts
// Refuses any database that is not a local one named atlas_tasks_dev.
import { createSql, migrate, setDb } from "../packages/core/src/index";
import { setIntelligence } from "../packages/core/src/ai/choice";
import { addFact } from "../packages/core/src/domain/profile";
import { generateStandaloneEmail } from "../packages/core/src/workflow/handlers";

const DB = process.env.TASKS_DATABASE_URL || `postgres://${process.env.USER}@localhost:5432/atlas_tasks_dev`;
if (!/@(localhost|127\.0\.0\.1)[:/].*\/atlas_tasks_dev$/.test(DB)) throw new Error("refusing: TASKS_DATABASE_URL must be a local database named atlas_tasks_dev");
process.env.DATABASE_URL = DB;
const sql = createSql(DB, 2);
setDb(sql);
await migrate(sql);
const [ws] = await sql<{ id: string }[]>`insert into workspaces (name) values ('Atlas writing check') returning id`;
for (const [label, value] of [["Name", "Mara Ellison"], ["School", "Second-year mechanical engineering student at Northfield State University"], ["Project", "Built a two-finger gripper with force sensing for a campus robotics club; it sorts recycling at 40 items per minute"], ["Skills", "Python, ROS 2, SolidWorks"]])
  await addFact(sql, ws.id, { section: "other", label, value, status: "confirmed" });
await setIntelligence(sql, ws.id, null, { general: "atlas-fast" });
const task = process.argv[2] ?? "Write a short first email to Dr. Priya Raman at Halden Institute of Technology (priya.raman@halden.example). Her lab page says the lab studies tactile sensing for robot grasping of deformable objects. Ask whether she takes undergraduate researchers next summer.";
const started = Date.now();
const { email } = await generateStandaloneEmail(sql, ws.id, task, {}, "initial");
const [run] = await sql`select provider, model, status from ai_runs where workspace_id = ${ws.id} order by created_at desc limit 1`;
console.log(`${((Date.now() - started) / 1000).toFixed(1)} s  ${JSON.stringify(run)}\n\nSUBJECT ${email.subject}\n\n${email.body}\n\nfacts used: ${JSON.stringify(email.profile_facts_used)}`);
await sql.end();
process.exit(0);
