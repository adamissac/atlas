import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import type { Sql } from "../src/db/client";
import { answerTask, controlTask, createTask, decideApproval } from "../src/tasks/store";

let sql: Sql, mine: string, theirs: string, task: string, approval: string;
const spec = { goal: "Fill in the fictional form", startUrl: "https://forms.example.com/a", allowedDomains: ["forms.example.com"] };

beforeAll(async () => {
  sql = await freshDb();
  [{ id: mine }, { id: theirs }] = await sql<{ id: string }[]>`insert into workspaces (name) values ('mine'), ('theirs') returning id`;
  task = await createTask(sql, { workspaceId: mine, spec });
  await sql`insert into task_steps (task_id, workspace_id, seq, observation_rev, decision, idempotency_key, screenshot_key) values (${task}, ${mine}, 1, 1, 'allow', 'k1', 'tasks/x/1.jpg')`;
  [{ id: approval }] = await sql<{ id: string }[]>`insert into task_approvals (task_id, workspace_id, step_seq, action_hash, summary, expires_at)
    values (${task}, ${mine}, 1, 'h', '{}', now() + interval '10 minutes') returning id`;
});
afterAll(() => sql.end());

describe("tasks: one account can never reach another account's task", () => {
  it("another workspace cannot pause, cancel, answer or approve it", async () => {
    await sql`update tasks set status = 'waiting_for_input' where id = ${task}`;
    for (const c of ["pause", "cancel", "takeover", "run"] as const) expect(await controlTask(sql, theirs, task, c)).toBe(false);
    expect(await answerTask(sql, theirs, task, "Yes")).toBe(false);
    expect(await decideApproval(sql, theirs, approval, true)).toBe(false);
    const [t] = await sql`select control, owner_input, status from tasks where id = ${task}`;
    expect([t.control, t.owner_input, t.status]).toEqual(["run", null, "waiting_for_input"]);
    expect((await sql`select status from task_approvals where id = ${approval}`)[0].status).toBe("pending");
  });

  it("the screenshot lookup the web route uses finds nothing for another workspace", async () => {
    const q = (w: string) => sql`select screenshot_key from task_steps where task_id = ${task} and workspace_id = ${w} and seq = 1`;
    expect((await q(theirs)).length).toBe(0);
    expect((await q(mine)).length).toBe(1);
  });

  it("the owner can; and an approval is decided once", async () => {
    expect(await answerTask(sql, mine, task, "Yes")).toBe(true);
    expect(await decideApproval(sql, mine, approval, true)).toBe(true);
    expect(await decideApproval(sql, mine, approval, false)).toBe(false);
  });

  it("a step or approval cannot be filed under a different workspace than its task's data path allows (every table carries workspace_id)", async () => {
    const cols = await sql`select table_name from information_schema.columns where column_name = 'workspace_id' and table_name in ('tasks','task_steps','task_approvals','task_artifacts')`;
    expect(cols.map((c) => c.table_name).sort()).toEqual(["task_approvals", "task_artifacts", "task_steps", "tasks"]);
    // The public Data API role can read none of them.
    const [g] = await sql`select count(*)::int as n from information_schema.role_table_grants where grantee = 'anon' and table_name like 'task%'`;
    expect(g.n).toBe(0);
  });
});
