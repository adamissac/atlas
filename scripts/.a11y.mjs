import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
const axe = readFileSync("node_modules/axe-core/axe.min.js", "utf8");
const U = "http://localhost:3223";
for (let i = 0; i < 90; i++) { try { if ((await fetch(U + "/api/health")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 1000)); }
const b = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
await p.goto(U + "/login");
const pages = [["login", "/login"]];
const seen = {};
async function audit(name) {
  await p.addScriptTag({ content: axe });
  const r = await p.evaluate(async () => (await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } })).violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, n: v.nodes.length, ex: v.nodes.slice(0, 3).map((x) => x.target.join(" ") + " :: " + (x.failureSummary || "").split("\n").slice(1, 2).join("").slice(0, 140)) })));
  for (const v of r) { const k = v.id; (seen[k] ??= { help: v.help, impact: v.impact, where: [] }).where.push(name + " (" + v.n + "): " + v.ex.join(" | ")); }
}
await audit("login");
await p.fill('input[name="email"]', "owner@example.test");
await p.fill('input[name="password"]', "e2e-only-password-1");
await p.click("form button");
await p.waitForURL((u) => !u.pathname.startsWith("/login"));
await p.evaluate(() => localStorage.setItem("atlas:ask", "0"));
const list = [["home", "/"], ["projects", "/projects"], ["project", "/projects/057b7cfb-f7d3-42eb-b3ce-565a22982da6"], ["people", "/projects/057b7cfb-f7d3-42eb-b3ce-565a22982da6?tab=people"], ["person", "/projects/057b7cfb-f7d3-42eb-b3ce-565a22982da6?tab=people&contact=0a2f3e6d-0195-4350-80ed-2d520e2e10e1"], ["instructions", "/projects/057b7cfb-f7d3-42eb-b3ce-565a22982da6?tab=instructions"], ["new", "/projects/new"], ["inbox", "/inbox"], ["approve", "/approvals?draft=513bb4fd-9b89-42e9-bad1-1729812a8257"], ["contacts", "/contacts"], ["files", "/files"], ["memory", "/profile"], ["settings", "/settings"], ["connections", "/integrations"], ["history", "/activity"]];
for (const theme of ["dark", "light"]) {
  await ctx.addCookies([{ name: "atlas_theme", value: theme, url: U }]);
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    await p.setViewportSize({ width: w, height: h });
    for (const [n, path] of list) { await p.goto(U + path); await p.waitForTimeout(800); await audit(theme + "/" + w + "/" + n); }
  }
}
await p.setViewportSize({ width: 1440, height: 900 });
await p.goto(U + "/"); await p.keyboard.press("Control+j"); await p.waitForTimeout(1500); await audit("ask-open");
await p.keyboard.press("Escape"); await p.keyboard.press("Control+k"); await p.waitForTimeout(800); await audit("palette-open");
console.log("audited", Object.keys(seen).length, "violation types");
for (const [k, v] of Object.entries(seen)) { console.log("\n##", k, "[" + v.impact + "]", v.help, "— on", v.where.length, "page-views"); for (const w of v.where.slice(0, 4)) console.log("  ", w.slice(0, 400)); }
await b.close();
