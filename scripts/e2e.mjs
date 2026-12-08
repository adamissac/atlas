// Browser end-to-end check of the main paths, on fictional data. Runs the real web app and worker against a throwaway local
// database with the simulated AI and mailbox (nothing can be sent, no AI plan is used), and drives your installed Chrome.
//   pnpm e2e            (stop any other `next dev` in apps/web first)
// It refuses to touch any database that is not local and named atlas_e2e.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const BASE = (process.env.E2E_DATABASE_URL || "postgres://postgres@localhost:5432/atlas_e2e");
if (!/@(localhost|127\.0\.0\.1)[:/].*\/atlas_e2e$/.test(BASE)) throw new Error("refusing: E2E_DATABASE_URL must be a local database named atlas_e2e");
const PORT = 3222, URL_ = `http://localhost:${PORT}`;
const data = mkdtempSync(join(tmpdir(), "atlas-e2e-"));
const env = { ...process.env, DATABASE_URL: BASE, ATLAS_ENABLE_SIMULATED_PROVIDERS: "1", ATLAS_DATA_DIR: data, ATLAS_STORAGE_DRIVER: "local", ATLAS_STORAGE_DIR: join(data, "storage"),
  ATLAS_APP_URL: URL_, ATLAS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), ATLAS_HOSTED: "", VERCEL: "" };

// A clean database every run.
const admin = BASE.replace(/\/atlas_e2e$/, "/postgres");
execFileSync("psql", [admin, "-qc", "drop database if exists atlas_e2e"], { stdio: "inherit" });
execFileSync("psql", [admin, "-qc", "create database atlas_e2e"], { stdio: "inherit" });
execFileSync("node", ["--import", "tsx", "src/db/migrate-cli.ts"], { cwd: "packages/core", env, stdio: "ignore" });

const procs = [
  spawn("npx", ["next", "dev", "-p", String(PORT)], { cwd: "apps/web", env, stdio: "ignore", detached: true }),
  spawn("node", ["--import", "tsx", "src/index.ts"], { cwd: "apps/worker", env, stdio: "ignore", detached: true }),
];
const stop = () => procs.forEach((p) => { try { process.kill(-p.pid); } catch { /* already gone */ } });
process.on("exit", stop);

let step = "";
let lastPage = null; // for the failure report
const say = (s) => { step = s; console.log(`· ${s}`); };
const ok = (cond, what) => { if (!cond) throw new Error(`FAILED at "${step}": ${what}`); };
/** Test data straight into the e2e database (fictional people and mail; the page under test reads it like real data). */
const q = (statement) => execFileSync("psql", [BASE, "-qAtc", statement]).toString().trim();
const ME = "you@simulated.test";
const WS = "select id from workspaces limit 1", ACCT = "select id from email_accounts limit 1";

async function main() {
  for (let i = 0; i < 90; i++) { try { if ((await fetch(`${URL_}/api/health`)).ok) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 1000)); }
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  lastPage = page;
  page.setDefaultTimeout(45_000);
  const main = page.locator("main");

  say("first run: create the owner");
  await page.goto(`${URL_}/setup`);
  await page.fill('input[name="name"]', "Test Owner");
  await page.fill('input[name="email"]', "owner@example.test");
  await page.fill('input[name="password"]', "e2e-only-password-1");
  await page.fill('input[name="confirm"]', "e2e-only-password-1");
  await page.click("form button");
  await page.waitForURL(/\/settings/);

  say("navigation has five places");
  const nav = await page.locator("aside nav a").allTextContents();
  ok(["Home", "Outreach", "Tasks", "Inbox", "Library", "Settings"].every((n, i) => nav[i]?.startsWith(n)), `nav was ${nav.join(", ")}`);

  say("turn on the test mailbox");
  await page.goto(`${URL_}/integrations`);
  await main.getByRole("button", { name: "Turn on" }).click();
  await main.getByText("you@simulated.test").first().waitFor();

  say("memory: a preference and a never-mention rule");
  await page.goto(`${URL_}/profile`);
  await main.locator('input[name="text"]').first().fill("keep emails under 150 words");
  await main.getByRole("button", { name: "Add", exact: true }).first().click();
  await main.getByText("keep emails under 150 words").first().waitFor();

  say("memory: pasted chat text becomes things to check, used only after Confirm");
  await main.locator('textarea[name="text"]').first().fill("You: im a sophomore in cs and i like my emails short. ChatGPT: noted! You: thanks, what is the weather");
  await main.getByRole("button", { name: "Find what to remember" }).click();
  for (let i = 0; i < 30 && !(await main.getByText("Sophomore studying computer science").count()); i++) { await page.waitForTimeout(1500); await page.reload(); }
  await main.getByText(/2 things to check/).first().waitFor();
  await main.getByRole("button", { name: "Confirm all" }).click();
  await main.getByText(/things to check/).first().waitFor({ state: "detached" });
  await main.getByText("Prefers short emails").first().waitFor(); // now listed under "How you like things"

  say("memory: pick a chat from a ChatGPT export file");
  const exportFile = JSON.stringify([
    { title: "Help with outreach", create_time: 1790000000, mapping: { a: { message: { author: { role: "user" }, create_time: 1, content: { parts: ["im a junior studying physics and i like blunt emails"] } } }, b: { message: { author: { role: "assistant" }, create_time: 2, content: { parts: ["Understood, I will keep that in mind."] } } }, c: { message: { author: { role: "system" }, create_time: 0, content: { parts: ["hidden system text that must not be listed"] } } } } },
    { title: "Empty one", create_time: 1790000001, mapping: {} },
  ]);
  await main.locator('input[type="file"][accept*="json"]').setInputFiles({ name: "conversations.json", mimeType: "application/json", buffer: Buffer.from(exportFile) });
  await main.getByText("Help with outreach").first().waitFor();
  ok((await main.getByText("Empty one").count()) === 0, "a chat with no text should not be offered");
  await main.locator("label", { hasText: "Help with outreach" }).locator("input").check();
  await main.getByRole("button", { name: /Read 1 selected/ }).click();
  await main.getByText(/Atlas is reading 1 chat/).first().waitFor();
  await main.locator('input[type="file"][accept*="json"]').setInputFiles({ name: "conversations.json", mimeType: "application/json", buffer: Buffer.from("{not json") });
  await main.getByText(/isn't valid JSON/).first().waitFor();

  say("Home: one rough sentence becomes a draft project");
  await page.goto(URL_);
  await main.getByRole("heading", { name: "What do you want to do?" }).waitFor();
  await main.locator("textarea").fill("email profs about robot grasping n be nice");
  await main.getByRole("button", { name: "Continue" }).click();
  // A few optional questions about what wasn't said; an answer is added to the request, a blank one adds nothing.
  const questions = main.getByRole("group", { name: "A few questions before Atlas starts" });
  await questions.waitFor();
  ok(await questions.getByText("What would you like from them?").isVisible(), "Atlas should ask what they want from these people");
  await questions.getByLabel("Which of your experiences should they hear about?").fill("the robot arm I built");
  await main.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
  const outreach = page.url().match(/projects\/([0-9a-f-]{36})/)[1];
  await main.getByText("You asked: email profs about robot grasping n be nice").first().waitFor();
  ok(q(`select brief from projects where id = '${outreach}'`).includes("Experience of mine worth mentioning: the robot arm I built."), "the answer should be part of the request");
  await main.getByText("Simulated reading of").first().waitFor(); // the worker read it and the page refreshed itself
  ok(await main.getByText("Not started").isVisible(), "a new project must not start by itself");

  say("start it; people and their emails appear in one list");
  await main.getByRole("button", { name: "Start", exact: true }).click();
  await main.getByRole("link", { name: /People and emails/ }).click();
  for (let i = 0; i < 45 && (await main.locator("table tbody tr").count()) < 2; i++) { await page.waitForTimeout(2000); await page.reload(); } // the list is a server page: reload to see new people
  ok((await main.locator("table tbody tr").count()) >= 2, "expected at least two people");

  say("open a person: why them, the email, and Approve");
  await main.locator("table tbody tr a").first().click();
  await main.getByText("Why this person").first().waitFor();
  await main.getByRole("button", { name: /^Approve( for later)?$/ }).click();
  await main.getByText("Ready to send").first().waitFor();

  say("a reminder date is kept on the person");
  await main.locator('input[name="remindOn"]').fill("2099-01-15");
  await main.locator('input[name="remindOn"]').locator("xpath=ancestor::form").getByRole("button", { name: "Save" }).click();
  await main.getByText("Saved").first().waitFor();
  await page.reload();
  ok((await main.locator('input[name="remindOn"]').inputValue()) === "2099-01-15", "the reminder date was not saved");

  say("edit another person's email: the change is shown and it needs approval again");
  const second = await main.locator("table tbody tr a").nth(1).getAttribute("href");
  await main.locator("table tbody tr a").nth(1).click();
  await page.waitForURL((u) => u.href.endsWith(second.split("?")[1]) || u.search.includes(new URLSearchParams(second.split("?")[1]).get("item")));
  await main.getByText(/Version history/).first().waitFor({ state: "detached" }).catch(() => {});
  await main.getByText("Why this person").first().waitFor();
  await main.getByLabel("Email body").fill("Dear Professor,\n\nI built a small robot arm and wrote its controller. Your grasping work is why I want to keep going. Do you take undergraduate researchers?\n\nThanks,\nTest Owner");
  await main.getByRole("button", { name: "Save changes" }).click();
  await main.getByText(/Version history · 2 versions/).first().waitFor();
  ok(await main.getByRole("button", { name: /^Approve( for later)?$/ }).isVisible(), "an edited email must need approval again");
  // Go back to the first version in one click: its text comes back as a new version, checked again, waiting for an OK.
  await main.locator("summary", { hasText: /Version history/ }).first().click();
  await main.locator("summary", { hasText: /^Version 1 ·/ }).first().click();
  await main.getByRole("button", { name: "Go back to this version" }).first().click();
  await main.getByText(/Version history · 3 versions/).first().waitFor();
  ok(!(await main.getByLabel("Email body").inputValue()).includes("I built a small robot arm"), "going back should bring the first version's text");
  ok(await main.getByRole("button", { name: /^Approve( for later)?$/ }).isVisible(), "a restored version must need approval again");
  // Attach a Library file from the editor: a new version that carries it and needs approval again.
  const up = await page.request.post(`${URL_}/api/upload`, { multipart: { file: { name: "e2e-portfolio.txt", mimeType: "text/plain", buffer: Buffer.from("A fictional portfolio for the e2e run.") } } });
  ok(up.ok(), `uploading a Library file should work (${up.status()})`);
  await page.reload();
  await main.locator("summary", { hasText: /^(Attach a file|Change attachments)$/ }).first().click();
  await main.getByRole("checkbox", { name: /e2e-portfolio/ }).check();
  await main.getByRole("button", { name: "Use these files" }).click();
  await main.getByText(/Version history · 4 versions/).first().waitFor();
  await main.getByRole("link", { name: /e2e-portfolio\.txt/ }).first().waitFor();
  ok(await main.getByRole("button", { name: /^Approve( for later)?$/ }).isVisible(), "changing the attachments must need approval again");

  say("reject a third email with a reason: Atlas asks before making it a rule");
  await main.locator("table tbody tr a").nth(2).click();
  await main.getByText(/Version history · 4 versions/).first().waitFor({ state: "detached" });
  await main.locator("summary", { hasText: /^Skip…$/ }).click();
  await main.locator('input[name="reason"]').fill("too formal and far too long");
  await main.getByRole("button", { name: "Skip this email", exact: true }).click();
  await main.locator("summary", { hasText: /^Skip…$/ }).waitFor({ state: "detached" }); // a skipped email can no longer be edited or skipped

  say("Ask Atlas sees the page and acts through the backend");
  await page.keyboard.press("Meta+j");
  const ask = page.getByRole("complementary", { name: "Ask Atlas" });
  await ask.getByText("this person and their email").first().waitFor();
  await ask.getByText("too formal and far too long").first().waitFor(); // the rejection reason, offered as a rule
  await ask.getByRole("button", { name: "Yes, do it" }).click();
  await ask.getByText("Saved. It applies to this project").first().waitFor();
  await ask.getByLabel("Message Atlas").fill("remember i like short follow-ups");
  await ask.getByLabel("Send").click();
  await ask.getByText("Saved to memory").first().waitFor();
  await ask.getByLabel("Message Atlas").fill("pause");
  await ask.getByLabel("Send").click();
  await ask.getByText("Paused. Nothing new is researched").first().waitFor();

  say("New chat starts afresh; the earlier one can be found by what was said");
  await ask.getByRole("button", { name: "New chat" }).click();
  await ask.getByText("Ask or tell me anything").first().waitFor();
  await ask.getByLabel("Earlier chats").click();
  await ask.getByLabel("Search earlier chats").fill("short follow-ups");
  await ask.locator("li", { hasText: /messages/ }).first().waitFor();
  await ask.getByLabel("Search earlier chats").fill("zebra");
  await ask.getByText("No earlier chat mentions that").first().waitFor();
  await ask.getByLabel("Search earlier chats").fill("");
  page.once("dialog", (d) => d.accept("My renamed chat"));
  await ask.getByLabel("Rename this chat").first().click();
  await ask.getByText("My renamed chat").first().waitFor();

  say("what it remembered is in Memory");
  await page.goto(`${URL_}/profile`);
  await main.getByText("i like short follow-ups").first().waitFor();

  say("Inbox holds the emails to approve");
  await page.goto(`${URL_}/approvals`);
  await main.getByRole("link", { name: /Emails to approve/ }).waitFor();
  ok((await main.locator("ul li a").count()) >= 1, "expected emails waiting in the queue");
  // The first email is shown without being in the address bar: Ask Atlas must still know what "this email" is.
  const panel = page.getByRole("complementary", { name: "Ask Atlas" });
  await page.waitForTimeout(1500); // the panel reopens by itself if it was open before the page load; give it that moment
  if (!(await panel.isVisible())) await page.keyboard.press("Meta+j");
  // F13: it names the exact email and version, not just "this email".
  await panel.getByText(/Looking at: .*(Email|Follow-up|Reply) to .+, version \d+/).first().waitFor();
  const lookingAt = await panel.getByText(/Looking at:/).first().textContent();
  const [, shownName, shownVersion] = lookingAt.match(/to (.+), version (\d+)/);
  ok((await main.innerText()).includes(shownName), `Ask Atlas names ${shownName}, who should be the email on screen`);
  ok(q(`select count(*) from email_drafts d left join contacts k on k.id = d.contact_id where coalesce(k.full_name, d.recipient_email_normalized) = '${shownName.replace(/'/g, "''")}' and d.current_version = ${Number(shownVersion)}`) !== "0", `the version Ask Atlas names (${shownVersion}) should be that email's current one`);
  // F13: what was typed and not sent is still there after closing and reopening.
  await panel.getByLabel("Message Atlas").fill("half a thought about this email");
  await panel.getByLabel("Close Ask Atlas").click();
  await page.keyboard.press("Meta+j");
  ok((await panel.getByLabel("Message Atlas").inputValue()) === "half a thought about this email", "unsent text should survive closing Ask Atlas");
  await panel.getByLabel("Message Atlas").fill("");
  await panel.getByLabel("Close Ask Atlas").click(); // leave the page clear for the next stage

  say("review keys: j moves to the next email, a approves only the version on screen, nothing is sent");
  const approvals = () => Number(q("select count(*) from email_approvals"));
  const outbox = () => Number(q("select count(*) from outbox_jobs"));
  const [a0, o0] = [approvals(), outbox()];
  const approveBtn = main.getByRole("button", { name: /^Approve( for later)?$/ });
  for (let i = 0; i < 6 && !(await approveBtn.isVisible()); i++) { await page.keyboard.press("j"); await page.waitForURL(/draft=/); await page.waitForTimeout(500); }
  ok(await approveBtn.isVisible(), "expected an email that can be approved");
  const shown = new URL(page.url()).searchParams.get("draft") ?? new URL(await main.locator("ul li a").first().getAttribute("href"), URL_).searchParams.get("draft");
  await page.keyboard.press("a");
  for (let i = 0; i < 30 && approvals() === a0; i++) await page.waitForTimeout(300); // then it moves on to the next email
  ok(approvals() === a0 + 1, "a should approve exactly one email");
  ok(q(`select v.version = d.current_version from email_approvals a join email_drafts d on d.id = a.draft_id join draft_versions v on v.id = a.draft_version_id order by a.created_at desc limit 1`) === "t", "the approval must be bound to the version on screen");
  ok(q(`select draft_id from email_approvals order by created_at desc limit 1`) === shown, "a approved a different email than the one shown");
  ok(outbox() === o0, "approving by key must not send");

  say("a research project: findings appear, and several can be marked at once");
  await page.goto(URL_);
  await main.locator("textarea").fill("what do small clinics say about appointment software");
  await main.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
  await main.getByText("Simulated reading of").first().waitFor();
  await main.getByRole("button", { name: "Start", exact: true }).click();
  await main.getByRole("link", { name: /Findings/ }).click();
  for (let i = 0; i < 45 && (await main.locator('input[name="ids"]').count()) < 2; i++) { await page.waitForTimeout(2000); await page.reload(); }
  ok((await main.locator('input[name="ids"]').count()) >= 2, "expected at least two findings");
  await main.locator('input[name="ids"]').nth(0).check();
  await main.locator('input[name="ids"]').nth(1).check();
  await main.getByRole("button", { name: "Mark ticked" }).click();
  await main.getByText("2 marked dismissed").first().waitFor();

  say("someone you know: one line on the person, and the intro ask waits for approval");
  q(`do $$ declare w uuid; a uuid; c uuid; t uuid; begin
    w := (${WS}); a := (${ACCT});
    insert into contacts (workspace_id, full_name, normalized_name) values (w, 'Kim Known', 'kim known') returning id into c;
    insert into contact_email_addresses (workspace_id, contact_id, email, email_normalized, verified) values (w, c, 'kim@example.edu', 'kim@example.edu', true);
    insert into email_threads (workspace_id, account_id, provider_thread_id, subject) values (w, a, 'e2e-kim', 'Lunch') returning id into t;
    insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, subject, body_text, sent_at)
      values (w, a, t, 'e2e-kim-1', 'outbound', '${ME}', array['kim@example.edu'], 'Lunch', 'Lunch next week?', now() - interval '30 days'),
             (w, a, t, 'e2e-kim-2', 'inbound', 'kim@example.edu', array['${ME}'], 'Re: Lunch', 'Sure, Tuesday works.', now() - interval '29 days');
  end $$`);
  await page.goto(`${URL_}/projects/${outreach}?tab=results`);
  await main.locator("table tbody tr a").first().click();
  await main.getByText(/emailed back and forth with/).first().waitFor();
  await main.getByText("Kim Known").first().waitFor();
  await main.getByRole("button", { name: "Write it" }).click();
  // The "Writing it" note can be gone before it is seen (the page refreshes when the job finishes), so the proof is the
  // draft itself, waiting in Emails to approve.
  await main.getByText(/Writing it/).first().waitFor({ timeout: 8000 }).catch(() => {});
  for (let i = 0; i < 30 && !(await page.getByText("Kim Known").count()); i++) { await page.waitForTimeout(1500); await page.goto(`${URL_}/approvals`); }
  ok((await main.getByText("Kim Known").count()) > 0, "the intro ask to Kim should wait in Emails to approve");

  say("they said yes: Home says so and the brief is in the conversation");
  const them = q(`select a.email from project_contacts pc join contact_email_addresses a on a.contact_id = pc.contact_id where pc.project_id = '${outreach}' order by a.email limit 1`);
  q(`do $$ declare w uuid; a uuid; t uuid; begin
    w := (${WS}); a := (${ACCT});
    insert into email_threads (workspace_id, account_id, provider_thread_id, subject) values (w, a, 'e2e-yes', 'Re: research') returning id into t;
    insert into thread_project_links (thread_id, project_id, source) values (t, '${outreach}', 'manual');
    insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, subject, body_text, sent_at, classification)
      values (w, a, t, 'e2e-yes-1', 'inbound', '${them}', array['${ME}'], 'Re: research', 'Happy to help. Let''s set up a call next week.', now(), 'meeting_invitation');
    insert into workflow_jobs (workspace_id, project_id, type, payload) values (w, '${outreach}', 'brief.prepare', jsonb_build_object('threadId', t));
  end $$`);
  for (let i = 0; i < 30 && !(await main.getByText(/said yes\. Your brief is ready/).count()); i++) { await page.waitForTimeout(1500); await page.goto(URL_); }
  await main.getByText(/said yes\. Your brief is ready/).first().click();
  await main.getByText("Your brief").first().waitFor();
  await main.getByText("Ask them").first().waitFor();
  // Ways to answer, by what they said: one click starts the message in Ask Atlas; nothing is sent until the person sends it.
  const ideas = main.getByRole("group", { name: "Ways to answer" });
  await ideas.getByRole("button", { name: "Say yes and offer a few times that work for me" }).click();
  const askBox = page.getByRole("complementary", { name: "Ask Atlas" }).getByLabel("Message Atlas");
  for (let i = 0; i < 20 && (await askBox.inputValue().catch(() => "")) === ""; i++) await page.waitForTimeout(200);
  ok((await askBox.inputValue()) === "Write a reply: say yes and offer a few times that work for me.", `the suggestion should start the message, got "${await askBox.inputValue()}"`);
  await askBox.fill("");
  await askBox.press("Escape"); // close the panel again so the next pages have their full width
  await page.getByRole("complementary", { name: "Ask Atlas" }).waitFor({ state: "detached" });

  say("Home: Needs you lists the emails and replies themselves, each opening that exact one");
  await page.goto(URL_);
  const needs = main.locator("h2", { hasText: "Needs you" }).locator("xpath=following-sibling::*[1]");
  const kimRow = needs.getByRole("link", { name: /Kim Known/ }).first();
  await kimRow.waitFor();
  const kimDraft = q(`select d.id from email_drafts d join contacts c on c.id = d.contact_id where c.full_name = 'Kim Known' order by d.created_at desc limit 1`);
  ok((await kimRow.getAttribute("href")) === `/approvals?draft=${kimDraft}`, "the email line should open that email");
  ok(await needs.getByRole("link", { name: /wrote back/ }).first().getAttribute("href").then((h) => /^\/inbox\?thread=/.test(h ?? "")), "a reply line should open its conversation");
  await kimRow.click();
  await page.waitForURL(/\/approvals\?draft=/);
  await main.getByText("Kim Known").first().waitFor();

  say("one person: every email with them in one list, newest last, each opening where it lives");
  const themId = q(`select contact_id from contact_email_addresses where email_normalized = '${them}' limit 1`);
  await page.goto(`${URL_}/projects/${outreach}?tab=results&item=${themId}`);
  await main.getByText("Your emails with them", { exact: true }).first().waitFor();
  const conv = main.locator("ol").last();
  await conv.getByText("Meeting invitation").first().waitFor();
  ok(await conv.getByRole("link", { name: "Re: research" }).first().getAttribute("href").then((h) => /\/inbox\?thread=/.test(h ?? "")), "a received email should open its conversation in Inbox");
  // F09: every paper Atlas found for them is listed, not only the first.
  q(`insert into research_items (workspace_id, project_id, contact_id, kind, title, url, verification_status)
    select p.workspace_id, p.id, '${themId}', 'publication', t, 'https://example.edu/' || n, 'verified' from projects p, (values ('E2E Second Paper', 1), ('E2E Third Paper', 2)) as x(t, n) where p.id = '${outreach}'`);
  await page.reload();
  await main.getByText(/Their work Atlas found/).first().waitFor();
  ok((await main.innerText()).includes("E2E Second Paper") && (await main.innerText()).includes("E2E Third Paper"), "a person's page should list every paper found for them");

  say("Inbox: opens on what needs you; Later takes a conversation out until a set day");
  q(`update email_messages set is_unread = true where provider_message_id = 'e2e-yes-1'`); // unread, and separately waiting for an answer
  await page.goto(`${URL_}/inbox`);
  const yes = main.locator("ul li a", { hasText: "Re: research" }).first();
  await yes.getByText("Needs your answer").waitFor(); // opened on Needs you, which holds it
  const unreadN = Number(q(`select count(distinct thread_id) from email_messages where direction = 'inbound' and is_unread and not is_draft`));
  const inboxNav = page.locator("aside nav a[href='/inbox']").first();
  ok(unreadN > 0 && (await inboxNav.innerText()).includes(`${unreadN} new`), `the sidebar should say ${unreadN} new (unread), apart from what needs you; it says "${await inboxNav.innerText()}"`);
  const yesThread = q(`select thread_id from email_messages where provider_message_id = 'e2e-yes-1'`);
  await page.goto(`${URL_}/inbox?filter=waiting&thread=${yesThread}`);
  await main.getByText("1 message · in the simulated mailbox").first().waitFor();
  await main.getByRole("button", { name: "Next week" }).click();
  await main.getByRole("button", { name: "Not done" }).waitFor(); // out of the list: the conversation now offers to come back
  await page.goto(`${URL_}/inbox?filter=waiting`);
  ok((await main.locator("ul li a", { hasText: "Re: research" }).count()) === 0, "a conversation put off until next week should leave Needs you");
  ok(q(`select count(*) from reminders where thread_id = '${yesThread}' and status = 'open'`) === "1", "Later should leave a reminder for that day");
  ok((await main.locator('select[name="filter"] option').allTextContents()).includes("Good news"), "the narrower lists should be one pick away");
  q(`update email_threads set done_at = null where id = '${yesThread}'; delete from reminders where thread_id = '${yesThread}'`); // back as it was, for later stages

  say("what gets answers: one card with plain counts, and its rule goes to Memory");
  q(`do $$ declare w uuid; a uuid; d uuid; t uuid; i int; e text; begin
    w := (${WS}); a := (${ACCT});
    for i in 1..12 loop
      e := 'ans' || i || '@uni.example';
      insert into email_drafts (workspace_id, project_id, kind, status, recipient_email_normalized) values (w, '${outreach}', 'initial', 'sent', e) returning id into d;
      insert into draft_versions (draft_id, version, to_email, subject, body_text, content_hash, validation, generated_by)
        values (d, 1, e, 'Question', repeat('word ', case when i <= 6 then 80 else 200 end), 'e2e-' || i, '{"passed": true, "checks": []}', 'ai');
      insert into sent_messages (workspace_id, project_id, draft_id, email_account_id, to_email_normalized, subject, provider_message_id, provider_thread_id, source, sent_at)
        values (w, '${outreach}', d, a, e, 'Question', 'e2e-s' || i, 'e2e-t' || i, 'atlas', now() - interval '10 days');
      if i in (1, 2, 3, 4, 7) then
        insert into email_threads (workspace_id, account_id, provider_thread_id, subject) values (w, a, 'e2e-t' || i, 'Question') returning id into t;
        insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, subject, body_text, sent_at, classification)
          values (w, a, t, 'e2e-r' || i, 'inbound', e, array['${ME}'], 'Re: Question', 'Thanks, happy to talk.', now() - interval '9 days', 'positive_response');
      end if;
    end loop;
  end $$`);
  await page.goto(URL_);
  await main.getByText("So far, your shorter emails got more answers.").first().waitFor();
  await main.getByText("Under 120 words: 4 of 6 answered. Longer: 1 of 6.").first().waitFor();
  await main.getByRole("button", { name: "Do this from now on" }).click();
  await main.getByText("So far, your shorter emails got more answers.").first().waitFor({ state: "detached" }); // taken: the card leaves
  await page.reload();
  ok((await main.getByText("So far, your shorter emails got more answers.").count()) === 0, "a suggestion already taken should not come back");
  await page.goto(`${URL_}/profile`);
  await main.getByText("Keep first emails under 120 words.").first().waitFor();

  say("Home box: a reminder goes to Ask Atlas, not into a new project, and shows on Home");
  const projectsBefore = Number(q(`select count(*) from projects`));
  const today = new Date().toISOString().slice(0, 10);
  await page.goto(URL_);
  await main.locator("textarea").fill(`remind me to call the landlord on ${today}`);
  await main.getByRole("button", { name: "Continue" }).click();
  const askPanel = page.getByRole("complementary", { name: "Ask Atlas" });
  await askPanel.getByText(/Saved\. It shows on Home/).first().waitFor({ timeout: 60000 });
  ok(Number(q(`select count(*) from projects`)) === projectsBefore, "a reminder must not make a project");
  await page.goto(URL_);
  await main.getByText("call the landlord").first().waitFor();
  await main.locator("li", { hasText: "call the landlord" }).getByRole("button", { name: "Done" }).click();
  await main.getByText("call the landlord").first().waitFor({ state: "detached" });

  say("Home box: a one-off email needs no project, is reviewed like any other, and goes out only on Send");
  const projectsNow = Number(q(`select count(*) from projects`));
  await page.goto(URL_);
  // Typed before the page is interactive, the text doesn't count yet: type again until Continue is ready.
  for (let i = 0; i < 20; i++) {
    await main.locator("textarea").fill("write a thank-you email to my ta sam.rivera@example.edu");
    if (await main.getByRole("button", { name: "Continue" }).isEnabled()) break;
    await page.waitForTimeout(250);
  }
  await main.getByRole("button", { name: "Continue" }).click();
  await main.getByLabel("What are you thanking them for, specifically?").fill("staying late to help with my lab report");
  await main.getByRole("button", { name: "Continue" }).click();
  const written = () => q(`select count(*) from assistant_actions where type = 'write_email' and status = 'done'`) !== "0";
  for (let i = 0; i < 120 && !written(); i++) await page.waitForTimeout(1000); // the worker may still be busy with the research project
  ok(written(), "Ask Atlas should write the one-off email");
  await askPanel.getByText(/Saved for your approval/).first().waitFor({ timeout: 30000 });
  ok(Number(q(`select count(*) from projects`)) === projectsNow, "a one-off email must not make a project");
  const oneOff = q(`select id from email_drafts where kind = 'direct' and project_id is null order by created_at desc limit 1`);
  ok(/^[0-9a-f-]{36}$/.test(oneOff), "expected a standalone email");
  ok(Number(q(`select count(*) from outbox_jobs where draft_id = '${oneOff}'`)) === 0, "writing it must not send it");
  await page.goto(`${URL_}/approvals?draft=${oneOff}`);
  await main.getByText("Email · No project").first().waitFor();
  await main.getByText("sam.rivera@example.edu").filter({ visible: true }).first().waitFor();
  page.once("dialog", (d) => d.accept());
  await main.getByRole("button", { name: "Send…" }).click();
  for (let i = 0; i < 60 && q(`select status from email_drafts where id = '${oneOff}'`) !== "sent"; i++) await page.waitForTimeout(500);
  ok(q(`select status from email_drafts where id = '${oneOff}'`) === "sent", "Send should send the one-off email (simulated mailbox)");
  ok(q(`select project_id is null from sent_messages where draft_id = '${oneOff}'`) === "t", "it should be recorded as sent, with no project");

  say("freshness: a change made elsewhere shows by itself, but never while you are typing, and in every tab");
  q(`update projects set last_activity_at = now() where id = '${outreach}'`); // first in the sidebar's short list
  await page.goto(URL_);
  const title = q(`select title from projects where id = '${outreach}'`);
  const sidebar = page.locator("aside");
  await sidebar.getByText(title).first().waitFor();
  const box = main.locator("textarea").first();
  await box.click();
  await box.pressSequentially("half-typed thought");
  const other = await page.context().newPage();
  await other.goto(URL_);
  q(`update projects set title = 'Renamed elsewhere', updated_at = now() where id = '${outreach}'`); // as the worker or another tab would
  await other.locator("aside").getByText("Renamed elsewhere").first().waitFor({ timeout: 20_000 }); // the other tab, without reloading
  await page.waitForTimeout(6000);
  ok(await sidebar.getByText(title).first().isVisible(), "the page should not re-render while the person is typing");
  ok((await box.inputValue()) === "half-typed thought", "typing must not be interrupted");
  await page.locator("h1, h2").first().click(); // leave the field
  await sidebar.getByText("Renamed elsewhere").first().waitFor({ timeout: 20_000 });
  ok((await box.inputValue()) === "half-typed thought", "what was typed should still be there after the page caught up");
  await other.close();
  q(`update projects set title = ${"'" + title.replace(/'/g, "''") + "'"}, updated_at = now() where id = '${outreach}'`);

  say("shell: Ask Atlas resizes and widens, Escape closes it and focus goes back; the sidebar narrows; New email needs no project");
  await page.goto(URL_);
  await page.evaluate(() => localStorage.setItem("atlas:ask", "0")); // start closed: an open panel reopens itself after the page loads
  await page.reload();
  const shellPanel = page.getByRole("complementary", { name: "Ask Atlas" });
  const sideBar = page.getByRole("complementary", { name: "Sidebar" });
  const width = async (l) => (await l.boundingBox()).width;
  await page.waitForTimeout(1000);
  ok((await shellPanel.count()) === 0, "Ask Atlas should stay closed when it was left closed");
  const projectsLink = sideBar.getByRole("link", { name: "Outreach", exact: true });
  await projectsLink.focus();
  await page.keyboard.press("Control+j");
  await shellPanel.waitFor();
  const w0 = await width(shellPanel);
  ok(Math.abs(w0 - 380) <= 2, `Ask Atlas should start at its usual width, was ${w0}`);
  const handle = shellPanel.getByRole("separator", { name: "Resize Ask Atlas" });
  const hb = await handle.boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + 300);
  await page.mouse.down();
  await page.mouse.move(hb.x - 140, hb.y + 300, { steps: 6 });
  await page.mouse.up();
  const w1 = await width(shellPanel);
  ok(w1 >= w0 + 120, `dragging the edge should widen Ask Atlas (${w0} -> ${w1})`);
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  const w2 = await width(shellPanel);
  ok(Math.abs(w1 - 40 - w2) <= 2, `the arrow keys should resize it too (${w1} -> ${w2})`);
  await shellPanel.getByRole("button", { name: "Make Ask Atlas wider" }).click();
  const w3 = await width(shellPanel);
  ok(w3 > w2 && w3 <= 1440 * 0.55 + 2, `Wider should widen it but leave the page room (${w3})`);
  ok(await width(main) >= 400, "the page beside a wide Ask Atlas should keep room");
  await shellPanel.getByRole("button", { name: "Make Ask Atlas narrower" }).click();
  await page.reload();
  await shellPanel.waitFor(); // it stays open, at the width it was left at
  ok(Math.abs((await width(shellPanel)) - w2) <= 2, "Ask Atlas should keep its width between visits");
  await shellPanel.getByRole("textbox", { name: "Message Atlas" }).press("Escape");
  await shellPanel.waitFor({ state: "detached" });
  await projectsLink.focus();
  await page.keyboard.press("Control+j");
  await shellPanel.getByRole("textbox", { name: "Message Atlas" }).waitFor();
  // The cursor moves in after the panel is drawn: wait for it (up to 3 s) instead of reading the same instant.
  ok(await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Message Atlas", null, { timeout: 3000 }).then(() => true, () => false), "opening Ask Atlas should put the cursor in its box");
  await shellPanel.getByRole("button", { name: "Earlier chats" }).or(shellPanel.getByRole("button", { name: "Make Ask Atlas wider" })).first().focus();
  await page.keyboard.press("Escape"); // anywhere in the panel, not only in the box
  await shellPanel.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Outreach");
  await sideBar.getByRole("button", { name: "New email" }).click();
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="Message Atlas"]')?.value === "Write an email to ");
  ok(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") === "Message Atlas"), "New email should leave the cursor at the end of the started message");
  await shellPanel.getByRole("button", { name: "Close Ask Atlas" }).click();
  await shellPanel.waitFor({ state: "detached" });
  await sideBar.getByRole("button", { name: "Make the sidebar narrow" }).click();
  ok((await width(sideBar)) <= 60, "the sidebar should narrow to icons");
  ok((await sideBar.getByRole("link", { name: "Outreach", exact: true }).count()) === 1, "icons keep their names for screen readers");
  await page.reload();
  ok((await width(sideBar)) <= 60, "the narrow sidebar should stay narrow between visits");
  await sideBar.getByRole("button", { name: "Show the full sidebar" }).click();
  ok((await width(sideBar)) >= 200, "the sidebar should widen again");
  await page.setViewportSize({ width: 900, height: 900 });
  await page.goto(`${URL_}/projects`);
  const before = await width(main);
  await page.keyboard.press("Control+j");
  await shellPanel.waitFor();
  ok(Math.abs((await width(main)) - before) <= 2, "on a narrow screen Ask Atlas should open over the page, not squeeze it");
  await page.keyboard.press("Escape");
  await shellPanel.waitFor({ state: "detached" });
  await page.setViewportSize({ width: 1440, height: 900 });

  say("send without asking is paused: no switch, and the setting stays off");
  ok(q(`select coalesce(email_config->>'auto_send', 'false') from projects where id = '${outreach}'`) === "false", "send without asking should be off");
  await page.goto(`${URL_}/projects/${outreach}?tab=instructions`);
  ok((await main.getByRole("checkbox", { name: "Send without asking" }).count()) === 0, "the send-without-asking switch should be gone while it is paused");

  say("accessibility: no axe violations on the main pages in light and dark; skip link; search keeps and returns focus; 200% zoom");
  const axeSrc = readFileSync("node_modules/axe-core/axe.min.js", "utf8");
  const pendingDraft = q(`select id from email_drafts where status = 'pending_approval' order by created_at limit 1`);
  const a11yPages = ["/", "/projects", `/projects/${outreach}`, `/projects/${outreach}?tab=people`, `/projects/${outreach}?tab=instructions`, "/inbox", `/approvals?draft=${pendingDraft}`, "/contacts", "/profile", "/settings", "/integrations", "/activity"];
  // A row that is still fading in reads as low contrast for a moment; check what the page looks like once it settles.
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["dark", "light"]) {
    await page.context().addCookies([{ name: "atlas_theme", value: theme, url: URL_ }]);
    for (const path of a11yPages) {
      await page.goto(URL_ + path);
      await page.addScriptTag({ content: axeSrc });
      const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } })).violations.map((x) => `${x.id} (${x.nodes[0]?.target.join(" ")})`));
      ok(v.length === 0, `${theme} ${path}: ${v.join("; ")}`);
    }
  }
  await page.emulateMedia({ reducedMotion: null });
  await page.context().addCookies([{ name: "atlas_theme", value: "dark", url: URL_ }]);
  await page.goto(URL_);
  await page.keyboard.press("Tab");
  ok(await page.evaluate(() => document.activeElement?.textContent === "Skip to content"), "the first Tab should reach Skip to content");
  await page.keyboard.press("Enter");
  ok(await page.evaluate(() => document.activeElement?.id === "main"), "Skip to content should move focus to the page");
  const searchBtn = page.getByRole("complementary", { name: "Sidebar" }).getByRole("button", { name: /Search/ });
  await searchBtn.focus();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search Atlas" });
  await dialog.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "combobox"); // the box takes focus when it opens
  await page.keyboard.press("Tab");
  ok(await page.evaluate(() => document.activeElement?.getAttribute("role") === "combobox"), "Tab should stay inside the search box");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.activeElement?.textContent?.includes("Search"));
  await page.setViewportSize({ width: 720, height: 450 }); // 1440 x 900 at 200% zoom
  for (const path of ["/", "/inbox", `/approvals?draft=${pendingDraft}`, `/projects/${outreach}`]) {
    await page.goto(URL_ + path);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(over <= 1, `${path} scrolls sideways by ${over}px at 200% zoom`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  say("phone and tablet: no sideways scrolling, bottom bar opens Ask Atlas");
  // 768 is the narrowest width with the sidebar: tables are tightest there.
  for (const [w, h] of [[768, 1024], [375, 812]]) {
    await page.setViewportSize({ width: w, height: h });
    for (const path of ["/", "/projects", "/inbox", "/approvals", "/contacts", "/files", "/profile", "/settings", "/projects/new"]) {
      await page.goto(URL_ + path);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      ok(over <= 1, `${path} scrolls sideways by ${over}px at ${w}px`);
    }
  }
  await page.goto(`${URL_}/inbox?filter=all`);
  for (const l of [main.getByRole("link", { name: "All", exact: true }), main.getByRole("link", { name: "Emails to approve" })]) {
    const h = (await l.boundingBox())?.height ?? 0;
    ok(h >= 44, `touch targets on a phone should be at least 44px tall, one was ${h}`);
  }
  await page.goto(URL_);
  const menuDialog = page.getByRole("dialog", { name: "Menu" });
  // A click that lands before the page is interactive does nothing: try again until the menu opens.
  for (let i = 0; i < 10 && !(await menuDialog.isVisible()); i++) {
    await page.locator("nav.fixed button", { hasText: "More" }).click();
    await menuDialog.waitFor({ timeout: 1500 }).catch(() => {});
  }
  await menuDialog.waitFor();
  await page.keyboard.press("Escape");
  await menuDialog.waitFor({ state: "detached" });
  ok(await page.evaluate(() => document.activeElement?.textContent?.trim() === "More"), "closing the phone menu should put focus back on More");
  await page.locator("nav.fixed button", { hasText: "Ask" }).click();
  await page.getByRole("complementary", { name: "Ask Atlas" }).getByText("Looking at: Everything in Atlas").first().waitFor();

  say("sign out ends the session");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(URL_);
  await page.locator('aside button[title="Sign out"]').click();
  await page.waitForURL(/\/login/);
  await page.goto(`${URL_}/profile`);
  await page.waitForURL(/\/login/);

  await browser.close();
  console.log("\nAll end-to-end checks passed.");
}

main().then(() => { stop(); process.exit(0); }, async (e) => {
  console.error(`\n${e.message}`);
  // What the page said when it failed: usually the error message the person would have seen.
  const text = await lastPage?.locator("main").innerText({ timeout: 3000 }).catch(() => "");
  if (text) console.error(`\nPage at failure (${lastPage.url()}):\n${text.slice(0, 1500)}`);
  stop(); process.exit(1);
});
