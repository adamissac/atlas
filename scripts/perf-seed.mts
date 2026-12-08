// Fills a throwaway LOCAL database with a large amount of fictional data, to see how Atlas behaves with a busy
// mailbox and a big project (B20). Nothing here is real: names, addresses and mail are generated.
//   pnpm perf:seed                          → database atlas_perf, sign in as owner@example.test / perf-only-password-1
//   PERF_PEOPLE=5000 pnpm perf:seed         → a bigger one
// It refuses any database that is not local and named atlas_perf.
import { execFileSync } from "node:child_process";
import { createSql } from "../packages/core/src/db/client";
import { createOwner } from "../packages/core/src/domain/auth";
import { createProject } from "../packages/core/src/domain/projects";
import { connectSimulatedAccount } from "../packages/core/src/email/accounts";

const DB = process.env.PERF_DATABASE_URL || "postgres://postgres:postgres@localhost:5432/atlas_perf";
if (!/@(localhost|127\.0\.0\.1)[:/].*\/atlas_perf$/.test(DB)) throw new Error("refusing: PERF_DATABASE_URL must be a local database named atlas_perf");
const N = Number(process.env.PERF_PEOPLE || 2000);
process.env.ATLAS_ENCRYPTION_KEY ||= Buffer.alloc(32, 9).toString("base64"); // a throwaway key for fictional data
process.env.ATLAS_ENABLE_SIMULATED_PROVIDERS = "1";
process.env.DATABASE_URL = DB;
const admin = DB.replace(/\/atlas_perf$/, "/postgres");
execFileSync("psql", [admin, "-qc", "drop database if exists atlas_perf"]);
execFileSync("psql", [admin, "-qc", "create database atlas_perf"]);
execFileSync("node", ["--import", "tsx", "src/db/migrate-cli.ts"], { env: process.env, stdio: "inherit" });

const sql = createSql(DB, 3);
const t0 = Date.now();
const { userId, workspaceId: ws } = await createOwner(sql, { email: "owner@example.test", password: "perf-only-password-1", name: "Perf Owner" });
const account = await connectSimulatedAccount(sql, ws, "you@simulated.test");
const projects: string[] = [];
for (let i = 0; i < 3; i++) {
  projects.push(await createProject(sql, ws, userId, {
    title: `Perf project ${i + 1}`, master_prompt: "find robotics professors (fictional)",
    email_config: { account_id: account } as never, execution_config: { provider: "simulated" } as never,
  }));
}
const big = projects[0];

// Organizations and people. The first project gets most of them; the others share a slice, as in real use.
await sql`insert into organizations (workspace_id, name, normalized_name) select ${ws}, 'Fictional University ' || g, 'fictional university ' || g from generate_series(1, 200) g`;
await sql`insert into contacts (workspace_id, full_name, normalized_name, organization_id, department, role, research_interests)
  select ${ws}, 'Person ' || g, 'person ' || g, (select id from organizations where workspace_id = ${ws} order by name offset (g % 200) limit 1), 'Department ' || (g % 30), 'Professor', array['robot learning', 'topic ' || (g % 50)]
  from generate_series(1, ${N}) g`;
await sql`insert into contact_email_addresses (workspace_id, contact_id, email, email_normalized, source_url, verified)
  select ${ws}, id, normalized_name || '@fictional.test', replace(normalized_name, ' ', '.') || '@fictional.test', 'https://fictional.test/' || id, true from contacts where workspace_id = ${ws}`;
await sql`insert into project_contacts (project_id, contact_id, status, relevance_score, alignment, next_action)
  select ${big}, id, 'drafted', 50 + (random() * 50)::int, 'fits', 'Review draft' from contacts where workspace_id = ${ws}`;
for (const p of projects.slice(1)) {
  await sql`insert into project_contacts (project_id, contact_id, status, relevance_score) select ${p}, id, 'qualified', 70 from contacts where workspace_id = ${ws} order by random() limit ${Math.round(N / 10)}`;
}
await sql`insert into project_candidates (workspace_id, project_id, identity_key, full_name, organization, payload, stage, contact_id)
  select ${ws}, ${big}, 'k' || c.id, c.full_name, 'Fictional', '{}'::jsonb, 'drafted', c.id from contacts c where c.workspace_id = ${ws}`;
await sql`insert into research_items (workspace_id, project_id, contact_id, kind, title, url, summary, verification_status)
  select ${ws}, ${big}, c.id, k, k || ' of ' || c.full_name, 'https://fictional.test/' || k || '/' || c.id, 'A fictional summary.', 'verified'
  from contacts c cross join (values ('person'), ('publication')) as v(k) where c.workspace_id = ${ws}`;

// One first email per person (with two versions for some), half of them sent, a third of those answered.
await sql`insert into email_drafts (workspace_id, project_id, contact_id, kind, status, current_version, recipient_email_normalized, created_at)
  select ${ws}, ${big}, c.id, 'initial', case when n % 2 = 0 then 'sent' when n % 7 = 0 then 'rejected' else 'pending_approval' end, case when n % 5 = 0 then 2 else 1 end,
    replace(c.normalized_name, ' ', '.') || '@fictional.test', now() - (n || ' minutes')::interval
  from (select c.*, row_number() over (order by c.created_at, c.id) n from contacts c where c.workspace_id = ${ws}) c`;
const body = "Dear Professor, this is a fictional email body used to measure how Atlas handles a large project. ".repeat(8);
await sql`insert into draft_versions (draft_id, version, to_email, subject, body_text, content_hash, validation, generated_by)
  select d.id, v, d.recipient_email_normalized, 'A fictional question ' || v, ${body}, md5(d.id::text || v), '{"passed": true, "checks": [], "validated_at": "2026-12-08"}'::jsonb, 'ai'
  from email_drafts d cross join generate_series(1, 2) v where d.workspace_id = ${ws} and v <= d.current_version`;
await sql`insert into email_threads (workspace_id, account_id, provider_thread_id, subject, last_message_at)
  select ${ws}, ${account}, 'thr-' || d.id, 'A fictional question', now() - (row_number() over () || ' minutes')::interval from email_drafts d where d.workspace_id = ${ws} and d.status = 'sent'`;
await sql`insert into sent_messages (workspace_id, project_id, contact_id, draft_id, email_account_id, to_email_normalized, subject, provider_message_id, provider_thread_id, source, sent_at)
  select ${ws}, ${big}, d.contact_id, d.id, ${account}, d.recipient_email_normalized, 'A fictional question', 'msg-' || d.id, 'thr-' || d.id, 'atlas', d.created_at
  from email_drafts d where d.workspace_id = ${ws} and d.status = 'sent'`;
await sql`insert into thread_project_links (thread_id, project_id, source) select t.id, ${big}, 'outreach_record' from email_threads t where t.workspace_id = ${ws}`;
await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, from_email, from_name, to_emails, subject, snippet, body_text, sent_at, direction, classification)
  select ${ws}, ${account}, t.id, t.provider_thread_id || '-out', 'you@simulated.test', 'Perf Owner', array[s.to_email_normalized], t.subject, 'Dear Professor…', ${body}, s.sent_at, 'outbound', null
  from email_threads t join sent_messages s on s.provider_thread_id = t.provider_thread_id where t.workspace_id = ${ws}`;
await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, from_email, from_name, to_emails, subject, snippet, body_text, sent_at, direction, classification, is_unread)
  select ${ws}, ${account}, t.id, t.provider_thread_id || '-in', s.to_email_normalized, 'Person', array['you@simulated.test'], 'Re: ' || t.subject, 'Thanks for writing…',
    'Thanks for writing. A fictional reply. ' || repeat('More text. ', 40), s.sent_at + interval '1 day', 'inbound',
    (array['positive_response', 'question', 'automatic_response', 'rejection'])[1 + (abs(hashtext(t.id::text)) % 4)], true
  from email_threads t join sent_messages s on s.provider_thread_id = t.provider_thread_id where t.workspace_id = ${ws} and abs(hashtext(t.id::text)) % 3 = 0`;
// Unrelated mail the sync kept (newsletters it judged relevant, other conversations).
await sql`insert into email_threads (workspace_id, account_id, provider_thread_id, subject, last_message_at)
  select ${ws}, ${account}, 'other-' || g, 'A fictional other conversation ' || g, now() - (g || ' hours')::interval from generate_series(1, ${N}) g`;
await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, from_email, from_name, to_emails, subject, snippet, body_text, sent_at, direction, classification, is_unread)
  select ${ws}, ${account}, t.id, t.provider_thread_id || '-' || k, 'someone' || k || '@fictional.test', 'Someone', array['you@simulated.test'], t.subject, 'Hello…', repeat('Fictional text. ', 60),
    t.last_message_at - (k || ' hours')::interval, 'inbound', 'other', k = 1
  from email_threads t cross join generate_series(1, 3) k where t.workspace_id = ${ws} and t.provider_thread_id like 'other-%'`;

// A long activity history: about 15 events per person across a few runs.
await sql`insert into ai_runs (workspace_id, project_id, provider, status, created_at)
  select ${ws}, p, 'simulated', 'completed', now() - interval '1 day' from unnest(${projects}::uuid[]) p`;
await sql`insert into agent_events (workspace_id, project_id, run_id, type, severity, message, created_at)
  select ${ws}, ${big}, (select id from ai_runs where project_id = ${big} limit 1), (array['tool.web_search', 'contact.discovered', 'agent.message', 'ai.usage', 'checkpoint.saved'])[1 + g % 5], 'info',
    'Fictional step ' || g, now() - (g || ' seconds')::interval from generate_series(1, ${N * 15}) g`;
await sql`analyze`;
const [c] = await sql`select (select count(*) from contacts)::int as contacts, (select count(*) from email_drafts)::int as drafts, (select count(*) from email_messages)::int as messages, (select count(*) from agent_events)::int as events`;
console.log(`Seeded in ${((Date.now() - t0) / 1000).toFixed(1)}s:`, c);
await sql.end();
