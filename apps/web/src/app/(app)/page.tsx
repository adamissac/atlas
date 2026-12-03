import Link from "next/link";
import { FolderKanban, Plus } from "lucide-react";
import { db, listEmailAccounts, listEvents, listProjects, overviewStats, workerStatus } from "@atlas/core";
import { runControlAction } from "@/app/actions";
import { ActionButton } from "@/components/action-form";
import { LiveFeed, type FeedEvent } from "@/components/live-feed";
import { Badge, ButtonLink, Card, CardHeader, Dot, Empty, PageHeader, Stat, Table, td, th } from "@/components/ui";
import { ago, label, statusTone, usd } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Overview" };

export default async function Overview() {
  const s = await requireSession();
  const sql = db();
  const [st, projects, events, worker, accounts] = await Promise.all([
    overviewStats(sql, s.workspaceId), listProjects(sql, s.workspaceId), listEvents(sql, s.workspaceId, { limit: 30 }), workerStatus(sql), listEmailAccounts(sql, s.workspaceId),
  ]);
  const firstRun = !projects.length && !accounts.length;
  return (
    <>
      <PageHeader crumb="Workspace / Overview" title="Overview" sub="Your projects and autonomous AI workflows." actions={<ButtonLink href="/projects/new" variant="primary"><Plus size={14} /> New project</ButtonLink>} />
      {firstRun && (
        <Card className="mb-6 flex items-center justify-between px-4 py-3">
          <div className="text-[13px]"><span className="font-medium">Finish setting up.</span> <span className="text-muted">Connect Gmail and an AI provider, and import your résumé.</span></div>
          <ButtonLink href="/onboarding" variant="primary">Open setup checklist</ButtonLink>
        </Card>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Active projects" value={st.active_projects} sub={`${st.total_projects} total · ${st.paused_projects} paused`} href="/projects" />
        <Stat label="Contacts found" value={st.contacts} sub={`${st.qualified} qualified`} href="/contacts" />
        <Stat label="Awaiting approval" value={st.awaiting_approval} sub={`${st.drafts} drafts prepared`} href="/approvals" />
        <Stat label="Emails sent" value={st.sent} sub={`${st.followups} follow-ups pending`} href="/outbox" />
        <Stat label="Replies" value={st.replies} sub={`${st.positive_replies} positive`} href="/inbox" />
        <Stat label="Meetings / interviews" value={st.meetings} sub="from classified replies" href="/inbox?filter=meetings" />
        <Stat label="AI tokens this month" value={Number(st.tokens_month).toLocaleString()} sub={st.unreported_usage_calls ? `${st.unreported_usage_calls} calls without provider usage data` : "provider-reported"} href="/agents" />
        <Stat label="API spend this month" value={usd(st.api_spend_month)} sub="application-estimated (OpenAI API only)" href="/analytics" />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-[1fr_360px]">
        <Card>
          <CardHeader title="Your projects" action={<Link href="/projects" className="text-xs text-muted hover:text-fg">All projects</Link>} />
          {!projects.length ? (
            <Empty icon={<FolderKanban size={22} />} title="No projects yet" action={<ButtonLink href="/projects/new" variant="primary">Create your first project</ButtonLink>}>
              A project holds an objective, a master prompt, files, contacts and its own agent.
            </Empty>
          ) : (
            <Table>
              <thead><tr><th className={th}>Project</th><th className={th}>Status</th><th className={th}>Contacts</th><th className={th}>Sent</th><th className={th}>Replies</th><th className={th}>Current step</th><th className={th}></th></tr></thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={p.id} className="hover:bg-panel-2/50">
                    <td className={td}>
                      <Link href={`/projects/${p.id}`} className="font-medium hover:text-accent">{p.title}</Link>
                      <div className="mt-0.5 text-[11px] text-muted">{label(p.type)} · {label(p.execution_config?.provider)} · {ago(p.last_activity_at ?? p.created_at)}</div>
                    </td>
                    <td className={td}>
                      <Badge tone={statusTone(p.run_status === "running" ? "running" : p.status)}>{p.run_status === "running" ? <><Dot tone="ok" pulse /> Running</> : label(p.status)}</Badge>
                      {p.pending_approval > 0 && <div className="mt-1"><Badge tone="warn">{p.pending_approval} to review</Badge></div>}
                    </td>
                    <td className={`${td} tabular-nums`}>{p.contacts}<span className="text-muted"> / {p.qualified} q</span></td>
                    <td className={`${td} tabular-nums`}>{p.sent}</td>
                    <td className={`${td} tabular-nums`}>{p.replies}</td>
                    <td className={`${td} max-w-56 text-xs text-muted`}>{p.current_step ?? "—"}</td>
                    <td className={`${td} text-right`}>
                      {p.status === "active" ? (
                        <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "pause" }} variant="ghost">Pause</ActionButton>
                      ) : p.status !== "archived" && p.status !== "completed" ? (
                        <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "start" }} variant="ghost">{p.run_status === "paused" ? "Resume" : "Start"}</ActionButton>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
        <Card className="max-h-[560px] overflow-y-auto">
          <CardHeader title="Live agent activity" action={<Link href="/activity" className="text-xs text-muted hover:text-fg">Activity log</Link>} />
          <LiveFeed initial={events as unknown as FeedEvent[]} compact max={30} />
        </Card>
      </div>

      <Card className="mt-4 flex flex-wrap items-center gap-x-8 gap-y-2 px-4 py-2.5 text-xs text-muted">
        <span className="flex items-center gap-2"><Dot tone={accounts.some((a) => a.status === "connected") ? "ok" : "neutral"} />{accounts.length ? accounts.map((a) => `${a.provider === "mock" ? "Simulated" : "Gmail"} ${a.email} (${a.status})`).join(", ") : "No mailbox connected"}</span>
        <span className="flex items-center gap-2"><Dot tone={worker.online ? "ok" : "err"} />{worker.online ? `Worker online (${worker.workers.find((w) => w.online)?.worker_id})` : "Worker offline — queued work waits safely"}</span>
        <span>Queue: {worker.queue.queued} queued · {worker.queue.running} running{worker.queue.failed_24h ? ` · ${worker.queue.failed_24h} failed (24h)` : ""}</span>
      </Card>
    </>
  );
}
