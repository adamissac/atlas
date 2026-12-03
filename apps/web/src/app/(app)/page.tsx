import Link from "next/link";
import { ChevronRight, FolderKanban, Plus } from "lucide-react";
import { chatGPTStatus, db, listAIConnections, listEmailAccounts, listEvents, listProjects, overviewStats, workerStatus } from "@atlas/core";
import { runControlAction } from "@/app/actions";
import { ActionButton } from "@/components/action-form";
import { LiveFeed, type FeedEvent } from "@/components/live-feed";
import { Badge, ButtonLink, Card, CardHeader, Dot, Empty, PageHeader, StatStrip, type Tone } from "@/components/ui";
import { ago, label, statusTone } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Home" };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default async function HomePage() {
  const s = await requireSession();
  const sql = db();
  const [st, projects, events, worker, accounts, conns, [me]] = await Promise.all([
    overviewStats(sql, s.workspaceId), listProjects(sql, s.workspaceId), listEvents(sql, s.workspaceId, { limit: 10 }), workerStatus(sql),
    listEmailAccounts(sql, s.workspaceId), listAIConnections(sql, s.workspaceId),
    sql`select (select count(*)::int from documents where workspace_id = ${s.workspaceId} and is_default_resume) as resumes,
      (select count(*)::int from profile_facts where workspace_id = ${s.workspaceId} and status = 'pending_review') as unchecked`,
  ]);
  const aiOk = chatGPTStatus(conns).status === "connected" || conns.some((c) => c.provider === "openai_api" && c.status === "connected");

  // Everything that waits on the owner, most urgent first.
  const todo: { tone: Tone; text: string; href: string; go: string }[] = [];
  if (st.awaiting_approval) todo.push({ tone: "accent", text: `${plural(st.awaiting_approval, "email is", "emails are")} waiting for your OK`, href: "/approvals", go: "Review" });
  if (st.unassigned_threads) todo.push({ tone: "accent", text: `${plural(st.unassigned_threads, "reply needs", "replies need")} a project`, href: "/inbox", go: "Open inbox" });
  if (!accounts.length) todo.push({ tone: "warn", text: "Gmail isn't connected, so nothing can be sent", href: "/integrations", go: "Connect" });
  if (!aiOk) todo.push({ tone: "warn", text: "AI isn't connected, so research can't run", href: "/integrations", go: "Connect" });
  if (!me.resumes) todo.push({ tone: "warn", text: "No résumé yet, so emails can't mention your real work", href: "/profile", go: "Add it" });
  if (me.unchecked) todo.push({ tone: "accent", text: `${plural(me.unchecked, "fact", "facts")} from your résumé to check before the AI uses ${me.unchecked === 1 ? "it" : "them"}`, href: "/profile", go: "Check" });
  if (!worker.macOnline) {
    todo.push(worker.cloudOnline
      ? { tone: "neutral", text: "Your Mac is off. Mail and sending still run; research on your ChatGPT plan waits for it", href: "/settings#diagnostics", go: "Details" }
      : { tone: "err", text: "Atlas isn't running anywhere, so research, mail and sending wait", href: "/settings#diagnostics", go: "Details" });
  }

  return (
    <>
      <PageHeader title="Home" actions={<ButtonLink href="/projects/new" variant="primary"><Plus size={14} /> New project</ButtonLink>} />

      <Card className="mb-4">
        <CardHeader title="Needs you" />
        {!todo.length ? (
          <p className="px-4 py-4 text-[13px] text-muted">Nothing needs you right now</p>
        ) : (
          <ul className="divide-y divide-line">
            {todo.map((t) => (
              <li key={t.text}>
                <Link href={t.href} className="flex min-h-12 items-center gap-3 px-4 py-2 text-[13px] hover:bg-panel-2">
                  <Dot tone={t.tone} />
                  <span className="min-w-0 flex-1">{t.text}</span>
                  <span className="flex shrink-0 items-center gap-1 text-muted">{t.go} <ChevronRight size={14} /></span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="mb-4">
        <StatStrip items={[{ label: "Emails sent", value: st.sent, href: "/approvals?view=sent" }, { label: "Replies", value: st.replies, href: "/inbox" }, { label: "People found", value: st.contacts, href: "/contacts" }]} />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <Card>
          <CardHeader title="Projects" action={<Link href="/projects" className="text-xs text-muted hover:text-fg">See all</Link>} />
          {!projects.length ? (
            <Empty icon={<FolderKanban size={20} />} title="No projects yet" action={<ButtonLink href="/projects/new" variant="primary">Create a project</ButtonLink>} />
          ) : (
            <ul className="divide-y divide-line">
              {projects.map((p) => {
                const running = p.run_status === "running" || p.run_status === "queued";
                return (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                    <div className="min-w-0 flex-1 basis-48">
                      <Link href={`/projects/${p.id}`} className="text-[13px] font-medium hover:text-accent">{p.title}</Link>
                      <div className="truncate text-xs text-muted">{p.contacts} found · {p.sent} sent · {p.replies} replies · {ago(p.last_activity_at ?? p.created_at)}</div>
                    </div>
                    {p.pending_approval > 0 && <Link href="/approvals"><Badge tone="accent">{p.pending_approval} to review</Badge></Link>}
                    <Badge tone={statusTone(running ? "running" : p.status)}>{running ? "Working" : label(p.status)}</Badge>
                    {p.status === "active"
                      ? <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "pause" }} variant="ghost">Pause</ActionButton>
                      : p.status !== "archived" && <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "start" }} variant="ghost">{p.run_status === "paused" ? "Resume" : p.run_status ? "Run again" : "Start"}</ActionButton>}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <Card className="max-h-[480px] overflow-y-auto">
          <CardHeader title="Recent activity" action={<Link href="/activity" className="text-xs text-muted hover:text-fg">See all</Link>} />
          <LiveFeed initial={events as unknown as FeedEvent[]} compact max={10} />
        </Card>
      </div>
    </>
  );
}
