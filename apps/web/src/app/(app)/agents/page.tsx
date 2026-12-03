import Link from "next/link";
import * as core from "@atlas/core";
import { checkCodexAction, runControlAction } from "@/app/actions";
import { ActionButton } from "@/components/action-form";
import { Badge, Card, CardHeader, Dot, Empty, Notice, PageHeader, Table, td, th } from "@/components/ui";
import { ago, dateTime, label, statusTone, usd } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "AI agents" };

export default async function Agents() {
  const s = await requireSession();
  const sql = core.db();
  const [worker, conns, runs, jobs, usage] = await Promise.all([
    core.workerStatus(sql), core.listAIConnections(sql, s.workspaceId),
    sql`select r.*, p.title from ai_runs r join projects p on p.id = r.project_id where r.workspace_id = ${s.workspaceId} order by (r.status in ('running','queued')) desc, r.created_at desc limit 30`,
    sql`select j.id, j.type, j.status, j.attempts, j.max_attempts, j.run_at, j.locked_by, j.last_error, j.updated_at, p.title from workflow_jobs j left join projects p on p.id = j.project_id
      where j.workspace_id = ${s.workspaceId} order by (j.status in ('running','queued')) desc, j.updated_at desc limit 40`,
    sql`select provider, usage_source, count(*)::int as calls, coalesce(sum(input_tokens),0)::bigint as input, coalesce(sum(output_tokens),0)::bigint as output, coalesce(sum(estimated_cost_usd),0)::float as cost
      from usage_records where workspace_id = ${s.workspaceId} and created_at > now() - interval '30 days' group by 1,2 order by 1`,
  ]);
  const conn = (p: string) => conns.find((c) => c.provider === p);
  return (
    <>
      <PageHeader crumb="Workspace / AI agents" title="AI agents" sub="Workers, providers, runs and the durable job queue." />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader title="Workers" sub={`Offline after ${core.WORKER_OFFLINE_AFTER_SECONDS}s without a heartbeat`} />
          {!worker.workers.length ? (
            <div className="p-4"><Notice tone="warn" title="No worker has ever connected">Start one on your Mac with <code className="font-mono">pnpm worker:dev</code> (or install the launch agent — see SETUP.md). Queued work waits safely until then.</Notice></div>
          ) : (
            <ul className="divide-y divide-line">
              {worker.workers.map((w) => (
                <li key={w.worker_id} className="px-4 py-3 text-xs">
                  <div className="flex items-center gap-2 text-[13px] font-medium"><Dot tone={w.online ? "ok" : "err"} pulse={w.online} />{w.worker_id}</div>
                  <div className="mt-1 text-muted">{w.hostname} · {w.mode} · v{w.version} · {w.active_jobs} active job(s)</div>
                  <div className="text-muted">Last heartbeat {ago(w.last_seen_at)} · started {dateTime(w.started_at)}</div>
                  {w.capabilities && <div className="mt-1 flex flex-wrap gap-1">{Object.entries(w.capabilities).filter(([, v]) => typeof v === "boolean").map(([k, v]) => <Badge key={k} tone={v ? "ok" : "neutral"}>{label(k)}</Badge>)}</div>}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Providers" action={<Link href="/integrations" className="text-xs text-muted hover:text-fg">Configure</Link>} />
          <ul className="divide-y divide-line text-xs">
            {(["codex_local", "openai_api", ...(core.config.simulatedProviders ? ["simulated"] : [])] as core.ProviderId[]).map((p) => {
              const c = conn(p);
              const st = p === "simulated" ? "connected" : c?.status ?? (p === "codex_local" ? "unverified" : "disconnected");
              return (
                <li key={p} className="px-4 py-3">
                  <div className="flex items-center justify-between"><span className="text-[13px] font-medium">{core.PROVIDER_LABEL[p]}</span><Badge tone={statusTone(st)}>{label(st)}</Badge></div>
                  {c?.last_error && <div className="mt-1 text-err">{c.last_error}</div>}
                  {c?.last_verified_at && <div className="mt-1 text-muted">Verified {ago(c.last_verified_at)}{(c.config as { version?: string }).version ? ` · ${(c.config as { version?: string }).version}` : ""}{(c.config as { authMode?: string }).authMode ? ` · ${(c.config as { authMode?: string }).authMode} login` : ""}</div>}
                  {p === "codex_local" && <div className="mt-2"><ActionButton action={checkCodexAction} variant="secondary">Check on worker</ActionButton></div>}
                </li>
              );
            })}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Usage, last 30 days" sub="Provider-reported tokens. Subscription limits are never estimated or displayed." />
          {!usage.length ? <Empty title="No AI calls yet" /> : (
            <Table className="text-xs"><thead><tr>{["Provider", "Source", "Calls", "Tokens", "Est. cost"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>{usage.map((u, i) => <tr key={i} className="tabular-nums"><td className={td}>{label(u.provider)}</td><td className={td}>{label(u.usage_source)}</td><td className={td}>{u.calls}</td><td className={td}>{(Number(u.input) + Number(u.output)).toLocaleString()}</td><td className={td}>{u.provider === "openai_api" ? usd(u.cost) : "n/a"}</td></tr>)}</tbody>
            </Table>
          )}
        </Card>
      </div>
      <Card className="mt-4">
        <CardHeader title="Runs" />
        {!runs.length ? <Empty title="No runs yet">Start a project to create a run.</Empty> : (
          <Table>
            <thead><tr>{["Project", "Provider", "Status", "Steps", "Started", "Stop reason", ""].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className={td}><Link href={`/projects/${r.project_id}?tab=agent`} className="font-medium hover:text-accent">{r.title}</Link></td>
                  <td className={`${td} text-xs`}>{label(r.provider)}{r.model ? ` · ${r.model}` : ""}</td>
                  <td className={td}><Badge tone={statusTone(r.status)}>{r.status === "running" && <Dot tone="ok" pulse />}{label(r.status)}</Badge></td>
                  <td className={`${td} tabular-nums`}>{r.step_count}</td>
                  <td className={`${td} text-xs`}>{dateTime(r.started_at)}</td>
                  <td className={`${td} max-w-80 text-xs text-muted`}>{r.stop_reason ?? "—"}</td>
                  <td className={`${td} text-right`}>
                    {(r.status === "running" || r.status === "queued") && <ActionButton action={runControlAction} hidden={{ projectId: r.project_id, op: "pause" }} variant="ghost">Pause</ActionButton>}
                    {r.status === "paused" && <ActionButton action={runControlAction} hidden={{ projectId: r.project_id, op: "start" }} variant="ghost">Resume</ActionButton>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <Card className="mt-4">
        <CardHeader title="Job queue" sub={`${worker.queue.queued} queued · ${worker.queue.running} running · ${worker.queue.failed_24h} failed in 24h`} />
        {!jobs.length ? <Empty title="Queue is empty" /> : (
          <Table className="text-xs">
            <thead><tr>{["Type", "Project", "Status", "Attempts", "Run at", "Worker", "Last error"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>{jobs.map((j) => <tr key={j.id}><td className={`${td} font-mono`}>{j.type}</td><td className={td}>{j.title ?? "—"}</td><td className={td}><Badge tone={statusTone(j.status)}>{label(j.status)}</Badge></td><td className={`${td} tabular-nums`}>{j.attempts}/{j.max_attempts}</td><td className={td}>{dateTime(j.run_at)}</td><td className={td}>{j.locked_by ?? "—"}</td><td className={`${td} max-w-80 truncate text-muted`}>{j.last_error ?? "—"}</td></tr>)}</tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
