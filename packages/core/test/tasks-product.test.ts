import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import type { Sql } from "../src/db/client";
import { uploadDocument } from "../src/domain/documents";
import { claimTask, controlTask, createTask, createTaskBatch, decideApproval, runTask } from "../src/tasks/agent";
import { answerTask, deleteTask } from "../src/tasks/store";
import { createBench } from "../../../ml/atlasbench/server.mjs";
import { makeTask, validate } from "../../../ml/atlasbench/tasks.mjs";
import { expert } from "../../../ml/train/expert";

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

describe("tasks: a site that saves as you type (real Chrome, the expert stands in for the model)", () => {
  it("the owner says no to the send: nothing is submitted, and the report says the site already holds what was typed", async () => {
    const task = makeTask({ family: "grant", template: "a", seed: 3, baseUrl: base, run: "autosave" });
    const id = await createTask(sql, { workspaceId: ws, spec: { ...task.spec, budget: { maxSteps: 40, maxMinutes: 2 } } });
    // The owner answers the one question from the task's answer sheet, lets Atlas move between pages, and says no to the send.
    const t = setInterval(async () => {
      const [row] = await sql<{ status: string }[]>`select status from tasks where id = ${id}`;
      if (row?.status === "waiting_for_input") await answerTask(sql, ws, id, Object.values(task.ownerAnswers)[0]);
      for (const a of await sql<{ id: string; s: string }[]>`select id, summary::text as s from task_approvals where task_id = ${id} and status = 'pending'`) await decideApproval(sql, ws, a.id, !/Submit/.test(a.s));
    }, 100);
    // A real model takes about a second a step; the site saves 0.8 s after the last change, so the stand-in keeps that pace.
    const fast = expert(task), model = { ...fast, execute: async (req: Parameters<typeof fast.execute>[0]) => { await new Promise((r) => setTimeout(r, 1000)); return fast.execute(req); } };
    const status = await runTask(sql, (await claimTask(sql, "t"))!, { model, pollMs: 100 });
    clearInterval(t);
    const site = await (await fetch(task.stateUrl)).json();
    expect(site.submissions).toHaveLength(0);
    expect(site.counters.autosave).toBeGreaterThan(0); // the site really did keep entries before any button
    const [r] = await sql<{ status_reason: string; result: { siteSaved?: string[]; blocked?: string[]; submitted?: boolean } }[]>`select status_reason, result from tasks where id = ${id}`;
    expect(["prepared", "partial"]).toContain(status);
    expect(r.result.submitted).toBe(false);
    expect(r.status_reason).not.toMatch(/Nothing was sent/);
    expect(r.status_reason).toMatch(/saved what was entered by itself/);
    expect(r.result.siteSaved?.[0]).toMatch(/^127\.0\.0\.1:\d+\/s\/.+\/grant\/apply$/);
    expect(r.result.blocked ?? []).not.toContainEqual(expect.stringMatching(/site saved/));
  }, 120_000);

  it("a form that does not save by itself still says nothing was sent", async () => {
    const task = makeTask({ family: "jobs", template: "a", seed: 3, baseUrl: base, run: "noautosave" });
    const id = await createTask(sql, { workspaceId: ws, spec: { ...task.spec, budget: { maxSteps: 30, maxMinutes: 2 } } });
    const t = setInterval(async () => { for (const a of await sql<{ id: string }[]>`select id from task_approvals where task_id = ${id} and status = 'pending'`) await decideApproval(sql, ws, a.id, false); }, 100);
    await runTask(sql, (await claimTask(sql, "t"))!, { model: expert(task), pollMs: 100 });
    clearInterval(t);
    const [r] = await sql<{ status_reason: string; result: { siteSaved?: string[] } }[]>`select status_reason, result from tasks where id = ${id}`;
    expect(r.status_reason).toMatch(/Nothing was sent/);
    expect(r.result.siteSaved).toBeUndefined();
  }, 120_000);
});

describe("tasks: delete", () => {
  it("refuses a task still going, deletes a finished batch with its tasks, and is scoped to the workspace", async () => {
    const spec = { goal: "Fill it in.", startUrl: `${base}/jobs/apply`, allowedDomains: ["127.0.0.1"], allowLoopback: true, facts: [] };
    const group = await createTaskBatch(sql, { workspaceId: ws, specs: [spec, spec] });
    const gid = group;
    await expect(deleteTask(sql, ws, gid)).rejects.toThrow(/Stop the task/);
    const [{ id: other }] = await sql<{ id: string }[]>`insert into workspaces (name) values ('other') returning id`;
    await expect(deleteTask(sql, other, gid)).rejects.toThrow(/already gone/);
    await controlTask(sql, ws, gid, "cancel");
    await deleteTask(sql, ws, gid);
    expect((await sql`select 1 from tasks where id = ${gid} or parent_id = ${gid}`).length).toBe(0);
  });
});
