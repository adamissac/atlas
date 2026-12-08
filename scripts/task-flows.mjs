// F18: the main tasks, done for real in a running local Atlas (normally `pnpm demo`, fictional data), counting every
// click and keypress that a person makes. Typing text is counted separately. It changes demo data (it edits, approves,
// sends to the simulated mailbox, which cannot send): never point it at a real workspace.
//   node scripts/task-flows.mjs            (writes the table to stdout)
//   Optional: FLOWS_URL (default http://localhost:3244), FLOWS_EMAIL, FLOWS_PASSWORD, FLOWS_PROJECT (default .demo-project).
import { chromium } from "playwright-core";
import { existsSync, readFileSync } from "node:fs";

const BASE = (process.env.FLOWS_URL || "http://localhost:3244").replace(/\/$/, "");
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE)) throw new Error("Task flows change data: run them against a local demo only.");
const PROJECT = process.env.FLOWS_PROJECT || (existsSync(".demo-project") ? readFileSync(".demo-project", "utf8").trim() : "");
const exe = process.env.FLOWS_CHROME || "/opt/pw-browsers/chromium";
const browser = await chromium.launch({ executablePath: existsSync(exe) ? exe : undefined });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.setDefaultTimeout(30_000);
page.on("dialog", (d) => { n.clicks++; void d.accept(); }); // a confirmation is one more click
await page.goto(`${BASE}/login`);
await page.fill('input[name="email"]', process.env.FLOWS_EMAIL || "owner@example.test");
await page.fill('input[name="password"]', process.env.FLOWS_PASSWORD || "demo-only-password-1");
await page.click("form button[type=submit]");
await page.waitForURL((u) => !u.pathname.startsWith("/login"));
const main = page.locator("main");

const n = { clicks: 0, keys: 0, typed: 0 };
const click = async (loc) => { n.clicks++; await loc.first().click(); };
const press = async (key) => { n.keys++; await page.keyboard.press(key); };
const type = async (loc, text) => { n.typed++; await loc.first().fill(text); };
const rows = [];
async function flow(name, start, steps, done) {
  Object.assign(n, { clicks: 0, keys: 0, typed: 0 });
  await page.goto(BASE + start);
  try {
    await steps();
    await done();
    rows.push([name, start, n.clicks, n.keys, n.typed, "done"]);
  } catch (e) {
    rows.push([name, start, n.clicks, n.keys, n.typed, `did not finish: ${String(e.message).split("\n")[0].slice(0, 80)}`]);
  }
}

let edited = "/";
await flow("Change an email's wording, then approve it for later", "/", async () => {
  await click(main.locator("ul li a", { hasText: /Review/ }));
  const body = main.getByLabel("Email body");
  await type(body, `${await body.inputValue()}\n\nP.S. A fictional extra line.`);
  await click(main.getByRole("button", { name: "Save changes" }));
  await main.getByText(/Version history · \d+ versions/).first().waitFor();
  edited = page.url().replace(BASE, "");
  await click(main.getByRole("button", { name: /^Approve( for later)?$/ }));
}, () => Promise.race([main.getByText("Approved", { exact: true }).first().waitFor(), page.waitForURL((u) => u.href !== BASE + edited)])); // after Approve the next email opens

let versions = 0;
await flow("Go back to the earlier version of that email (already open)", edited, async () => {
  versions = Number((await main.getByText(/Version history · \d+ versions/).first().textContent()).match(/(\d+) versions/)[1]);
  await click(main.locator("summary", { hasText: /Version history/ }));
  await click(main.locator("summary", { hasText: /^Version 1 ·/ }));
  await click(main.getByRole("button", { name: "Go back to this version" }));
}, () => main.getByText(new RegExp(`Version history · ${versions + 1} versions`)).first().waitFor());

await flow("Ask Atlas to rewrite an email", "/", async () => {
  await click(main.locator("ul li a", { hasText: /Review/ }));
  await type(main.getByLabel("Ask for changes"), "shorter, keep the question about their paper");
  await click(main.getByRole("button", { name: "Ask", exact: true }));
}, () => main.getByText(/Rewriting|rewriting/).first().waitFor());

await flow("Change what files an email carries", "/", async () => {
  await click(main.locator("ul li a", { hasText: /Review/ }));
  await click(main.locator("summary", { hasText: /^(Attach a file|Change attachments)$/ }));
  await click(main.getByRole("checkbox"));
  await click(main.getByRole("button", { name: "Use these files" }));
}, () => main.getByText(/Saved as version|No change|No attachments now/).first().waitFor());

await flow("Open a reply that waits on you", "/", async () => {
  await click(main.locator("ul li a", { hasText: /Answer|Reply|Read/ }));
  await main.locator("h1, h2").first().waitFor();
}, () => main.getByText(/Meeting invitation|wrote|Reply/i).first().waitFor());

if (PROJECT) {
  await flow("See everything about one person in a project", "/", async () => {
    await click(page.locator(`aside a[href="/projects/${PROJECT}"]`));
    await click(main.getByRole("link", { name: /People and emails/ }));
    await click(main.locator("table tbody tr a"));
  }, () => main.getByText("Your emails with them", { exact: true }).first().waitFor());
}

await flow("Ask Atlas about the email on screen", "/approvals", async () => {
  await page.waitForTimeout(1500); // the panel reopens by itself if it was left open
  if (!(await page.getByRole("complementary", { name: "Ask Atlas" }).isVisible())) await press("Meta+j");
  await type(page.getByLabel("Message Atlas"), "why this person?");
  await press("Enter");
}, () => page.getByRole("complementary", { name: "Ask Atlas" }).getByText("why this person?").first().waitFor());

await flow("Start a project from one sentence", "/", async () => {
  await type(main.getByRole("textbox").first(), "find 3 fictional robotics labs and email them about summer research");
  await click(main.getByRole("button", { name: "Continue" })); // Enter adds a line in this box
  // A few optional questions may follow: left blank here, one more Continue.
  if (await main.getByRole("group", { name: "A few questions before Atlas starts" }).isVisible().catch(() => false)) await click(main.getByRole("button", { name: "Continue" }));
  // Atlas may open the project itself, or ask first in Ask Atlas: then the person says yes.
  const ask = page.getByRole("complementary", { name: "Ask Atlas" });
  const yes = ask.getByRole("button", { name: "Yes, do it" });
  await Promise.race([page.waitForURL(/\/projects\/[0-9a-f-]{36}/, { timeout: 60_000 }), yes.first().waitFor({ timeout: 60_000 })]);
  if (!/\/projects\/[0-9a-f-]{36}/.test(page.url())) await click(yes);
}, async () => {
  if (/\/projects\/[0-9a-f-]{36}/.test(page.url())) return;
  await page.getByRole("complementary", { name: "Ask Atlas" }).getByRole("link", { name: "Open" }).first().waitFor({ timeout: 60_000 });
});

await flow("Read the first email that needs you and send it", "/", async () => {
  await click(main.locator("ul li a", { hasText: /Review/ }));
  await click(main.getByRole("button", { name: "Send…" }));
}, () => main.getByText(/Sending|Sent|queued/i).first().waitFor());

await browser.close();
console.log("| Task | Starts at | Clicks | Keys | Text typed | Result |\n|---|---|---|---|---|---|");
for (const r of rows) console.log(`| ${r[0]} | \`${r[1]}\` | ${r[2]} | ${r[3]} | ${r[4]} | ${r[5]} |`);
