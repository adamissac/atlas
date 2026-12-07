// A local Atlas with fictional data, for looking at the screens (screenshots, design review, trying things).
// It runs the real website and worker on a throwaway local database, with the simulated AI and mailbox: nothing can be
// sent and no AI plan is used. It keeps running until you press Ctrl+C.
//   pnpm demo            → http://localhost:3244, sign in as owner@example.test / demo-only-password-1
// It refuses any database that is not local and named atlas_demo.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const DB = process.env.DEMO_DATABASE_URL || "postgres://postgres:postgres@localhost:5432/atlas_demo";
if (!/@(localhost|127\.0\.0\.1)[:/].*\/atlas_demo$/.test(DB)) throw new Error("refusing: DEMO_DATABASE_URL must be a local database named atlas_demo");
const PORT = Number(process.env.DEMO_PORT || 3244), URL_ = `http://localhost:${PORT}`;
const EMAIL = "owner@example.test", PASSWORD = "demo-only-password-1", ME = "you@simulated.test";
const data = mkdtempSync(join(tmpdir(), "atlas-demo-"));
const env = { ...process.env, DATABASE_URL: DB, ATLAS_ENABLE_SIMULATED_PROVIDERS: "1", ATLAS_DATA_DIR: data, ATLAS_STORAGE_DRIVER: "local", ATLAS_STORAGE_DIR: join(data, "storage"),
  ATLAS_APP_URL: URL_, ATLAS_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString("base64"), ATLAS_HOSTED: "", VERCEL: "" };
const q = (statement) => execFileSync("psql", [DB, "-qAtc", statement]).toString().trim();
const say = (s) => console.log(`· ${s}`);

const admin = DB.replace(/\/atlas_demo$/, "/postgres");
execFileSync("psql", [admin, "-qc", "drop database if exists atlas_demo"]);
execFileSync("psql", [admin, "-qc", "create database atlas_demo"]);
execFileSync("node", ["--import", "tsx", "src/db/migrate-cli.ts"], { cwd: "packages/core", env, stdio: "ignore" });

const built = process.env.DEMO_BUILD === "1";
if (built) { say("production build"); execFileSync("npx", ["next", "build"], { cwd: "apps/web", env, stdio: "ignore" }); }
const procs = [
  spawn("npx", ["next", built ? "start" : "dev", "-p", String(PORT)], { cwd: "apps/web", env, stdio: "ignore", detached: true }),
  spawn("node", ["--import", "tsx", "src/index.ts"], { cwd: "apps/worker", env, stdio: "ignore", detached: true }),
];
const stop = () => procs.forEach((p) => { try { process.kill(-p.pid); } catch { /* gone */ } });
process.on("exit", stop);
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
for (let i = 0; i < 120; i++) { try { if ((await fetch(`${URL_}/api/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 1000)); }

const exe = process.env.DEMO_CHROME || "/opt/pw-browsers/chromium";
const browser = await chromium.launch({ executablePath: (await import("node:fs")).existsSync(exe) ? exe : undefined, channel: process.env.DEMO_CHANNEL });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
page.setDefaultTimeout(90_000);
const main = page.locator("main");

say("owner, mailbox, résumé and a few facts");
await page.goto(`${URL_}/setup`);
await page.fill('input[name="name"]', "Sam Rivera");
await page.fill('input[name="email"]', EMAIL);
await page.fill('input[name="password"]', PASSWORD);
await page.fill('input[name="confirm"]', PASSWORD);
await page.click("form button");
await page.waitForURL(/\/settings/);
await page.goto(`${URL_}/integrations`);
await main.getByRole("button", { name: "Turn on" }).click();
await main.getByText(ME).first().waitFor();
const W = "(select id from workspaces limit 1)";
q(`insert into profile_facts (workspace_id, section, label, value, status) values
  (${W}, 'education', 'School', 'Second-year computer science student at Example State University', 'confirmed'),
  (${W}, 'experience', 'Project', 'Built a tutoring app that recommends practice problems to 300 high-school students', 'confirmed'),
  (${W}, 'experience', 'Project', 'Co-built a small multi-agent tool that checks code for security bugs', 'confirmed')`);
const pdf = join(data, "Sam_Rivera_Resume.pdf");
writeFileSync(pdf, "%PDF-1.4\n% fictional résumé for the demo\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
await page.goto(`${URL_}/files`);
const upload = main.locator('input[type="file"]').first();
if (await upload.count()) { await upload.setInputFiles(pdf); await page.waitForTimeout(2500); }

say("one rough request becomes a project, and it starts");
await page.goto(URL_);
await main.locator("textarea").fill("find profs doing AI for education n ask about undergrad research, attach my resume, be really nice");
await main.getByRole("button", { name: "Continue" }).click();
await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
const project = page.url().match(/projects\/([0-9a-f-]{36})/)[1];
await main.getByText("Simulated reading of").first().waitFor();
await main.getByRole("button", { name: "Start", exact: true }).click();
for (let i = 0; i < 90 && Number(q(`select count(*) from email_drafts where project_id = '${project}' and status = 'pending_approval'`)) < 3; i++) await page.waitForTimeout(2000);

say("a realistic email, two already sent, one reply");
const first = q(`select d.id from email_drafts d where d.project_id = '${project}' and d.status = 'pending_approval' order by d.created_at limit 1`);
if (first) q(`update draft_versions set subject = 'A question about on-demand hints in your tutoring study',
  body_text = $$Dear Professor Lee,

In your paper on adaptive hints in algebra tutors, I was struck by the finding that students who could ask for the next step when they wanted it finished more problems than students who saw every step up front. It made me wonder whether the moment a student chooses to ask for help says something useful about what they understand.

I'm a second-year computer science student at Example State University. I built a tutoring app that recommends practice problems to about 300 high-school students, and building it made me curious about how a system could adapt not only what students practice but when they get guidance.

I wanted to ask whether there might be a way to get involved with your lab as an undergraduate. I'd be glad to work through papers you recommend, attend group meetings, or help with an existing project wherever it's useful. I've attached my résumé for context. If there isn't an opening right now, I'd be grateful for any advice on how to prepare for research in this area.

Thank you so much for your time!

Best regards,
Sam Rivera$$ where draft_id = '${first}'`);
q(`do $$ declare w uuid; a uuid; c uuid; d uuid; t uuid; i int; e text; n text; begin
  w := ${W}; a := (select id from email_accounts limit 1);
  for i in 1..2 loop
    n := case i when 1 then 'Priya Natarajan' else 'Marcus Webb' end;
    e := case i when 1 then 'pnatarajan@uni.example' else 'mwebb@college.example' end;
    insert into contacts (workspace_id, full_name, normalized_name) values (w, n, lower(n)) returning id into c;
    insert into contact_email_addresses (workspace_id, contact_id, email, email_normalized, verified) values (w, c, e, e, true);
    insert into project_contacts (project_id, contact_id) values ('${project}', c);
    insert into email_drafts (workspace_id, project_id, contact_id, kind, status, recipient_email_normalized) values (w, '${project}', c, 'initial', 'sent', e) returning id into d;
    insert into draft_versions (draft_id, version, to_email, subject, body_text, content_hash, validation, generated_by)
      values (d, 1, e, 'Undergraduate research interest', 'Dear Professor,' || chr(10) || chr(10) || 'A short fictional email.' || chr(10) || chr(10) || 'Best regards,' || chr(10) || 'Sam Rivera', 'demo-' || i, '{"passed": true, "checks": []}', 'ai');
    update email_drafts set current_version = 1 where id = d;
    insert into sent_messages (workspace_id, project_id, draft_id, email_account_id, to_email_normalized, subject, provider_message_id, provider_thread_id, source, sent_at)
      values (w, '${project}', d, a, e, 'Undergraduate research interest', 'demo-s' || i, 'demo-t' || i, 'atlas', now() - interval '3 days');
    insert into email_threads (workspace_id, account_id, provider_thread_id, subject) values (w, a, 'demo-t' || i, 'Undergraduate research interest') returning id into t;
    insert into thread_project_links (thread_id, project_id, source) values (t, '${project}', 'manual');
    insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, subject, body_text, sent_at)
      values (w, a, t, 'demo-o' || i, 'outbound', '${ME}', array[e], 'Undergraduate research interest', 'A short fictional email.', now() - interval '3 days');
    if i = 1 then
      insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, subject, body_text, sent_at, classification)
        values (w, a, t, 'demo-r1', 'inbound', e, array['${ME}'], 'Re: Undergraduate research interest',
          'Hi Sam, thanks for reaching out. Our group meets on Thursdays at 3pm; you are welcome to join next week and we can talk afterwards. Best, Priya', now() - interval '5 hours', 'meeting_invitation');
    end if;
  end loop;
end $$`);
await browser.close();
writeFileSync(join(process.cwd(), ".demo-project"), project);
console.log(`\nReady: ${URL_}  (sign in as ${EMAIL} / ${PASSWORD}). Project ${project}. Ctrl+C to stop.`);
await new Promise(() => {});
