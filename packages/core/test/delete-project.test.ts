import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { createOwner } from "../src/domain/auth";
import { createDraft, type Validation } from "../src/domain/drafts";
import { createProject, deleteProject } from "../src/domain/projects";
import { connectSimulatedAccount } from "../src/email/accounts";
import { enqueue } from "../src/workflow/queue";
import { freshDb } from "./helpers";

// Deleting a project from the ⋯ on its row: gone with its emails, never mid-send, never another workspace's.
describe("deleting a project", () => {
  let sql: Sql;
  let ws: string;
  let user: string;
  let account: string;
  const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };
  beforeAll(async () => {
    sql = await freshDb();
    ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Jordan Lee" }));
    account = await connectSimulatedAccount(sql, ws, "delete@simulated.test");
  });
  afterAll(async () => sql?.end());

  const project = async (title: string) => {
    const id = await createProject(sql, ws, user, { title, master_prompt: "Find fictional labs.", email_config: { account_id: account } as never });
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId: id, contactId: null, kind: "direct", to: `x-${title.length}@example.edu`, subject: "Hello there",
      body: "A short fictional note for this test, long enough to be an email body.", attachments: [], validation: ok, generatedBy: "user", accountId: account });
    return { id, draftId };
  };

  it("removes it with its emails, cancels its queued work and records who did it", async () => {
    const { id, draftId } = await project("Fictional labs");
    await enqueue(sql, { workspaceId: ws, projectId: id, type: "project.step", payload: { projectId: id } });
    expect(await deleteProject(sql, ws, user, id)).toBe("Fictional labs");
    expect((await sql`select 1 from projects where id = ${id}`).length).toBe(0);
    expect((await sql`select 1 from email_drafts where id = ${draftId}`).length).toBe(0);
    expect((await sql`select 1 from workflow_jobs where project_id = ${id} and status = 'queued'`).length).toBe(0);
    const [a] = await sql`select user_id, metadata from audit_logs where workspace_id = ${ws} and action = 'project.deleted' order by created_at desc limit 1`;
    expect([a.user_id, a.metadata.title]).toEqual([user, "Fictional labs"]);
    await expect(deleteProject(sql, ws, user, id)).rejects.toThrow(/already gone/);
  });

  it("waits while one of its emails is going out", async () => {
    const { id, draftId } = await project("Busy project");
    await sql`update email_drafts set status = 'sending' where id = ${draftId}`;
    await expect(deleteProject(sql, ws, user, id)).rejects.toThrow(/going out right now/);
    expect((await sql`select 1 from projects where id = ${id}`).length).toBe(1);
  });

  it("can't touch another workspace's project", async () => {
    const { id } = await project("Mine only");
    const other = await createOwner(sql, { email: "other@example.com", password: "correct horse battery", name: "Other" }).catch(() => null);
    const otherWs = other?.workspaceId ?? (await sql`insert into workspaces (name) values ('Other') returning id`)[0].id;
    await expect(deleteProject(sql, otherWs, null, id)).rejects.toThrow(/already gone/);
    expect((await sql`select 1 from projects where id = ${id}`).length).toBe(1);
  });
});
