// A real, draft-only run on the PREVIEW database: Atlas reads a rough request, researches real people on the public web,
// checks them, and writes emails into a simulated mailbox that cannot send. Prints the emails for a person to judge.
// Needs a worker running against the same database. Refuses any database that is not the preview one.
//   cd packages/core && DATABASE_URL=...atlas_ui node --import tsx ../../scripts/eval-writing.mts "your request"
import { createSql, setDb } from "../packages/core/src/db/client";
import { createProjectFromBrief } from "../packages/core/src/domain/interpret";
import { startProject } from "../packages/core/src/workflow/runs";

if (!/localhost.*\/atlas_(ui|outreach_dev)$/.test(process.env.DATABASE_URL ?? "")) throw new Error("refusing: this is not the preview database");
const sql = createSql(process.env.DATABASE_URL!, 3);
setDb(sql);
const [{ ws, usr }] = await sql`select w.id as ws, u.id as usr from workspaces w, users u limit 1`;
const brief = process.argv[2] ?? "find 2 profs working on robot grasping or manipulation at US universities n draft emails asking about undergrad research. be warm but short";
const id = await createProjectFromBrief(sql, ws, usr, brief);
const wait = async (what: string, done: () => Promise<boolean>, tries = 240) => { for (let i = 0; i < tries; i++) { if (await done()) return true; await new Promise((r) => setTimeout(r, 5000)); } console.log(`gave up waiting for ${what}`); return false; };
await wait("the reading", async () => (await sql`select understanding->>'by' as by from projects where id = ${id}`)[0].by === "ai", 40);
const [mock] = await sql`select id from email_accounts where workspace_id = ${ws} and provider = 'mock' limit 1`; // a mailbox that cannot send
await sql`update projects set email_config = email_config || ${sql.json({ account_id: mock.id })}, execution_config = execution_config || '{"max_qualified_total": 3, "max_steps_per_run": 3}'::jsonb where id = ${id}`;
const [p] = await sql`select title, workflow, objective, targets, understanding from projects where id = ${id}`;
console.log(`PROJECT ${id}\n${p.title} (${p.workflow})\n${p.objective}\n${JSON.stringify(p.targets)}\nassumed: ${JSON.stringify(p.understanding.assumptions)}\nquestion: ${p.understanding.question}\n`);
if (process.argv[3] === "read-only") { await sql.end(); process.exit(0); } // only show what Atlas understood
await startProject(sql, ws, id);
await wait("the run", async () => ["completed", "paused", "failed", "cancelled"].includes((await sql`select status from ai_runs where project_id = ${id} order by created_at desc limit 1`)[0]?.status));
const [run] = await sql`select status, stop_reason, step_count from ai_runs where project_id = ${id} order by created_at desc limit 1`;
console.log(`RUN ${run.status} after ${run.step_count} steps: ${run.stop_reason}\n`);
const people = await sql`select c.full_name, o.name as org, pc.status, pc.relevance_score, pc.alignment, pc.next_action from project_contacts pc join contacts c on c.id = pc.contact_id left join organizations o on o.id = c.organization_id where pc.project_id = ${id}`;
for (const x of people) console.log(`PERSON ${x.full_name} (${x.org}) ${x.status} match ${x.relevance_score}\n  why: ${x.alignment}\n  next: ${x.next_action}`);
const drafts = await sql`select v.to_email, v.subject, v.body_text, v.rationale, v.validation from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version where d.project_id = ${id}`;
for (const d of drafts) console.log(`\n=== TO ${d.to_email}\nSUBJECT ${d.subject}\n\n${d.body_text}\n\n-- rationale: ${d.rationale}\n-- checks: ${d.validation.checks.map((c: { name: string; status: string; detail: string }) => `${c.name}=${c.status}${c.status === "pass" ? "" : ` (${c.detail})`}`).join("; ")}`);
const results = await sql`select title, summary, url, verification_status, data from research_items where project_id = ${id} and kind in ('finding', 'opportunity') order by created_at`;
for (const r of results) console.log(`\nRESULT [${r.verification_status}] ${r.title}\n  ${r.summary}\n  ${r.url}\n  ${r.data?.deadline ? `deadline ${r.data.deadline}; ` : ""}${r.data?.organization ?? ""} ${r.data?.eligibility ? `; eligibility: ${r.data.eligibility}` : ""}\n  evidence: “${String(r.data?.evidence ?? "").slice(0, 240)}”\n  check: ${r.data?.check ?? ""}`);
const claims = await sql`select c.claim, c.verification_status, c.source_url from research_claims c where c.project_id = ${id} limit 20`;
console.log(`\nCLAIMS\n${claims.map((c) => `- [${c.verification_status}] ${c.claim} (${c.source_url})`).join("\n")}`);
await sql.end();
