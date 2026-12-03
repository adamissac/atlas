import Link from "next/link";
import * as core from "@atlas/core";
import { pauseAllAction } from "@/app/actions";
import { ActionButton } from "@/components/action-form";
import { Badge, Card, CardHeader, Notice, PageHeader, Table, td, th } from "@/components/ui";
import { ago, label, statusTone } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Automations" };

const BUILT_IN = [
  { type: "mail.sync", name: "Mailbox sync", schedule: "Every 15 minutes per connected account", what: "Imports only project-relevant messages, associates replies, classifies them and cancels follow-ups when someone replies." },
  { type: "followups.scan", name: "Follow-up preparation", schedule: "When follow-ups fall due (checked every 5 minutes)", what: "Prepares a follow-up draft for your approval if the contact has not replied. Never sends." },
  { type: "project.step", name: "Project goal loops", schedule: "Continuous while a project is active", what: "Researches, verifies and drafts within each project’s limits; checkpoints after every step." },
  { type: "outbox.process", name: "Outbox", schedule: "Immediately after you approve and send", what: "Sends or saves drafts idempotently; reconciles ambiguous results before any retry." },
  { type: "provider.check", name: "Provider health", schedule: "On worker start, every 10 minutes, and on demand", what: "Verifies Codex installation and sign-in on the worker machine." },
] as const;

export default async function Automations() {
  const s = await requireSession();
  const sql = core.db();
  const [stats, worker, active, [w]] = await Promise.all([
    sql`select type, max(updated_at) filter (where status = 'succeeded') as last_ok, max(updated_at) filter (where status = 'failed') as last_fail,
      count(*) filter (where status = 'queued')::int as queued, count(*) filter (where status = 'running')::int as running,
      (array_agg(last_error order by updated_at desc) filter (where status = 'failed'))[1] as last_error
      from workflow_jobs where workspace_id = ${s.workspaceId} group by type`,
    core.workerStatus(sql),
    sql`select id, title from projects where workspace_id = ${s.workspaceId} and status = 'active'`,
    sql`select settings from workspaces where id = ${s.workspaceId}`,
  ]);
  const by = Object.fromEntries(stats.map((r) => [r.type, r]));
  const retention = Number((w.settings as { retention_days?: number }).retention_days ?? 0);
  return (
    <>
      <PageHeader crumb="Operations / Automations" title="Automations" sub="Background work the worker performs. All of it stops when you pause projects or stop the worker." actions={<ActionButton action={pauseAllAction} variant="danger" confirm="Pause all projects and cancel pending sends?">Pause all</ActionButton>} />
      {!worker.online && <div className="mb-4"><Notice tone="warn">No worker is online, so nothing below is running right now. Queued work resumes when a worker starts.</Notice></div>}
      <Card>
        <CardHeader title="Built-in automations" sub="Custom automation rules are not available in this version." />
        <Table>
          <thead><tr>{["Automation", "Schedule", "What it does", "Last success", "Queue", "Last failure"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody>
            {BUILT_IN.map((a) => {
              const r = by[a.type];
              return (
                <tr key={a.type}>
                  <td className={td}><div className="font-medium">{a.name}</div><div className="font-mono text-[11px] text-muted">{a.type}</div></td>
                  <td className={`${td} max-w-48 text-xs`}>{a.schedule}</td>
                  <td className={`${td} max-w-80 text-xs text-muted`}>{a.what}</td>
                  <td className={`${td} text-xs`}>{r?.last_ok ? ago(r.last_ok) : "never"}</td>
                  <td className={`${td} text-xs`}>{r ? `${r.queued} queued · ${r.running} running` : "—"}</td>
                  <td className={`${td} max-w-64 text-xs`}>{r?.last_fail ? <><Badge tone="err">{ago(r.last_fail)}</Badge><div className="mt-1 truncate text-muted">{r.last_error}</div></> : "—"}</td>
                </tr>
              );
            })}
            <tr>
              <td className={td}><div className="font-medium">Log retention</div></td>
              <td className={`${td} text-xs`}>Every 6 hours</td>
              <td className={`${td} text-xs text-muted`}>Deletes agent events, read notifications and finished jobs older than the retention period.</td>
              <td className={`${td} text-xs`} colSpan={3}>{retention ? `Keeping ${retention} days` : <>Off — <Link href="/settings" className="underline">set a retention period</Link></>}</td>
            </tr>
          </tbody>
        </Table>
      </Card>
      <Card className="mt-4">
        <CardHeader title="Active project loops" />
        <ul className="divide-y divide-line text-[13px]">
          {active.map((p) => <li key={p.id} className="flex items-center justify-between px-4 py-2"><Link href={`/projects/${p.id}?tab=agent`} className="hover:text-accent">{p.title}</Link><Badge tone={statusTone("active")}>{label("active")}</Badge></li>)}
          {!active.length && <li className="px-4 py-3 text-xs text-muted">No project is active.</li>}
        </ul>
      </Card>
    </>
  );
}
