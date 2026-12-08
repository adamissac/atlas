import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserSession } from "../src/tasks/browser";
import { TaskSpecZ } from "../src/tasks/schemas";

let site: Server, other: Server, base: string, otherHits = 0;
const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));

beforeAll(async () => {
  other = createServer((_, res) => { otherHits++; res.end("secret"); });
  const otherPort = await listen(other);
  site = createServer((req, res) => {
    if (req.url === "/hop") { res.writeHead(302, { location: `http://localhost:${otherPort}/internal` }); return res.end(); }
    if (req.url === "/ok-hop") { res.writeHead(302, { location: "/landed" }); return res.end(); }
    if (req.url === "/file") { res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="invoice 7.pdf"' }); return res.end("%PDF-1.4 fictional"); }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<title>t</title><p>${req.url}</p><a href="/hop">Hop</a> <a href="/file">Get the file</a>`);
  });
  base = `http://127.0.0.1:${await listen(site)}`;
});
afterAll(() => { site.close(); other.close(); });

// The task may use 127.0.0.1 only; "localhost" stands for any other address a site could redirect to.
const spec = () => TaskSpecZ.parse({ goal: "Look", startUrl: `${base}/`, allowedDomains: ["127.0.0.1"], allowLoopback: true });

describe("tasks: the browser's own guards (real Chrome)", () => {
  it("a redirect to an address the task may not use is not followed: the other server gets no request", async () => {
    const s = await BrowserSession.open(spec());
    try {
      // A redirect that stays on the task's site works.
      expect((await s.execute({ action: "open_url", url: `${base}/ok-hop` })).urlAfter).toBe(`${base}/landed`);
      const r = await s.execute({ action: "open_url", url: `${base}/hop` });
      expect(r.ok).toBe(false);
      expect(otherHits).toBe(0);
      expect(s.events.filter((e) => e.kind === "blocked_request" && /redirect/.test(e.detail)).length).toBe(1);
    } finally { await s.close(); }
  }, 60_000);

  it("a file the site sends is kept as bytes with a safe name, not opened", async () => {
    const s = await BrowserSession.open(spec());
    try {
      await s.execute({ action: "open_url", url: `${base}/` });
      const obs = await s.observe({ screenshot: false });
      await s.execute({ action: "click", ref: obs.elements.find((e) => e.name === "Get the file")!.ref });
      const files = await s.takeDownloads();
      expect(files.map((f) => [f.name, f.bytes.toString()])).toEqual([["invoice 7.pdf", "%PDF-1.4 fictional"]]);
      expect(await s.takeDownloads()).toEqual([]);
    } finally { await s.close(); }
  }, 60_000);
});
