// Signed-in smoke test of Atlas's six places: Home, Projects, Inbox, Library, Settings and Ask Atlas.
// It signs in like a person, opens each place, and fails on a server error, an error screen, a "waiting for a
// database update" screen, a page without its heading, or an error in the browser console.
//
//   SMOKE_URL=https://… SMOKE_EMAIL=… SMOKE_PASSWORD=… node scripts/smoke.mjs
//   Optional: SMOKE_BYPASS (Vercel protection-bypass secret for a protected preview),
//             SMOKE_ASK=1 (also send one message to Ask Atlas and wait for the answer: only for a test database
//             with the simulated AI, never for real data).
// It only reads, unless SMOKE_ASK=1.
import { chromium } from "playwright-core";

const BASE = (process.env.SMOKE_URL || "").replace(/\/$/, "");
const EMAIL = process.env.SMOKE_EMAIL, PASSWORD = process.env.SMOKE_PASSWORD;
if (!BASE || !EMAIL || !PASSWORD) throw new Error("Set SMOKE_URL, SMOKE_EMAIL and SMOKE_PASSWORD");

const executablePath = process.env.SMOKE_CHROME || (process.env.CI ? undefined : "/opt/pw-browsers/chromium");
let failures = 0;
const results = [];
const check = (name, cond, detail = "") => { results.push(`${cond ? "✓" : "✗"} ${name}${!cond && detail ? `: ${detail}` : ""}`); if (!cond) failures++; };

const PLACES = [
  { name: "Home", path: "/", expect: /Since you were here|Needs you|Good (morning|afternoon|evening)|Home|Start a project/i },
  { name: "Projects", path: "/projects", expect: /Projects/ },
  { name: "Inbox", path: "/inbox", expect: /Inbox/ },
  { name: "Library", path: "/contacts", expect: /Library|People|Contacts/ },
  { name: "Settings", path: "/settings", expect: /Settings/ },
];
const BAD = /Application error|Internal Server Error|This page couldn.t load|waiting for a database update|Something went wrong/i;

const browser = await chromium.launch({ executablePath: executablePath && (await import("node:fs")).existsSync(executablePath) ? executablePath : undefined, channel: process.env.SMOKE_CHANNEL });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: process.env.SMOKE_BYPASS ? { "x-vercel-protection-bypass": process.env.SMOKE_BYPASS, "x-vercel-set-bypass-cookie": "true" } : {} });
const page = await ctx.newPage();
page.setDefaultTimeout(30_000);
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource.*(404|401)/i.test(m.text())) consoleErrors.push(m.text()); });
const serverErrors = [];
page.on("response", (r) => { if (r.status() >= 500 && r.url().startsWith(BASE)) serverErrors.push(`${r.status()} ${new URL(r.url()).pathname}`); });

try {
  const health = await (await ctx.request.get(`${BASE}/api/health`)).json().catch(() => ({}));
  check("health: database up and current", health.database === "up" && health.schema === "current", JSON.stringify(health));
  // The same loaders the pages use, on this deployment's data, rolled back afterwards: catches data the test account doesn't have.
  const deep = await (await ctx.request.get(`${BASE}/api/health?deep=1`)).json().catch(() => ({}));
  const places = deep.places ?? {};
  for (const k of ["home", "projects", "inbox", "library", "settings", "ask_atlas"]) check(`data for ${k}`, places[k] === "ok", String(places[k]));
  if (places.mail) console.log(`mail: ${JSON.stringify(places.mail)}`);

  await page.goto(`${BASE}/login`);
  await page.fill('input[name="email"]', EMAIL);
  await page.fill('input[name="password"]', PASSWORD);
  await page.click("form button[type=submit]");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 }).catch(() => {});
  check("sign in", !new URL(page.url()).pathname.startsWith("/login"), "still on the sign-in page (wrong email or password?)");

  for (const p of PLACES) {
    const before = serverErrors.length;
    const res = await page.goto(`${BASE}${p.path}`, { waitUntil: "networkidle" }).catch((e) => ({ status: () => 0, err: e }));
    const text = (await page.locator("body").innerText().catch(() => "")) || "";
    const heading = await page.locator("main h1, main h2").first().innerText().catch(() => "");
    const ok = res.status() === 200 && !BAD.test(text) && p.expect.test(`${heading}\n${text}`) && serverErrors.length === before;
    check(p.name, ok, `status ${res.status()}, heading "${heading}", ${BAD.exec(text)?.[0] ?? ""} ${serverErrors.slice(before).join(", ")}`.trim());
  }

  // Mail: Inbox says plainly whether the mailbox is connected and when it was last checked, and opens to show the checks.
  await page.goto(`${BASE}/inbox`, { waitUntil: "networkidle" });
  const mailLine = page.locator("main").getByText(/^(Gmail|Simulated mailbox) (connected|needs you to sign in again|couldn.t be checked)$/).first().locator("xpath=../..");
  const mailText = await mailLine.innerText().catch(() => "");
  check("Inbox shows the mail status", /(connected|sign in again|couldn.t be checked)/.test(mailText), mailText || "no mail line (is a mailbox connected?)");
  if (mailText) console.log(`mail line: ${mailText.split("\n")[0]}`);

  // Ask Atlas: opens on every page; with SMOKE_ASK=1 it also answers.
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  const panel = page.locator('aside[aria-label="Ask Atlas"]');
  if (!(await panel.count())) await page.getByRole("button", { name: /Ask Atlas/ }).first().click();
  await panel.waitFor().catch(() => {});
  const box = panel.getByRole("textbox", { name: "Message Atlas" });
  check("Ask Atlas opens", await box.isVisible().catch(() => false));
  if (process.env.SMOKE_ASK === "1") {
    await box.fill("What should I do next?");
    await panel.getByRole("button", { name: "Send" }).click();
    let answered = false;
    for (let i = 0; i < 40 && !answered; i++) {
      await page.waitForTimeout(1500);
      const t = await panel.innerText();
      const after = t.slice(t.indexOf("What should I do next?") + "What should I do next?".length).replace(/^\s*Working…[^\n]*/, "").trim();
      answered = after.length > 0 && !/^(Thinking|Working|…|\.\.\.)/i.test(after); // any reply below the question
    }
    check("Ask Atlas answers", answered, (await panel.innerText()).slice(-300));
    const worked = panel.getByText(/^Worked( for \d+(s|m \d+s))?$/).first();
    await worked.waitFor({ timeout: 20_000 }).catch(() => {});
    check("Ask Atlas shows what it did (Worked for …)", await worked.isVisible().catch(() => false), (await panel.innerText()).slice(-300));

    // The chat does the work: one request starts a project, its steps show in the chat, then the emails it wrote, each with Send.
    await box.fill("new project: find robotics professors and email them about research");
    await panel.getByRole("button", { name: "Send" }).click();
    const started = panel.getByText(/^Started “/).first();
    await started.waitFor({ timeout: 60_000 }).catch(() => {});
    check("Ask Atlas starts a project from one message", await started.isVisible().catch(() => false), (await panel.innerText()).slice(-300));
    const send = panel.getByRole("button", { name: "Send…", exact: true }).first(); // an email's own Send (the message box's is "Send")
    await send.waitFor({ timeout: 180_000 }).catch(() => {});
    check("its emails show up in the chat with Send", await send.isVisible().catch(() => false), (await panel.innerText()).slice(-400));
    if (process.env.SMOKE_SHOT) await panel.screenshot({ path: process.env.SMOKE_SHOT }).catch(() => {});
    check("the chat shows the project's steps and counts", /web search/.test(await panel.innerText()), (await panel.innerText()).slice(-300));
    if (await send.isVisible().catch(() => false)) {
      page.once("dialog", (d) => d.accept());
      await send.click();
      const going = panel.getByText(/Sending…/).first();
      await going.waitFor({ timeout: 20_000 }).catch(() => {});
      check("Send in the chat sends that email (through the outbox)", await going.isVisible().catch(() => false) || /sent/.test(await panel.innerText()), (await panel.innerText()).slice(-300));
    }
  }
  check("no browser console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
} catch (e) {
  check("smoke run", false, e.message);
} finally {
  await browser.close();
}
console.log(results.join("\n"));
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
