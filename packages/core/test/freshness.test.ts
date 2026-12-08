import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "../src/db/client";
import { freshDb } from "./helpers";
import { createOwner } from "../src/domain/auth";
import { changeMark } from "../src/domain/freshness";
import { emitEvent, notify } from "../src/domain/events";
import { createProject } from "../src/domain/projects";
import { createDraft, type Validation } from "../src/domain/drafts";

let sql: Sql;
let ws: string;
let other: string;
let user: string;
const ok: Validation = { passed: true, checks: [], validated_at: new Date().toISOString() };

beforeAll(async () => {
  sql = await freshDb();
  ({ userId: user, workspaceId: ws } = await createOwner(sql, { email: "owner@example.com", password: "correct horse battery", name: "Owner" }));
  [{ id: other }] = await sql`insert into workspaces (name) values ('Someone else') returning id`;
});
afterAll(async () => sql?.end());

describe("F03 one change mark per workspace", () => {
  it("stays the same while nothing changes", async () => {
    expect(await changeMark(sql, ws)).toBe(await changeMark(sql, ws));
  });

  it("moves when a project, an email, an event or a notification changes, and only for that workspace", async () => {
    let mark = await changeMark(sql, ws);
    const otherMark = await changeMark(sql, other);
    const moved = async () => { const m = await changeMark(sql, ws); const changed = m !== mark; mark = m; return changed; };

    const projectId = await createProject(sql, ws, user, { title: "Fresh", master_prompt: "x" } as never);
    expect(await moved()).toBe(true);
    const { draftId } = await createDraft(sql, { workspaceId: ws, projectId, contactId: null, kind: "initial", to: "fresh@example.edu", subject: "Hi",
      body: "Hello there, a question about your paper. ".repeat(4), attachments: [], validation: ok, generatedBy: "user" });
    expect(await moved()).toBe(true);
    await sql`update email_drafts set status = 'approved', updated_at = now() where id = ${draftId}`;
    expect(await moved()).toBe(true);
    await emitEvent(sql, { workspaceId: ws, projectId, type: "test.event", message: "Something happened" });
    expect(await moved()).toBe(true);
    await emitEvent(sql, { workspaceId: ws, projectId, type: "test.debug", severity: "debug", message: "Internal detail" });
    expect(await moved()).toBe(false); // debug lines aren't shown, so they don't re-read the page
    await notify(sql, { workspaceId: ws, kind: "test", title: "Hello" });
    expect(await moved()).toBe(true);
    await sql`update notifications set read_at = now() where workspace_id = ${ws}`;
    expect(await moved()).toBe(true); // the unread count in the sidebar changed
    await sql`delete from email_drafts where id = ${draftId}`;
    expect(await moved()).toBe(true); // a removed row changes counts even though no timestamp moved

    expect(await changeMark(sql, other)).toBe(otherMark);
  });
});
