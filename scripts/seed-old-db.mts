// Fills a database that stopped at an older migration with fictional data, to check that upgrades keep everything.
// Usage: DATABASE_URL=postgres://…/scratch node --import tsx scripts/seed-old-db.mts   (refuses non-local databases)
import { createSql, hashPassword } from "../packages/core/src/index.ts";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error("seed-old-db only runs against a local database");
const sql = createSql(url, 1);
const pw = process.env.SMOKE_PASSWORD ?? "smoke-test-password-1";

await sql.begin(async (sql) => {
const [u] = await sql`insert into users (email, display_name, password_hash) values ('owner@example.test', 'Test Owner', ${await hashPassword(pw)}) returning id`;
const [w] = await sql`insert into workspaces (name) values ('Test workspace') returning id`;
await sql`insert into workspace_members (workspace_id, user_id) values (${w.id}, ${u.id})`;
const [p] = await sql`insert into projects (workspace_id, title) values (${w.id}, 'Summer research outreach') returning id`;
const [c] = await sql`insert into contacts (workspace_id, full_name, normalized_name) values (${w.id}, 'Dana Lee', 'dana lee') returning id`;
await sql`insert into contact_email_addresses (workspace_id, contact_id, email, email_normalized) values (${w.id}, ${c.id}, 'dana@example.edu', 'dana@example.edu')`;
await sql`insert into project_contacts (project_id, contact_id) values (${p.id}, ${c.id})`;
const [a] = await sql`insert into email_accounts (workspace_id, provider, email) values (${w.id}, 'mock', 'owner@example.test') returning id`;
const [t] = await sql`insert into email_threads (workspace_id, account_id, provider_thread_id) values (${w.id}, ${a.id}, 'thread-1') returning id`;
await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction) values (${w.id}, ${a.id}, ${t.id}, 'msg-1', 'inbound')`;
const [d] = await sql`insert into email_drafts (workspace_id, project_id, kind, recipient_email_normalized) values (${w.id}, ${p.id}, 'initial', 'dana@example.edu') returning id`;
await sql`insert into draft_versions (draft_id, version, subject, body_text, to_email, content_hash, generated_by) values (${d.id}, 1, 'Hello', 'Hi Dana', 'dana@example.edu', 'h1', 'ai')`;
await sql`insert into profile_facts (workspace_id, section, label, value) values (${w.id}, 'education', 'School', 'Example High School')`;
await sql`insert into documents (workspace_id, title) values (${w.id}, 'Resume')`;
await sql`insert into notifications (workspace_id, kind, title) values (${w.id}, 'info', 'Welcome')`;
await sql`insert into agent_messages (workspace_id, project_id, role, content) values (${w.id}, ${p.id}, 'user', 'Find more people')`;
});
console.log("Seeded fictional data. Sign in as owner@example.test.");
await sql.end();
