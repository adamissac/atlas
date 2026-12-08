import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearPageCache, verifyPublication } from "../src/research/verify";
import { validateDraftContent } from "../src/domain/drafts";

// B05: a paper on a page that names the person is not necessarily theirs. A lab's publication list names its head at the
// top, over papers written by others in the lab.
const pages: Record<string, string> = {
  "https://example.org/abs/1": `<html><h1>Tidal Grippers: Holding On in Surf</h1><div class="authors">Avery Quinn, Jordan Vale, Sam Ortiz</div><p>We study grippers.</p></html>`,
  "https://example.org/lab": `<html><h1>Vale Lab: Publications</h1><p>Professor Jordan Vale leads the lab.</p>${"<p>About the lab and its many projects in marine robotics.</p>".repeat(30)}<ul><li><b>Kelp Sensors at Depth</b>, Riley Park and Morgan Chu, 2025</li></ul></html>`,
  "https://example.org/other": `<html><h1>Kelp Sensors at Depth</h1><div>Riley Park, Morgan Chu</div></html>`,
};

let realFetch: typeof fetch;
let proxy: string | undefined;
beforeEach(() => {
  realFetch = globalThis.fetch;
  proxy = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = "http://proxy.invalid:1";
  globalThis.fetch = (async (u: string | URL) => new Response(pages[String(u)] ?? "", { status: pages[String(u)] ? 200 : 404, headers: { "content-type": "text/html" } })) as typeof fetch;
  clearPageCache();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (proxy === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = proxy;
  clearPageCache();
});

describe("whose work a paper is", () => {
  it("their name with the title: their own paper", async () => {
    const r = await verifyPublication({ title: "Tidal Grippers: Holding On in Surf", url: "https://example.org/abs/1" }, "Jordan Vale");
    expect(r).toMatchObject({ status: "verified" });
    expect(r.labOnly).toBeUndefined();
  });
  it("their name only in the lab page's heading: their lab's work, not verified as theirs", async () => {
    const r = await verifyPublication({ title: "Kelp Sensors at Depth", url: "https://example.org/lab" }, "Jordan Vale");
    expect(r).toMatchObject({ status: "partially_verified", labOnly: true });
    expect(r.detail).toMatch(/lab's work/);
  });
  it("their name nowhere: just not confirmed", async () => {
    const r = await verifyPublication({ title: "Kelp Sensors at Depth", url: "https://example.org/other" }, "Jordan Vale");
    expect(r).toMatchObject({ status: "partially_verified" });
    expect(r.labOnly).toBeUndefined();
  });
});

describe("an email that calls the lab's paper theirs", () => {
  const base = { to: "vale@example.edu", subject: "A question about grippers", verifiedEmails: ["vale@example.edu"], requiredAttachmentCount: 0, attachedCount: 0,
    attachmentProblems: [], referenceTitles: [], kind: "initial" as const, labTitles: ["Kelp Sensors at Depth"] };
  it("warns on 'your paper', and not on 'your lab's paper'", () => {
    const bad = validateDraftContent({ ...base, body: "Dear Professor Vale,\n\nI read your paper Kelp Sensors at Depth and had a question about drift." });
    expect(bad.checks.find((c) => c.name === "Whose work")).toMatchObject({ status: "warn" });
    for (const body of ["Dear Professor Vale,\n\nI read your lab's paper Kelp Sensors at Depth and had a question.", "Dear Professor Vale,\n\nKelp Sensors at Depth, from your group, raised a question for me.", "Dear Professor Vale,\n\nI have a question about drift in kelp sensors."]) {
      expect(validateDraftContent({ ...base, body }).checks.find((c) => c.name === "Whose work"), body).toBeUndefined();
    }
  });
});
