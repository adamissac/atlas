// Regression tests for the independent review of the second pass (PR #9).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { wantsStart } from "../src/domain/interpret";
import { memoryKey, remember, supersede } from "../src/domain/memory";
import { checkStatements } from "../src/domain/quality";
import { hasRepliedSince } from "../src/workflow/handlers";
import { freshDb } from "./helpers";

let sql: Sql;
let ws: string;

beforeAll(async () => {
  sql = await freshDb();
  ({ workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Owner" }));
});
afterAll(async () => {
  await sql?.end();
});

describe("facts in the email", () => {
  it("does not read times, dates and ranges in the ask as claims", () => {
    for (const t of ["I'd love 15-20 minutes of your time.", "Could we talk Tuesday at 3pm?", "I'm free Dec 12 or 12/15 at 10:30.", "I could do 2 to 3 hours a week."]) {
      expect(checkStatements(t, { aboutUser: [], sources: [] }).fail).toEqual([]);
    }
  });
  it("still catches a made-up number about the sender", () => {
    expect(checkStatements("I have a 3.9 GPA.", { aboutUser: ["GPA 3.6"], sources: [] }).fail).toHaveLength(1);
  });
});

describe("memory keys", () => {
  it("only the label or a first-person value names the thing", () => {
    expect(memoryKey("fact", "Graduate research assistant, Smith Lab", "Experience")).toBeNull();
    expect(memoryKey("fact", "School project: robot arm", "Projects")).toBeNull();
    expect(memoryKey("fact", "May 2027", "Graduation")).toBe("fact:graduation");
    expect(memoryKey("fact", "MIT", "School")).toBe("fact:school");
  });
  it("a new value replaces one saved before keys existed", async () => {
    const old = await remember(sql, ws, { kind: "fact", label: "GPA", text: "My GPA is 3.4", status: "confirmed" });
    await sql`update profile_facts set key = null where id = ${old}`; // as saved before migration 0014
    const fresh = await remember(sql, ws, { kind: "fact", label: "GPA", text: "My GPA is 3.7", status: "confirmed" });
    await supersede(sql, ws, fresh);
    const [o] = await sql`select enabled, superseded_by from profile_facts where id = ${old}`;
    expect(o).toMatchObject({ enabled: false, superseded_by: fresh });
  });
});

describe("start words", () => {
  it("'start-ups' is not a request to start", () => {
    expect(wantsStart("email 20 founders of climate companies and start-ups in boston")).toBe(false);
    expect(wantsStart("email founders and start ups")).toBe(false);
    expect(wantsStart("find 20 professors and start")).toBe(true);
    expect(wantsStart("find professors and start emailing them")).toBe(true);
  });
});

describe("replied since", () => {
  it("a Gmail reply from the dotted address counts as a reply", async () => {
    const [a] = await sql`insert into email_accounts (workspace_id, provider, email) values (${ws}, 'mock', 'me@example.com') returning id`;
    const [t] = await sql`insert into email_threads (workspace_id, account_id, provider_thread_id) values (${ws}, ${a.id}, 'new-thread') returning id`;
    await sql`insert into email_messages (workspace_id, account_id, thread_id, provider_message_id, direction, from_email, to_emails, sent_at)
      values (${ws}, ${a.id}, ${t.id}, 'r1', 'inbound', 'John.Smith@gmail.com', ${["me@example.com"]}, now())`;
    expect(await hasRepliedSince(sql, ws, "johnsmith@gmail.com", new Date(Date.now() - 3600_000))).toBe(true);
    expect(await hasRepliedSince(sql, ws, "john.smith+atlas@gmail.com", new Date(Date.now() - 3600_000))).toBe(true);
    expect(await hasRepliedSince(sql, ws, "someone.else@gmail.com", new Date(Date.now() - 3600_000))).toBe(false);
  });
});

describe("one reply per question", () => {
  it("the database keeps only the first reply to a message", async () => {
    const [q] = await sql`insert into agent_messages (workspace_id, role, content) values (${ws}, 'user', 'hi') returning id`;
    const insert = () => sql`insert into agent_messages (workspace_id, role, content, context) values (${ws}, 'agent', 'hello', ${sql.json({ reply_to: q.id })})
      on conflict ((context->>'reply_to')) where role = 'agent' and context ? 'reply_to' and created_at >= '2026-12-07' do nothing returning id`;
    expect(await insert()).toHaveLength(1);
    expect(await insert()).toHaveLength(0);
  });
});

describe("Codex tool guard", () => {
  it("lets Codex list its (switched-off) tool servers, and still stops everything else", async () => {
    const { harmlessLookup } = await import("../src/ai/codex");
    expect(harmlessLookup({ type: "mcp_tool_call", server: "codex", tool: "list_mcp_resources" })).toBe(true);
    expect(harmlessLookup({ type: "mcp_tool_call", server: "codex", tool: "list_mcp_resource_templates" })).toBe(true);
    expect(harmlessLookup({ type: "mcp_tool_call", server: "codex", tool: "read_mcp_resource" })).toBe(false);
    expect(harmlessLookup({ type: "mcp_tool_call", server: "github", tool: "list_mcp_resources" })).toBe(false);
    expect(harmlessLookup({ type: "command_execution" })).toBe(false);
    // The cheapest model by default, and the plan's own models are switched to the request that carries the web_search tool.
    const { CODEX_DEFAULT_MODEL, planModelCatalog } = await import("../src/ai/codex");
    expect(CODEX_DEFAULT_MODEL).toBe("gpt-6-luna"); // the cheapest listed model; the owner asked not to burn plan usage
    const { mkdtempSync, writeFileSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "catalog-"));
    const fakeBin = join(dir, "codex");
    const entry = (slug: string, extra: object) => ({ slug, supported_in_api: true, note: "has } and { and \\\" inside", ...extra });
    writeFileSync(fakeBin, Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(JSON.stringify({ models: [entry("gpt-6.2-sol", { tool_mode: "code_mode_only", use_responses_lite: true }), entry("gpt-5.5", {})] }, null, 2)), Buffer.from([0, 9, 9])]));
    const out = planModelCatalog(fakeBin, join(dir, "home"))!;
    const c = JSON.parse(readFileSync(out, "utf8"));
    expect(c.models.map((m: { slug: string }) => m.slug)).toEqual(["gpt-6.2-sol", "gpt-5.5"]);
    expect(c.models[0].tool_mode).toBeUndefined();
    expect(c.models[0].use_responses_lite).toBe(false);
    expect(c.models[0].note).toBe("has } and { and \\\" inside");
    expect(planModelCatalog(join(dir, "missing"), join(dir, "home"))).toBeUndefined();
    // B19: a catalog in a shape Atlas doesn't know is left as shipped, and the owner can switch the adjustment off.
    const odd = join(dir, "codex-odd");
    writeFileSync(odd, Buffer.from(JSON.stringify({ models: [{ name: "no-slug", tool_mode: "code_mode_only" }] }, null, 2)));
    expect(planModelCatalog(odd, join(dir, "home2"))).toBeUndefined();
    process.env.ATLAS_CODEX_CATALOG = "shipped";
    try { expect(planModelCatalog(fakeBin, join(dir, "home3"))).toBeUndefined(); } finally { delete process.env.ATLAS_CODEX_CATALOG; }
  });
});
