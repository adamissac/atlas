// Browser end-to-end check of the main paths, on fictional data. Runs the real web app and worker against a throwaway local
// database with the simulated AI and mailbox (nothing can be sent, no AI plan is used), and drives your installed Chrome.
//   pnpm e2e            (stop any other `next dev` in apps/web first)
// It refuses to touch any database that is not local and named atlas_e2e.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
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
const say = (s) => { step = s; console.log(`· ${s}`); };
const ok = (cond, what) => { if (!cond) throw new Error(`FAILED at "${step}": ${what}`); };

async function main() {
  for (let i = 0; i < 90; i++) { try { if ((await fetch(`${URL_}/api/health`)).ok) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 1000)); }
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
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
  ok(["Home", "Projects", "Inbox", "Library", "Settings"].every((n, i) => nav[i]?.startsWith(n)), `nav was ${nav.join(", ")}`);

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
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}/);
  await main.getByText("You asked: email profs about robot grasping n be nice").first().waitFor();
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
  await main.getByRole("button", { name: "Approve" }).click();
  await main.getByText("Ready to send").first().waitFor();

  say("a reminder date is kept on the person");
  await main.locator('input[name="remindOn"]').fill("2099-01-15");
  await main.locator('input[name="remindOn"]').locator("xpath=ancestor::form").getByRole("button", { name: "Save" }).click();
  await main.getByText("Saved").first().waitFor();
  await page.reload();
  ok((await main.locator('input[name="remindOn"]').inputValue()) === "2099-01-15", "the reminder date was not saved");

  say("edit another person's email: the change is shown and it needs approval again");
  await main.locator("table tbody tr a").nth(1).click();
  await page.waitForURL(/item=/);
  await main.getByText("Why this person").first().waitFor();
  await main.locator("summary", { hasText: /^Edit$/ }).click();
  await main.locator('textarea[name="body"]').fill("Dear Professor,\n\nI built a small robot arm and wrote its controller. Your grasping work is why I want to keep going. Do you take undergraduate researchers?\n\nThanks,\nTest Owner");
  await main.getByRole("button", { name: "Save changes" }).click();
  await main.getByText(/What changed from version 1/).first().waitFor();
  ok(await main.getByRole("button", { name: "Approve" }).isVisible(), "an edited email must need approval again");

  say("reject a third email with a reason: Atlas asks before making it a rule");
  await main.locator("table tbody tr a").nth(2).click();
  await main.getByText(/What changed from version 1/).first().waitFor({ state: "detached" });
  await main.locator("summary", { hasText: /^Reject$/ }).click();
  await main.locator('input[name="reason"]').fill("too formal and far too long");
  await main.getByRole("button", { name: "Reject", exact: true }).click();
  await main.locator("summary", { hasText: /^Reject$/ }).waitFor({ state: "detached" }); // a rejected email can no longer be edited or rejected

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
  await panel.getByText("this email").first().waitFor();
  await panel.getByLabel("Close Ask Atlas").click(); // leave the page clear for the next stage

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

  say("phone: no sideways scrolling, bottom bar opens Ask Atlas");
  await page.setViewportSize({ width: 375, height: 812 });
  for (const path of ["/", "/projects", "/inbox", "/approvals", "/contacts", "/files", "/profile", "/settings", "/projects/new"]) {
    await page.goto(URL_ + path);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(over <= 1, `${path} scrolls sideways by ${over}px at 375px`);
  }
  await page.goto(URL_);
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

main().then(() => { stop(); process.exit(0); }, (e) => { console.error(`\n${e.message}`); stop(); process.exit(1); });
