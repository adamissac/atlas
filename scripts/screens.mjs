// Screenshots of every main screen of a running local Atlas (normally `pnpm demo`), for design review and before/after
// comparisons. Read-only: it signs in and opens pages; it clicks nothing that changes data.
//   SCREENS_OUT=/path/to/dir node scripts/screens.mjs
//   Optional: SCREENS_URL (default http://localhost:3244), SCREENS_PROJECT (project id; default from .demo-project),
//             SCREENS_WIDTHS (default "1440,1024,390"), SCREENS_THEMES (default "dark,light").
import { chromium } from "playwright-core";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const BASE = (process.env.SCREENS_URL || "http://localhost:3244").replace(/\/$/, "");
const OUT = process.env.SCREENS_OUT || "screens";
const PROJECT = process.env.SCREENS_PROJECT || (existsSync(".demo-project") ? readFileSync(".demo-project", "utf8").trim() : "");
const WIDTHS = (process.env.SCREENS_WIDTHS || "1440,1024,390").split(",").map(Number);
const THEMES = (process.env.SCREENS_THEMES || "dark,light").split(",");
mkdirSync(OUT, { recursive: true });

const exe = process.env.SCREENS_CHROME || "/opt/pw-browsers/chromium";
const browser = await chromium.launch({ executablePath: existsSync(exe) ? exe : undefined });
const report = [];
for (const theme of THEMES) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme, deviceScaleFactor: 1 });
  await ctx.addCookies([{ name: "atlas_theme", value: theme, url: BASE }]); // Atlas keeps the chosen theme in a cookie
  const page = await ctx.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${BASE}/login`);
  await page.fill('input[name="email"]', process.env.SCREENS_EMAIL || "owner@example.test");
  await page.fill('input[name="password"]', process.env.SCREENS_PASSWORD || "demo-only-password-1");
  await page.click("form button[type=submit]");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
  const screens = [
    ["home", "/"],
    ["projects", "/projects"],
    ...(PROJECT ? [["project-overview", `/projects/${PROJECT}`], ["project-people", `/projects/${PROJECT}?tab=results`], ["project-instructions", `/projects/${PROJECT}?tab=instructions`]] : []),
    ["review", "/approvals"],
    ["inbox", "/inbox"],
    ["library", "/contacts"],
    ["settings", "/settings"],
  ];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    for (const [name, path] of screens) {
      const t0 = Date.now();
      await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" }).catch(() => {});
      await page.waitForTimeout(400);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const file = join(OUT, `${name}-${width}-${theme}.png`);
      await page.screenshot({ path: file, fullPage: true });
      report.push(`${name} ${width} ${theme}: ${Date.now() - t0}ms${over > 1 ? `, scrolls sideways by ${over}px` : ""}`);
    }
    if (width === 1440) {
      // Ask Atlas open on the review screen: the panel next to an email.
      await page.goto(`${BASE}/approvals`, { waitUntil: "networkidle" }).catch(() => {});
      const panel = page.getByRole("complementary", { name: "Ask Atlas" });
      if (!(await panel.isVisible().catch(() => false))) await page.keyboard.press("Meta+j");
      await panel.waitFor({ timeout: 5000 }).catch(() => {});
      await page.screenshot({ path: join(OUT, `review-with-ask-${width}-${theme}.png`), fullPage: false });
      await panel.getByLabel("Close Ask Atlas").click().catch(() => {});
    }
  }
  if (errors.length) report.push(`console errors (${theme}): ${[...new Set(errors)].slice(0, 5).join(" | ")}`);
  await ctx.close();
}
await browser.close();
console.log(report.join("\n"));
