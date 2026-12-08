import Link from "next/link";
import { FolderKanban, Plus } from "lucide-react";
import { db, listProjects } from "@atlas/core";
import { runControlAction } from "@/app/actions";
import { ActionButton } from "@/components/action-form";
import { Badge, ButtonLink, Card, cn, Empty, PageHeader, Table, td, th, wideOnly } from "@/components/ui";
import { ago, label, statusTone } from "@/lib/format";
import { requireSession } from "@/lib/session";

const WF: Record<string, string> = { outreach: "Outreach", research: "Research", opportunities: "Opportunities" };
export const metadata = { title: "Projects" };

export default async function Projects({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const s = await requireSession();
  const { archived } = await searchParams;
  const projects = await listProjects(db(), s.workspaceId, { includeArchived: archived === "1" });
  return (
    <>
      <PageHeader title="Projects" actions={<>
        <ButtonLink href={archived === "1" ? "/projects" : "/projects?archived=1"} variant="ghost">{archived === "1" ? "Hide archived" : "Show archived"}</ButtonLink>
        <ButtonLink href="/projects/new" variant="primary"><Plus size={14} /> New project</ButtonLink>
      </>} />
      <Card>
        {!projects.length ? (
          <Empty icon={<FolderKanban size={22} />} title="No projects yet" action={<ButtonLink href="/projects/new" variant="primary">New project</ButtonLink>} />
        ) : (
          <Table>
            <thead><tr>{["Project", "Status", "Found", "Sent", "Replies", "Last activity", ""].map((h, i) => <th key={h} className={cn(th, i >= 2 && i <= 5 && wideOnly)}>{h || <span className="sr-only">Actions</span>}</th>)}</tr></thead>
            <tbody>
              {projects.map((p) => {
                const running = p.run_status === "running" || p.run_status === "queued";
                return (
                  <tr key={p.id} className="hover:bg-panel-2">
                    <td className={td}><Link href={`/projects/${p.id}`} className="font-medium hover:text-accent">{p.title}</Link><span className="ml-2 text-xs text-muted">{WF[p.workflow] ?? ""}</span>{p.pending_approval > 0 && <Link href="/approvals" className="ml-2"><Badge tone="accent">{p.pending_approval} to review</Badge></Link>}</td>
                    <td className={td}><Badge tone={statusTone(running ? "running" : p.status)}>{running ? "Working" : label(p.status)}</Badge></td>
                    <td className={`${td} ${wideOnly} tabular-nums`}>{p.workflow === "outreach" ? p.contacts : p.results}</td>
                    <td className={`${td} ${wideOnly} tabular-nums`}>{p.workflow === "outreach" ? p.sent : "–"}</td>
                    <td className={`${td} ${wideOnly} tabular-nums`}>{p.workflow === "outreach" ? p.replies : "–"}</td>
                    <td className={`${td} ${wideOnly} text-xs text-muted`}>{ago(p.last_activity_at ?? p.created_at)}</td>
                    <td className={`${td} text-right`}>
                      {p.status === "active" ? <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "pause" }} variant="ghost">Pause</ActionButton>
                        : p.status === "archived" ? <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "unarchive" }} variant="ghost">Unarchive</ActionButton>
                        : <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "start" }} variant="ghost">{p.run_status === "paused" ? "Resume" : p.run_status ? "Run again" : "Start"}</ActionButton>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
