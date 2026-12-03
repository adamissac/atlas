import Link from "next/link";
import { FolderKanban, Plus } from "lucide-react";
import { db, listEmailAccounts, listEvents, listProjects, overviewStats, workerStatus } from "@atlas/core";
import { runControlAction } from "@/app/actions";
import { ActionButton } from "@/components/action-form";
import { LiveFeed, type FeedEvent } from "@/components/live-feed";
import { Badge, ButtonLink, Card, CardHeader, Dot, Empty, PageHeader, Stat } from "@/components/ui";
import { ago, label, statusTone } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Overview" };

export default async function Overview() {
  const s = await requireSession();
  const sql = db();
  const [st, projects, events, worker, accounts] = await Promise.all([
    overviewStats(sql, s.workspaceId), listProjects(sql, s.workspaceId), listEvents(sql, s.workspaceId, { limit: 30 }), workerStatus(sql, s.workspaceId), listEmailAccounts(sql, s.workspaceId),
  ]);
  const needsSetup = !accounts.length || !worker.online;
  return (
    <>
      <PageHeader title="Overview" actions={<ButtonLink href="/projects/new" variant="primary"><Plus size={14} /> New project</ButtonLink>} />
      {needsSetup && (
        <Card className="mb-5 flex items-center justify-between gap-4 px-4 py-3">
          <span className="text-[13px]">{!worker.online ? "The worker isn't running, so agents are paused." : "Connect your email to send and get replies."}</span>
          <ButtonLink href="/settings" variant="secondary">Finish setup</ButtonLink>
        </Card>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Need your OK" value={st.awaiting_approval} href="/approvals" />
        <Stat label="Emails sent" value={st.sent} href="/approvals?view=sent" />
        <Stat label="Replies" value={st.replies} sub={st.positive_replies ? `${st.positive_replies} positive` : undefined} href="/inbox" />
        <Stat label="People found" value={st.contacts} href="/contacts" />
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-[1fr_340px]">
        <Card>
          <CardHeader title="Projects" action={<Link href="/projects" className="text-xs text-muted hover:text-fg">See all</Link>} />
          {!projects.length ? (
            <Empty icon={<FolderKanban size={22} />} title="No projects yet" action={<ButtonLink href="/projects/new" variant="primary">Create a project</ButtonLink>} />
          ) : (
            <ul className="divide-y divide-line">
              {projects.map((p) => {
                const running = p.run_status === "running" || p.run_status === "queued";
                return (
                  <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <Link href={`/projects/${p.id}`} className="text-[13px] font-medium hover:text-accent">{p.title}</Link>
                      <div className="truncate text-xs text-muted">{p.contacts} found · {p.sent} sent · {p.replies} replies · {ago(p.last_activity_at ?? p.created_at)}</div>
                    </div>
                    {p.pending_approval > 0 && <Link href="/approvals"><Badge tone="warn">{p.pending_approval} to review</Badge></Link>}
                    <Badge tone={statusTone(running ? "running" : p.status)}>{running ? <><Dot tone="ok" pulse /> Working</> : label(p.status)}</Badge>
                    {p.status === "active"
                      ? <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "pause" }} variant="ghost">Pause</ActionButton>
                      : p.status !== "archived" && <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "start" }} variant="ghost">{p.run_status === "paused" ? "Resume" : p.run_status ? "Run again" : "Start"}</ActionButton>}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <Card className="max-h-[520px] overflow-y-auto">
          <CardHeader title="Activity" action={<Link href="/activity" className="text-xs text-muted hover:text-fg">See all</Link>} />
          <LiveFeed initial={events as unknown as FeedEvent[]} compact max={30} />
        </Card>
      </div>
    </>
  );
}
