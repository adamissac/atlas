import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { createDraft, type Validation } from "../src/domain/drafts";
import { createProject, getProject, updateProject } from "../src/domain/projects";
import { connectSimulatedAccount } from "../src/email/accounts";
import { autoSendIfOn } from "../src/workflow/autosend";
import { freshDb } from "./helpers";

let sql: Sql;
let ws: string;
let user: string;
let account: string;
const at = new Date().toISOString();
const clean: Validation = { passed: true, checks: [{ name: "Length", status: "pass", detail: "ok" }], validated_at: at };
const warned: Validation = { passed: true, checks: [{ name: "Tone", status: "warn", detail: "flattery" }], validated_at: at };

let k = 0;
async function draft(project: string, validation: Validation, kind: "initial" | "follow_up" | "reply" | "intro" = "initial") {
  const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: project, contactId: null, kind, to: `person${++k}@uni.example`, subject: "Question", body: "A short note. ".repeat(10), attachments: [], validation, generatedBy: "ai" });
  return draftId;
}
const status = async (id: string) => (await sql`select status from email_drafts where id = ${id}`)[0].status as string;
const project = (auto: boolean, limit = 10) =>
  createProject(sql, ws, user, { title: `P${Math.random()}`, objective: "x", master_prompt: "x", email_config: { account_id: account, auto_send: auto, daily_send_limit: limit } as never, execution_config: { provider: "simulated" } as never });

beforeAll(async () => {
  sql = await freshDb();
  ({ workspaceId: ws, userId: user } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Test Student" }));
  account = await connectSimulatedAccount(sql, ws, "me@simulated.test");
});
afterAll(async () => sql?.end());

describe("send without asking", () => {
  it("is off by default: the email waits", async () => {
    const p = await createProject(sql, ws, user, { title: "Default", objective: "x", master_prompt: "x", email_config: { account_id: account } as never, execution_config: { provider: "simulated" } as never });
    expect((await getProject(sql, ws, p)).email_config.auto_send).toBe(false);
    const id = await draft(p, clean);
    expect(await autoSendIfOn(sql, ws, id)).toBe("off");
    expect(await status(id)).toBe("pending_approval");
  });

  it("when on, a clean email is approved for that exact version and queued through the outbox", async () => {
    const p = await project(true);
    const id = await draft(p, clean);
    expect(await autoSendIfOn(sql, ws, id)).toBe("sent");
    expect(await status(id)).toBe("queued");
    const [a] = await sql`select a.approved_by, a.content_hash = v.content_hash as same from email_approvals a join draft_versions v on v.id = a.draft_version_id where a.draft_id = ${id}`;
    expect([a.approved_by, a.same]).toEqual([user, true]);
    expect((await sql`select 1 from outbox_jobs where draft_id = ${id} and action = 'send'`).length).toBe(1);
    expect((await sql`select 1 from audit_logs where entity_id = ${id} and action = 'draft.auto_approved'`).length).toBe(1);
    expect(await autoSendIfOn(sql, ws, id)).toBe("off"); // already on its way: nothing twice
  });

  it("anything with a warning still waits, and says why", async () => {
    const p = await project(true);
    const id = await draft(p, warned);
    expect(await autoSendIfOn(sql, ws, id)).toBe("waiting");
    expect(await status(id)).toBe("pending_approval");
    const [e] = await sql`select message from agent_events where type = 'draft.auto_send_skipped' order by created_at desc limit 1`;
    expect(e.message).toContain("tone needs a look");
  });

  it("never sends a reply, and follow-ups and intro asks go like first emails", async () => {
    const p = await project(true);
    expect(await autoSendIfOn(sql, ws, await draft(p, clean, "reply"))).toBe("off");
    expect(await autoSendIfOn(sql, ws, await draft(p, clean, "intro"))).toBe("sent");
  });

  it("keeps the daily limit: over it, the email is approved but waits to be sent", async () => {
    const p = await project(true, 1);
    expect(await autoSendIfOn(sql, ws, await draft(p, clean))).toBe("sent");
    const second = await draft(p, clean);
    expect(await autoSendIfOn(sql, ws, second)).toBe("waiting");
    expect(await status(second)).toBe("approved");
  });

  it("keeps the do-not-contact list", async () => {
    const p = await project(true);
    const id = await draft(p, clean);
    const [v] = await sql`select to_email from draft_versions where draft_id = ${id}`;
    await sql`insert into contact_suppressions (workspace_id, email_normalized, reason) values (${ws}, ${v.to_email}, 'asked not to be contacted')`;
    expect(await autoSendIfOn(sql, ws, id)).toBe("waiting");
    expect((await sql`select 1 from outbox_jobs where draft_id = ${id}`).length).toBe(0);
  });

  it("turning it off stops it, and a saved settings form keeps the value", async () => {
    const p = await project(true);
    await updateProject(sql, ws, p, { email_config: { auto_send: "false" } as never });
    expect((await getProject(sql, ws, p)).email_config.auto_send).toBe(false);
    expect(await autoSendIfOn(sql, ws, await draft(p, clean))).toBe("off");
  });
});
