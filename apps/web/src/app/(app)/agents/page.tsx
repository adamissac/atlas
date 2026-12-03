import Link from "next/link";
import * as core from "@atlas/core";
import { checkCodexAction, runControlAction } from "@/app/actions";
import { ActionButton } from "@/components/action-form";
import { Badge, Card, CardHeader, Dot, Empty, PageHeader, Table, td, th } from "@/components/ui";
import { ago, dateTime, label, statusTone, usd } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "AI agents" };
const AI_NAME: Record<string, string> = { codex_local: "ChatGPT (Codex)", openai_api: "OpenAI API", simulated: "Test mode" };

export default async function Agents() {
  const s = await requireSession();
  const sql = core.db();
  const [worker, conns, runs, jobs, usage] = await Promise.all([
    core.workerStatus(sql), core.listAIConnections(sql, s.workspaceId),
    sql`select r.*, p.title from ai_runs r join projects p on p.id = r.project_id where r.workspace_id = ${s.workspaceId} order by (r.status in ('running','queued')) desc, r.created_at desc limit 30`,
    sql`select j.id, j.type, j.status, j.attempts, j.max_attempts, j.run_at, j.locked_by, j.last_error, j.updated_at, p.title from workflow_jobs j left join projects p on p.id = j.project_id
      where j.workspace_id = ${s.workspaceId} order by (j.status in ('running','queued')) desc, j.updated_at desc limit 40`,
    sql`select provider, count(*)::int as calls, coalesce(sum(input_tokens),0)::bigint as input, coalesce(sum(output_tokens),0)::bigint as output, coalesce(sum(estimated_cost_usd),0)::float as cost,
      bool_or(usage_source = 'unavailable') as partial
      from usage_records where workspace_id = ${s.workspaceId} and created_at > now() - interval '30 days' group by 1 order by 1`,
  ]);
  const codex = conns.find((c) => c.provider === "codex_local");
  const openai = conns.find((c) => c.provider === "openai_api");
  const active = runs.filter((r) => r.status === "running" || r.status === "queued" || r.status === "paused");
  const past = runs.filter((r) => !active.includes(r));

  return (
    <>
      <PageHeader title="AI agents" />
      <div className="grid gap-3 md:grid-cols-3">
        <Card className="p-4">
          <div className="text-xs text-muted">Worker</div>
          <div className="mt-1 flex items-center gap-2 text-[15px] font-semibold"><Dot tone={worker.online ? "ok" : "err"} pulse={worker.online} />{worker.online ? "Running" : "Not running"}</div>
          {!worker.online && <div className="mt-1 text-xs text-muted">Run <code className="font-mono">pnpm worker:dev</code> on your Mac.</div>}
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted">ChatGPT (Codex)</div>
          <div className="mt-1 text-[15px] font-semibold">{codex?.status === "connected" ? "Ready" : codex?.status === "error" ? "Not signed in" : "Not checked"}</div>
          <div className="mt-1 flex items-center gap-2 text-xs text-muted">{codex?.last_verified_at && <span>Checked {ago(codex.last_verified_at)}</span>}<ActionButton action={checkCodexAction} variant="ghost">Check</ActionButton></div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted">OpenAI API</div>
          <div className="mt-1 text-[15px] font-semibold">{openai?.status === "connected" ? "Connected" : "Not connected"}</div>
          <Link href="/integrations" className="mt-1 block text-xs text-muted hover:text-fg">Manage</Link>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader title="Working now" />
        {!active.length ? <Empty title="Nothing running">Start a project to put an agent to work.</Empty> : (
          <ul className="divide-y divide-line">
            {active.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <Link href={`/projects/${r.project_id}?tab=chat`} className="text-[13px] font-medium hover:text-accent">{r.title}</Link>
                  <div className="text-xs text-muted">{AI_NAME[r.provider] ?? r.provider} · step {r.step_count} · started {ago(r.started_at ?? r.created_at)}</div>
                </div>
                <Badge tone={statusTone(r.status)}>{r.status === "running" && <Dot tone="ok" pulse />}{r.status === "running" ? "Working" : label(r.status)}</Badge>
                {r.status === "paused"
                  ? <ActionButton action={runControlAction} hidden={{ projectId: r.project_id, op: "start" }} variant="ghost">Resume</ActionButton>
                  : <ActionButton action={runControlAction} hidden={{ projectId: r.project_id, op: "pause" }} variant="ghost">Pause</ActionButton>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {past.length > 0 && (
        <Card className="mt-4">
          <CardHeader title="Recent runs" />
          <ul className="divide-y divide-line">
            {past.slice(0, 10).map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2.5 text-xs">
                <Link href={`/projects/${r.project_id}?tab=chat`} className="w-48 truncate text-[13px] font-medium hover:text-accent">{r.title}</Link>
                <Badge tone={statusTone(r.status)}>{label(r.status)}</Badge>
                <span className="min-w-0 flex-1 truncate text-muted">{r.stop_reason ?? ""}</span>
                <span className="text-muted">{ago(r.ended_at ?? r.created_at)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <details className="mt-6">
        <summary className="cursor-pointer text-xs text-muted hover:text-fg">Technical details</summary>
        <div className="mt-3 space-y-4">
          <Card>
            <CardHeader title="AI usage, last 30 days" />
            {!usage.length ? <p className="px-4 py-3 text-xs text-muted">No AI calls yet.</p> : (
              <Table className="text-xs"><thead><tr>{["AI", "Calls", "Tokens", "Cost"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                <tbody>{usage.map((u, i) => <tr key={i} className="tabular-nums"><td className={td}>{AI_NAME[u.provider] ?? u.provider}</td><td className={td}>{u.calls}</td><td className={td}>{(Number(u.input) + Number(u.output)).toLocaleString()}{u.partial ? " (some not reported)" : ""}</td><td className={td}>{u.provider === "openai_api" ? `${usd(u.cost)} est.` : "Included in plan"}</td></tr>)}</tbody>
              </Table>
            )}
          </Card>
          <Card>
            <CardHeader title="Workers" />
            {!worker.workers.length ? <p className="px-4 py-3 text-xs text-muted">No worker has connected yet.</p> : (
              <ul className="divide-y divide-line text-xs">
                {worker.workers.map((w) => (
                  <li key={w.worker_id} className="px-4 py-2.5">
                    <div className="flex items-center gap-2 font-medium"><Dot tone={w.online ? "ok" : "err"} />{w.worker_id} <span className="font-normal text-muted">· {w.hostname} · v{w.version}</span></div>
                    <div className="text-muted">Last seen {ago(w.last_seen_at)} · {w.active_jobs} active</div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader title="Job queue" sub={`${worker.queue.queued} queued · ${worker.queue.running} running · ${worker.queue.failed_24h} failed in 24h`} />
            {!jobs.length ? <p className="px-4 py-3 text-xs text-muted">Empty.</p> : (
              <Table className="text-xs">
                <thead><tr>{["Type", "Project", "Status", "Tries", "When", "Error"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                <tbody>{jobs.map((j) => <tr key={j.id}><td className={`${td} font-mono`}>{j.type}</td><td className={td}>{j.title ?? "—"}</td><td className={td}><Badge tone={statusTone(j.status)}>{label(j.status)}</Badge></td><td className={`${td} tabular-nums`}>{j.attempts}/{j.max_attempts}</td><td className={td}>{dateTime(j.run_at)}</td><td className={`${td} max-w-80 truncate text-muted`}>{j.last_error ?? "—"}</td></tr>)}</tbody>
              </Table>
            )}
          </Card>
        </div>
      </details>
    </>
  );
}
