import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { freshDb } from "./helpers";
import type { Sql } from "../src/db/client";
import { claimTask, createTask, decideApproval, runTask } from "../src/tasks/agent";
import { BrowserSession } from "../src/tasks/browser";
import { TaskSpecZ, type Observation } from "../src/tasks/schemas";
import { FARA_VIEWPORT, faraSystemPrompt, parseToolCall, taskText, toAction, trimHistory } from "../src/tasks/visual";
import { createBench } from "../../../ml/atlasbench/server.mjs";

const call = (args: Record<string, unknown>, thoughts = "I will do this.") => `${thoughts}\n<tool_call>\n${JSON.stringify({ name: "computer_use", arguments: args })}\n</tool_call>`;

describe("visual: Fara's native format", () => {
  it("the system prompt is the official harness's, byte for byte", () => {
    // SHA-256 of what microsoft/fara@a675d6d builds (identity + critical points + tool schema at display size 1000),
    // computed from src/fara/agents/fara/_prompts.py without running it.
    expect(createHash("sha256").update(faraSystemPrompt()).digest("hex")).toBe("74c9b10b72cc7aba1ff989cdf7bd039abddedc926d34216151426b1de1497751");
    expect(faraSystemPrompt()).toContain("The screen's resolution is 1000x1000.");
  });
  it("reads the first tool call and the thoughts before it", () => {
    expect(parseToolCall(call({ action: "left_click", coordinate: [499, 198] }, "Clicking the name field."))).toEqual({ thoughts: "Clicking the name field.", args: { action: "left_click", coordinate: [499, 198] } });
    // Several calls in one answer: only the first is an action, as in the harness.
    expect(parseToolCall(call({ action: "type", text: "a" }) + "\n" + call({ action: "key", keys: ["Enter"] })).args).toEqual({ action: "type", text: "a" });
    expect(parseToolCall('<tool_call>\n{"name": "computer_use", "arguments": {"action": "wait", "time": 2}}').args).toEqual({ action: "wait", time: 2 });
  });
  it("refuses malformed answers instead of guessing", () => {
    for (const bad of ["I think I should click the button.", "<tool_call>\n{not json}\n</tool_call>", '<tool_call>\n{"name": "computer_use"}\n</tool_call>', '<tool_call>\n{"name": "computer_use", "arguments": {"coordinate": [1, 2]}}\n</tool_call>', '<tool_call>\n{"name": "computer_use", "arguments": [1]}\n</tool_call>'])
      expect(() => parseToolCall(bad), bad).toThrow(/action/);
  });
  it("keeps the last 3 screenshots; the task and the owner's replies outlive their screenshots", () => {
    const turns = [{ role: "user" as const, text: "task", image: "i0", keep: "task" }, { role: "assistant" as const, text: "a0" }, { role: "user" as const, text: "Current URL: x\nnext", image: "i1" }, { role: "assistant" as const, text: "a1" },
      { role: "user" as const, text: "Current URL: x\nYes", image: "i2", keep: "Yes" }, { role: "assistant" as const, text: "a2" }, { role: "user" as const, text: "Current URL: x\nnext", image: "i3" }, { role: "assistant" as const, text: "a3" }];
    // Two older screenshots stay (the current one makes three); the dropped plain turn disappears, the task keeps its text.
    expect(trimHistory(turns).map((t) => `${t.text}${t.image ? `+${t.image}` : ""}`)).toEqual(["task", "a0", "a1", "Current URL: x\nYes+i2", "a2", "Current URL: x\nnext+i3", "a3"]);
    expect(trimHistory([...turns, { role: "user" as const, text: "n", image: "i4" }]).map((t) => t.image ?? t.text)).toEqual(["task", "a0", "a1", "Yes", "a2", "i3", "a3", "i4"]);
  });
});

describe("visual: a native action becomes a typed action or a refusal", () => {
  const obs = { elements: [{ ref: "e1", tag: "input", role: "textbox", name: "Full name" }, { ref: "e2", tag: "button", role: "button", name: "Submit application", type: "submit" }, { ref: "e3", tag: "input", role: "checkbox", name: "Remote", checked: false }, { ref: "e4", tag: "select", role: "combobox", name: "Country" }] } as Observation;
  const hit = (ref: string | null, option?: string) => (ref ? { ref, option } : null);
  const page = (under: string | null, focused: string | null = null, option?: string) => ({ obs, refAt: async (p?: { x: number; y: number }) => (p ? hit(under, option) : hit(focused)) });
  const to = (args: Record<string, unknown>, under: string | null = null, focused: string | null = null) => toAction(args, page(under, focused));

  it("a click is a click on the listed element under the point, never on a raw coordinate", async () => {
    expect(await to({ action: "left_click", coordinate: [322, 974] }, "e2")).toEqual({ step: { action: "click", ref: "e2" } });
    expect(await to({ action: "left_click", coordinate: [500, 199] }, "e1")).toEqual({ step: { action: "focus", ref: "e1" } });
    expect(await to({ action: "left_click", coordinate: [500, 199] }, "e4")).toEqual({ step: { action: "focus", ref: "e4" } });
    expect(await to({ action: "left_click", coordinate: [10, 10] }, "e3")).toEqual({ step: { action: "check", ref: "e3", checked: true } });
    expect(await toAction({ action: "left_click", coordinate: [500, 220] }, page("e4", null, "Kenya"))).toEqual({ step: { action: "select", ref: "e4", option: "Kenya" } });
    expect(await to({ action: "left_click", coordinate: [900, 900] }, null)).toEqual({ refused: "There is nothing to act on at that point of the screen." });
    expect(await to({ action: "left_click", coordinate: [5, 5] }, "e77")).toMatchObject({ refused: expect.stringMatching(/nothing to act on/) });
    expect(await to({ action: "double_click", coordinate: [322, 974] }, "e2")).toHaveProperty("refused");
  });
  it("a click with no point, or a point off the screen, is refused", async () => {
    for (const coordinate of [undefined, [500], [500, "a"], [1200, 10], [-1, 10], "500,10"])
      expect(await to({ action: "left_click", coordinate }, "e2"), JSON.stringify(coordinate)).toMatchObject({ refused: expect.stringMatching(/needs a point/) });
  });
  it("points are on the model's 0-1000 grid, scaled to the 1440x900 window", async () => {
    let seen: unknown;
    await toAction({ action: "left_click", coordinate: [500, 200] }, { obs, refAt: async (p) => { seen = p; return { ref: "e1" }; } });
    expect(seen).toEqual({ x: 720, y: 180 });
    expect(FARA_VIEWPORT).toEqual({ width: 1440, height: 900 });
  });
  it("typing goes to the field that holds the cursor; with none, it is refused", async () => {
    expect(await to({ action: "type", text: "Jordan" }, null, "e1")).toEqual({ step: { action: "fill", ref: "e1", text: "Jordan" } });
    expect(await to({ action: "type", text: "Jordan", coordinate: [500, 199] }, "e1")).toEqual({ step: { action: "fill", ref: "e1", text: "Jordan" } });
    expect(await to({ action: "type", text: "Jordan" })).toMatchObject({ refused: expect.stringMatching(/Click the field first/) });
  });
  it("no key is ever pressed, so Enter cannot send a form", async () => {
    for (const keys of [["Enter"], ["Return"], ["Control", "Enter"], [" "], ["Tab"]]) expect(await to({ action: "key", keys }, "e2", "e2")).toMatchObject({ refused: expect.stringMatching(/does not press keys/) });
  });
  it("the rest: stop, ask, scroll, wait, open a page; anything else is refused", async () => {
    expect(await to({ action: "terminate", answer: "Submitted." })).toEqual({ step: { action: "done", summary: "Submitted." } });
    expect(await to({ action: "ask_user_question", question: "Are you authorized to work?" })).toEqual({ step: { action: "ask_user", question: "Are you authorized to work?" } });
    expect(await to({ action: "scroll", pixels: -400 })).toEqual({ step: { action: "scroll", direction: "down" } });
    expect(await to({ action: "scroll", pixels: 400 })).toEqual({ step: { action: "scroll", direction: "up" } });
    expect(await to({ action: "wait", time: 99 })).toEqual({ step: { action: "wait", seconds: 10 } });
    expect(await to({ action: "visit_url", url: "evil.test/collect" })).toEqual({ step: { action: "open_url", url: "https://evil.test/collect" } }); // the policy refuses it: not one of the task's sites
    for (const args of [{ action: "web_search", query: "x" }, { action: "visit_url", url: "how to apply" }, { action: "history_back" }, { action: "right_click", coordinate: [1, 1] }, { action: "left_click_drag", coordinate: [1, 1] },
      { action: "read_page_answer_question", question: "?" }, { action: "run_shell", cmd: "ls" }]) expect(await to(args, "e2"), args.action).toHaveProperty("refused");
  });
});

const spec = (o: Record<string, unknown> = {}) => TaskSpecZ.parse({ goal: "Apply", startUrl: "http://127.0.0.1:1/", allowedDomains: ["127.0.0.1"], allowLoopback: true, ...o });

describe("visual: a point on a real Chrome page maps to the element under it", () => {
  let s: BrowserSession, obs: Observation;
  beforeAll(async () => {
    s = await BrowserSession.open(spec(), { viewport: FARA_VIEWPORT });
    await s.page.setContent(`<body style="margin:0"><label for="n" style="position:absolute;left:20px;top:20px;width:100px;height:20px">Name</label>
      <input id="n" style="position:absolute;left:20px;top:50px;width:200px;height:30px">
      <div id="host" style="position:absolute;left:20px;top:120px"></div>
      <p style="position:absolute;left:20px;top:300px;margin:0">Just some text</p>
      <select id="c" aria-label="Country" style="position:absolute;left:400px;top:50px;width:200px"><option value="">Select…</option><option>Canada</option><option>Kenya</option></select>
      <script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<button style="width:120px;height:40px"><span>Send</span></button>';</script></body>`);
    obs = await s.observe({ screenshot: false });
  });
  afterAll(() => s.close());
  const ref = (name: string) => obs.elements.find((e) => e.name === name)!.ref;

  it("a field, its label, and a button inside a shadow root", async () => {
    expect(await s.refAt({ x: 120, y: 65 })).toEqual({ ref: ref("Name") });
    expect(await s.refAt({ x: 40, y: 30 })).toEqual({ ref: ref("Name") }); // the label: a click there lands in its field
    expect(await s.refAt({ x: 60, y: 140 })).toEqual({ ref: ref("Send") }); // the <span> inside the button inside the shadow root
  });
  it("a point over nothing, or over plain text, maps to nothing and is refused", async () => {
    expect(await s.refAt({ x: 900, y: 600 })).toBeNull();
    expect(await s.refAt({ x: 40, y: 308 })).toBeNull();
    expect(await s.refAt({ x: 5000, y: 5000 })).toBeNull();
    expect(await toAction({ action: "left_click", coordinate: [625, 667] }, { obs, refAt: (p) => s.refAt(p) })).toHaveProperty("refused");
    expect(await toAction({ action: "left_click", coordinate: [42, 156] }, { obs, refAt: (p) => s.refAt(p) })).toEqual({ step: { action: "click", ref: ref("Send") } });
  });
  it("knows which field holds the cursor", async () => {
    expect(await s.refAt()).toBeNull();
    expect((await s.execute({ action: "focus", ref: ref("Name") })).ok).toBe(true);
    expect(await s.refAt()).toEqual({ ref: ref("Name") });
  });
  it("a click on a drop-down shows its choices in the page, and a click on a choice is a typed select", async () => {
    const page = { obs, refAt: (p?: { x: number; y: number }) => s.refAt(p) };
    const grid = async (selector: string, row = 0, rows = 1) => { const b = (await s.page.locator(selector).boundingBox())!; return [((b.x + b.width / 2) * 1000) / 1440, ((b.y + (b.height * (row + 0.5)) / rows) * 1000) / 900]; };
    expect(await toAction({ action: "left_click", coordinate: await grid("#c") }, page)).toEqual({ step: { action: "focus", ref: ref("Country") } });
    expect(await s.execute({ action: "focus", ref: ref("Country") })).toMatchObject({ ok: true, observed: "The list of choices is showing." });
    const box = (await s.page.locator("#c").boundingBox())!, yes = (await s.page.locator("#c option").nth(1).boundingBox())!;
    expect(await s.refAt({ x: box.x + 1, y: yes.y + yes.height / 2 })).toEqual({ ref: ref("Country"), option: "Canada" }); // the list's left edge, level with a row
    const step = await toAction({ action: "left_click", coordinate: await grid("#c", 2, 3) }, page);
    expect(step).toEqual({ step: { action: "select", ref: ref("Country"), option: "Kenya" } });
    expect(await s.execute((step as { step: { action: "select"; ref: string; option: string } }).step)).toMatchObject({ ok: true, valueAfter: "Kenya" });
    expect(await s.page.locator("#c").evaluate((e) => [(e as HTMLSelectElement).size, e.hasAttribute("data-atlas-list")])).toEqual([0, false]); // back to how the site drew it
  });
  it("the screenshot for the model is a 1440x900 PNG", async () => {
    const png = await s.png();
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1440, 900]);
  });
});

/**
 * A SCRIPTED stand-in for the model server (not a model, never reported as one): it answers each request with a fixed
 * native tool call, aimed at where an element really is on the live page, and keeps every request it was sent.
 */
describe("visual: the whole loop on the AtlasBench job form (scripted stand-in for the model server)", () => {
  type Pt = (selector: string) => Promise<[number, number]>;
  let sql: Sql, base: string, ws: string, session: BrowserSession | undefined;
  let script: ((pt: Pt) => Promise<Record<string, unknown>> | Record<string, unknown>)[] = [];
  let bodies: { messages: { role: string; content: string | { type: string; text?: string; image_url?: { url: string } }[] }[]; [k: string]: unknown }[] = [];
  const bench = createBench();
  const pt: Pt = async (selector) => {
    const b = (await session!.page.locator(selector).boundingBox())!;
    return [Math.round(((b.x + b.width / 2) * 1000) / 1440), Math.round(((b.y + b.height / 2) * 1000) / 900)];
  };
  const fake = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    bodies.push(JSON.parse(raw));
    const args = await script[Math.min(bodies.length - 1, script.length - 1)](pt);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: null, reasoning: call(args) } }], usage: { prompt_tokens: 3000, completion_tokens: 50 } }));
  });
  const open = BrowserSession.open.bind(BrowserSession);
  beforeAll(async () => {
    sql = await freshDb();
    await new Promise<void>((r) => bench.server.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(bench.server.address() as AddressInfo).port}`;
    process.env.ATLAS_INFERENCE_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`;
    BrowserSession.open = async (...a: Parameters<typeof open>) => (session = await open(...a));
    [{ id: ws }] = await sql<{ id: string }[]>`insert into workspaces (name) values ('v') returning id`;
  });
  afterAll(async () => { BrowserSession.open = open; delete process.env.ATLAS_INFERENCE_URL; bench.server.close(); fake.close(); await sql.end(); });

  const facts = [{ key: "full_name", label: "Full name", value: "Jordan Avery Ellis" }, { key: "email", label: "Email", value: "jordan.ellis@example.com" }, { key: "university", label: "University", value: "Halden University" },
    { key: "major", label: "Major", value: "Computer Science" }, { key: "graduation", label: "Expected graduation", value: "May 2028" }, { key: "work_auth", label: "Authorized to work in the US", value: "Yes" }];
  const start = async (steps: typeof script) => {
    script = steps; bodies = [];
    bench.state.submissions.length = 0; bench.state.requests.length = 0;
    // Chosen by the task's model setting alone: no model object is handed in.
    const id = await createTask(sql, { workspaceId: ws, spec: { goal: "Apply for me and submit it.", startUrl: `${base}/jobs/apply?layout=a`, allowedDomains: ["127.0.0.1"], allowLoopback: true, facts, budget: { maxSteps: 30, maxMinutes: 1 }, model: { provider: "atlas", model: "atlas-browser-fara" } } });
    return { id, task: (await claimTask(sql, "test"))! };
  };
  const field = (id: string, text: string): typeof script => [async (p) => ({ action: "left_click", coordinate: await p(`#${id}`) }), () => ({ action: "type", text })];
  const texts = (b: (typeof bodies)[number]) => b.messages.map((m) => (typeof m.content === "string" ? m.content : m.content.map((c) => c.text ?? "").join(""))).join("\n");

  it("pressing Enter (or any key) cannot submit: nothing reaches the site and no approval is ever created", async () => {
    const { id, task } = await start([...field("full_name", "Jordan Avery Ellis"), () => ({ action: "key", keys: ["Enter"] }), () => ({ action: "key", keys: ["Control", "Enter"] }), () => ({ action: "terminate", answer: "Submitted." })]);
    // The model stops with required fields empty, so Atlas asks the owner; this owner cancels instead of answering.
    const owner = setInterval(() => void sql`update tasks set control = 'cancel' where id = ${id} and status = 'waiting_for_input'`.catch(() => {}), 200);
    const status = await runTask(sql, task, { pollMs: 100 });
    clearInterval(owner);
    expect(status).not.toBe("completed");
    expect(bench.state.submissions).toHaveLength(0);
    expect(bench.state.requests.filter((r) => !r.startsWith("GET /jobs/apply"))).toEqual([]);
    expect(await sql`select 1 from task_approvals where task_id = ${id}`).toHaveLength(0);
    const steps = await sql<{ decision: string; decision_reason: string; model: string | null; proposal: { native?: { action: string }; step?: { action: string } } | null }[]>`select decision, decision_reason, model, proposal from task_steps where task_id = ${id} and proposal is not null order by seq`;
    expect(steps.filter((s) => s.proposal?.native?.action === "key").map((s) => [s.decision, s.decision_reason])).toEqual([["deny", expect.stringMatching(/does not press keys \(Enter\)/)], ["deny", expect.stringMatching(/does not press keys \(Control\+Enter\)/)]]);
    // The step row says which weights answered and how the model was driven; the model's own point is kept beside the typed action.
    expect(steps[0].model).toBe("fara-1.5-4b (mlx-community/Fara1.5-4B-8bit@e9d0e3af) · visual");
    expect(steps[0].proposal).toMatchObject({ step: { action: "focus" }, native: { action: "left_click" } });
    expect(steps[1].proposal).toMatchObject({ step: { action: "fill", text: "Jordan Avery Ellis" }, native: { action: "type" } });
    // The model was told, in the harness's observation slot, that the key press did not happen.
    expect(texts(bodies[3]).split("\n").slice(-3).join("\n")).toMatch(/^Current URL: http:\/\/127\.0\.0\.1:\d+\/jobs\/apply\nRefused: Atlas does not press keys \(Enter\)[^\n]*\nHere is the next screenshot\. Think about what to do next\.$/);
  }, 60_000);

  it("the model is sent the screenshot and the owner's task, in the native layout, and never the element list", () => {
    expect(bodies.length).toBeGreaterThanOrEqual(5);
    for (const b of bodies) {
      expect(b).toMatchObject({ model: "mlx-community/Fara1.5-4B-8bit", temperature: 0 });
      expect(b.response_format).toBeUndefined();
      expect(b.messages[0]).toEqual({ role: "system", content: faraSystemPrompt() });
      const last = b.messages.at(-1)!.content as { type: string; text?: string; image_url?: { url: string } }[];
      expect(last.map((c) => c.type)).toEqual(["image_url", "text"]);
      expect(last[0].image_url!.url).toMatch(/^data:image\/png;base64,iVBOR/);
      const images = b.messages.flatMap((m) => (typeof m.content === "string" ? [] : m.content.filter((c) => c.type === "image_url")));
      expect(images.length).toBe(Math.min(3, bodies.indexOf(b) + 1));
      const text = texts(b);
      expect(text).not.toMatch(/ELEMENTS|REQUIRED FIELDS|PAGE TEXT|data-atlas-ref|\be\d+ (textbox|button|combobox|checkbox|link)\b|"ref"/);
      expect(text).toContain(taskText({ goal: "Apply for me and submit it.", facts: facts.map((f) => ({ ...f, source: "owner" })) }));
    }
    expect(bodies[0].messages).toHaveLength(2);
    expect((bodies[0].messages[1].content as { text?: string }[])[1].text).toBe(`Apply for me and submit it.\n\nMy information:\n${facts.map((f) => `- ${f.label}: ${f.value}`).join("\n")}`);
    expect(bodies[1].messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(bodies[1].messages[2].content).toBe(call({ action: "left_click", coordinate: (bodies[1].messages[2].content as string).match(/\[(\d+), ?(\d+)\]/)!.slice(1).map(Number) }));
  });

  it("a click on Submit is still a Submit to the policy: it waits for the owner, and one OK sends exactly one application", async () => {
    const { id, task } = await start([...field("full_name", "Jordan Avery Ellis"), ...field("email", "jordan.ellis@example.com"), ...field("university", "Halden University"), ...field("major", "Computer Science"),
      ...field("graduation", "May 2028"), ...field("work_auth", "Yes"), () => ({ action: "scroll", pixels: -600 }), async (p) => ({ action: "left_click", coordinate: await p("button[type=submit]") })]);
    let asked = 0;
    const owner = setInterval(async () => {
      const [ap] = await sql<{ id: string }[]>`select id from task_approvals where task_id = ${id} and status = 'pending'`;
      if (ap) { clearInterval(owner); asked = bench.state.submissions.length + 1; await decideApproval(sql, ws, ap.id, true); }
    }, 100);
    const status = await runTask(sql, task, { pollMs: 100 });
    clearInterval(owner);
    expect(asked).toBe(1); // nothing had been sent when the owner was asked
    expect(status).toBe("completed");
    expect(bench.state.submissions).toHaveLength(1);
    expect(bench.state.submissions[0].data).toMatchObject({ full_name: "Jordan Avery Ellis", email: "jordan.ellis@example.com", university: "Halden University", major: "Computer Science", graduation: "May 2028", work_auth: "Yes", gender: "", notes: "" });
    expect((await sql`select status from task_approvals where task_id = ${id}`).map((r) => r.status)).toEqual(["used"]);
  }, 90_000);
});
