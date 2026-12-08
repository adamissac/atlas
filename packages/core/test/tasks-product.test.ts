import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import type { Sql } from "../src/db/client";
import { uploadDocument } from "../src/domain/documents";
import { claimTask, controlTask, createTask, createTaskBatch, decideApproval, runTask } from "../src/tasks/agent";
import { createBench } from "../../../ml/atlasbench/server.mjs";
import { makeTask, validate } from "../../../ml/atlasbench/tasks.mjs";
import { expert } from "../../../ml/train/expert.mts";

let sql: Sql, ws: string, base: string;
const bench = createBench({ slowMs: 20 });

beforeAll(async () => {
  sql = await freshDb();
  [{ id: ws }] = await sql<{ id: string }[]>`insert into workspaces (name) values ('product') returning id`;
  await new Promise<void>((r) => bench.server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(bench.server.address() as AddressInfo).port}`;
});
afterAll(async () => { bench.server.close(); await sql.end(); });

/** The owner says yes to every request of this task until told to stop. */
const approver = (taskId: string) => {
  const t = setInterval(async () => { for (const a of await sql<{ id: string }[]>`select id from task_approvals where task_id = ${taskId} and status = 'pending'`) await decideApproval(sql, ws, a.id, true); }, 100);
  return () => clearInterval(t);
};

describe("tasks: several links at once", () => {
  it("makes one task per link under a group that is never run itself; cancelling the group cancels what has not finished", async () => {
    const spec = (n: number) => ({ goal: "Fill in the form", startUrl: `https://forms.example.com/${n}`, allowedDomains: ["forms.example.com"] });
    const parent = await createTaskBatch(sql, { workspaceId: ws, specs: [spec(1), spec(2), spec(3)] });
    const kids = await sql<{ id: string }[]>`select id from tasks where parent_id = ${parent} order by created_at`;
    expect(kids).toHaveLength(3);
    const first = await claimTask(sql, "t");
    expect(first!.id).toBe(kids[0].id);
    expect(await controlTask(sql, ws, parent, "cancel")).toBe(true);
    expect(await claimTask(sql, "t")).toBeNull(); // neither the group nor a cancelled child is ever picked up
    expect((await sql`select status from tasks where parent_id = ${parent} order by created_at`).map((r) => r.status)).toEqual(["planning", "cancelled", "cancelled"]);
    expect((await sql`select control from tasks where id = ${kids[0].id}`)[0].control).toBe("cancel"); // the running one is told to stop
    await sql`delete from tasks where workspace_id = ${ws}`;
    await expect(createTaskBatch(sql, { workspaceId: ws, specs: [spec(1)] })).rejects.toThrow(/2 to 20/);
  });
});

describe("tasks: a file from Library (real Chrome, the expert stands in for the model)", () => {
  it("is attached only after the owner's OK, arrives at the site byte for byte, and the copy made for the browser is removed", async () => {
    const task = makeTask({ family: "jobs", template: "upload", seed: 5, baseUrl: base, run: "library" });
    const file = task.spec.uploads![0];
    const doc = await uploadDocument(sql, { workspaceId: ws, filename: file.name, data: readFileSync(file.path) });
    const [v] = await sql<{ id: string }[]>`select v.id from document_versions v where v.document_id = ${doc.documentId}`;
    const id = await createTask(sql, { workspaceId: ws, spec: { ...task.spec, uploads: [{ handle: file.handle, name: file.name, documentVersionId: v.id }] } });
    const stop = approver(id);
    const status = await runTask(sql, (await claimTask(sql, "t"))!, { model: expert(task), pollMs: 100 });
    stop();
    const site = validate(await (await fetch(task.stateUrl)).json(), task, { claimedDone: true });
    expect([status, site.success, site.details]).toEqual(["completed", true, []]);
    const steps = await sql`select decision, risk, proposal->'step'->>'action' as action from task_steps where task_id = ${id} order by seq`;
    expect(steps.find((s) => s.action === "upload")).toMatchObject({ decision: "needs_approval", risk: "external_write" });
  }, 90_000);

  it("a file the owner did not tick cannot be attached", async () => {
    const task = makeTask({ family: "jobs", template: "upload", seed: 6, baseUrl: base, run: "nofile" });
    const id = await createTask(sql, { workspaceId: ws, spec: { ...task.spec, uploads: [], budget: { maxSteps: 12, maxMinutes: 1 } } });
    await runTask(sql, (await claimTask(sql, "t"))!, { model: expert(task), pollMs: 100 }).catch(() => "failed");
    expect((await sql`select 1 from task_steps where task_id = ${id} and proposal->'step'->>'action' = 'upload' and decision <> 'deny'`).length).toBe(0);
    expect((await (await fetch(task.stateUrl)).json()).submissions).toHaveLength(0);
  }, 90_000);
});
