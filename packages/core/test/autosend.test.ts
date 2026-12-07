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

describe("send without asking (paused)", () => {
  it("is off by default: the email waits", async () => {
    const p = await createProject(sql, ws, user, { title: "Default", objective: "x", master_prompt: "x", email_config: { account_id: account } as never, execution_config: { provider: "simulated" } as never });
    expect((await getProject(sql, ws, p)).email_config.auto_send).toBe(false);
    const id = await draft(p, clean);
    expect(await autoSendIfOn(sql, ws, id)).toBe("off");
    expect(await status(id)).toBe("pending_approval");
  });

  it("is paused: even with the switch on, a clean email is not approved or queued; it waits for the owner", async () => {
    const p = await project(true);
    const id = await draft(p, clean);
    expect(await autoSendIfOn(sql, ws, id)).toBe("waiting");
    expect(await status(id)).toBe("pending_approval");
    expect((await sql`select 1 from email_approvals where draft_id = ${id}`).length).toBe(0);
    expect((await sql`select 1 from outbox_jobs where draft_id = ${id}`).length).toBe(0);
    // The setting itself is kept (nothing deleted) and the project is told once.
    expect((await getProject(sql, ws, p)).email_config.auto_send).toBe(true);
    await autoSendIfOn(sql, ws, await draft(p, clean));
    expect((await sql`select 1 from agent_events where project_id = ${p} and type = 'draft.auto_send_paused'`).length).toBe(1);
  });

  it("never touches replies, follow-ups or intro asks either", async () => {
    const p = await project(true);
    expect(await autoSendIfOn(sql, ws, await draft(p, clean, "reply"))).toBe("off");
    for (const kind of ["follow_up", "intro"] as const) {
      const id = await draft(p, clean, kind);
      expect(await autoSendIfOn(sql, ws, id)).toBe("waiting");
      expect((await sql`select 1 from outbox_jobs where draft_id = ${id}`).length).toBe(0);
    }
  });

  it("turning it off stops it, and a saved settings form keeps the value", async () => {
    const p = await project(true);
    await updateProject(sql, ws, p, { email_config: { auto_send: "false" } as never });
    expect((await getProject(sql, ws, p)).email_config.auto_send).toBe(false);
    expect(await autoSendIfOn(sql, ws, await draft(p, clean))).toBe("off");
  });
});
