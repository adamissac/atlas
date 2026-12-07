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
    // The plan's models only get web search when the provider says it supports standalone search; no refused model is forced.
    const { CHATGPT_PLAN_PROVIDER, CODEX_DEFAULT_MODEL } = await import("../src/ai/codex");
    expect(CHATGPT_PLAN_PROVIDER.model_providers.openai_chatgpt_plan.supports_standalone_web_search).toBe(true);
    expect(CODEX_DEFAULT_MODEL).toBeUndefined();
  });
});
