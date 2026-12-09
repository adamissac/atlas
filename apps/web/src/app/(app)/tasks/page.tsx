import Link from "next/link";
import { ListChecks } from "lucide-react";
import * as core from "@atlas/core";
import { createTaskAction } from "@/app/task-actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Badge, Card, CardHeader, Empty, Field, Notice, PageHeader, Select, Textarea } from "@/components/ui";
import { ago, host } from "@/lib/format";
import { requireSession } from "@/lib/session";
import { TASK_STATE } from "@/lib/tasks";

export const metadata = { title: "Tasks" };

type Row = Pick<core.TaskRow, "id" | "goal" | "status" | "status_reason" | "updated_at"> & { start_url: string; last: string | null; kids: core.TaskStatus[] | null };
/** A batch shows as its most pressing task: one that needs the owner first, then one still working, else the last to finish. */
const batchStatus = (kids: core.TaskStatus[]) => kids.find((k) => TASK_STATE[k].group === "needs") ?? kids.find((k) => TASK_STATE[k].group === "active") ?? kids[kids.length - 1];

export default async function Tasks({ searchParams }: { searchParams: Promise<{ goal?: string; link?: string }> }) {
  const pre = await searchParams;
  const s = await requireSession();
  const sql = core.db();
  const [found, runner, models, browser, docs] = await Promise.all([
    sql<Row[]>`select t.id, t.goal, t.status, t.status_reason, t.updated_at, t.spec->>'startUrl' as start_url,
        (select st.decision_reason from task_steps st where st.task_id = t.id order by st.seq desc limit 1) as last,
        (select array_agg(c.status order by c.updated_at) from tasks c where c.parent_id = t.id) as kids
      from tasks t where t.workspace_id = ${s.workspaceId} and t.parent_id is null order by t.created_at desc limit 100`,
    core.tasksRunnerOnline(sql),
    core.atlasModelsOnline(),
    core.getIntelligence(sql, s.workspaceId).then((c) => c?.browser),
    core.listDocuments(sql, s.workspaceId),
  ]);
  const chatgpt = core.chatGPTStatus(await core.listAIConnections(sql, s.workspaceId)).status === "connected";
  const rows = found.map((r) => (r.kids ? { ...r, status: batchStatus(r.kids), status_reason: `${r.kids.filter((k) => core.TASK_FINAL.includes(k)).length} of ${r.kids.length} finished`, start_url: "" } : r));
  const groups = [
    { key: "needs", title: "Needs you" }, { key: "active", title: "In progress" }, { key: "done", title: "Finished" },
  ].map((g) => ({ ...g, rows: rows.filter((r) => TASK_STATE[r.status].group === g.key) }));
  return (
    <>
      <PageHeader title="Tasks" sub="Atlas does the work in its own browser. It prepares; nothing is submitted without your OK." />
      <div className="space-y-4">
        {(!runner || !models) && (
          <Notice tone="warn" title="Tasks can't run right now">
            {!models ? "Atlas's models are not running (on the Mac: ./atlas start). " : ""}{!runner ? "The tasks runner is not running (on the Mac: ./atlas start). " : ""}A task you start now waits until both are on.
          </Notice>
        )}
        <Card>
          <ActionForm action={createTaskAction} className="grid gap-3 p-4">
            <Field label="What would you like Atlas to do?">
              <Textarea name="goal" rows={2} required defaultValue={pre.goal ?? ""} minLength={5} maxLength={4000} placeholder="Fill in this internship application with my details" />
            </Field>
            <Field label="Link to start from" hint="Atlas stays on this site. It uses only the facts you confirmed in Library, and asks when something required is missing. Several links, one per line, make one task each.">
              <Textarea name="link" rows={1} required defaultValue={pre.link ?? ""} autoFocus={!!pre.goal && !pre.link} placeholder="https://" />
            </Field>
            {docs.length > 0 && (
              <details className="text-xs text-muted">
                <summary className="cursor-pointer hover:text-fg">Files Atlas may attach</summary>
                <fieldset className="mt-2 grid gap-1.5">
                  <legend className="sr-only">Files Atlas may attach</legend>
                  {docs.slice(0, 30).map((d) => (
                    <label key={d.version_id} className="flex items-center gap-2 text-[13px] text-fg">
                      <input type="checkbox" name="file" value={d.version_id}  />
                      <span className="truncate">{d.filename}</span>
                    </label>
                  ))}
                  <p>Only ticked files can be attached, and Atlas asks before each one is sent to the site.</p>
                </fieldset>
              </details>
            )}
            <details className="text-xs text-muted">
              <summary className="cursor-pointer hover:text-fg">Advanced</summary>
              <Field label="Model" hint="Atlas's own models run on your Mac. ChatGPT is stronger on hard jobs and uses your ChatGPT plan. The task page shows the model that actually ran." className="mt-2 max-w-sm">
                <Select name="model" defaultValue="">
                  <option value="">{browser ? `As in Settings (${browser === "auto" ? "Auto" : core.atlasModel(browser).label})` : "Auto"}</option>
                  {core.ATLAS_MODELS.map((m) => <option key={m.id} value={m.id} disabled={m.status !== "serving"}>{m.label}{m.status !== "serving" ? " (Not installed yet)" : ""}</option>)}
                  <option value="codex_local" disabled={!chatgpt}>ChatGPT (your plan, through Codex){chatgpt ? "" : " (Connect ChatGPT first)"}</option>
                </Select>
              </Field>
            </details>
            <div><Submit>Start task</Submit></div>
          </ActionForm>
        </Card>
        {!rows.length ? (
          <Card>
            <Empty icon={<ListChecks size={22} />} title="No tasks yet">
              Things to hand over: prepare a job application, fill in a supplier registration, complete a program form. Paste the link and say what you want.
            </Empty>
          </Card>
        ) : groups.filter((g) => g.rows.length).map((g) => (
          <Card key={g.key}>
            <CardHeader title={`${g.title} (${g.rows.length})`} />
            <ul>
              {g.rows.map((r) => (
                <li key={r.id} className="border-b border-line last:border-0">
                  <Link href={`/tasks/${r.id}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 hover:bg-panel-2">
                    <span className="min-w-0 flex-1 basis-64">
                      <span className="block truncate text-sm font-medium">{r.goal}</span>
                      <span className="block truncate text-xs text-muted">{r.kids ? `${r.kids.length} links` : host(r.start_url)} · {r.status_reason ?? r.last ?? "Not started yet"}</span>
                    </span>
                    <span className="flex items-center gap-3 text-xs text-muted">
                      <Badge tone={TASK_STATE[r.status].tone}>{TASK_STATE[r.status].label}</Badge>
                      <span>{ago(r.updated_at)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </>
  );
}
