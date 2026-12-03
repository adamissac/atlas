import Link from "next/link";
import { FolderKanban, Plus } from "lucide-react";
import { db, listProjects } from "@atlas/core";
import { runControlAction } from "@/app/actions";
import { ActionButton } from "@/components/action-form";
import { Badge, ButtonLink, Card, Empty, PageHeader, Table, td, th } from "@/components/ui";
import { ago, date, label, statusTone } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Projects" };

export default async function Projects({ searchParams }: { searchParams: Promise<{ archived?: string }> }) {
  const s = await requireSession();
  const { archived } = await searchParams;
  const projects = await listProjects(db(), s.workspaceId, { includeArchived: archived === "1" });
  return (
    <>
      <PageHeader title="Projects" sub="Each project has its own objective, prompt, files, contacts and agent state." actions={<>
        <ButtonLink href={archived === "1" ? "/projects" : "/projects?archived=1"} variant="ghost">{archived === "1" ? "Hide archived" : "Show archived"}</ButtonLink>
        <ButtonLink href="/projects/new" variant="primary"><Plus size={14} /> New project</ButtonLink>
      </>} />
      <Card>
        {!projects.length ? (
          <Empty icon={<FolderKanban size={22} />} title="No projects" action={<ButtonLink href="/projects/new" variant="primary">New project</ButtonLink>}>Start from a template such as Undergraduate Research or Customer Discovery.</Empty>
        ) : (
          <Table>
            <thead><tr>{["Project", "Type", "Objective", "Provider", "Status", "Contacts", "Sent", "Replies", "Current step", "Last activity", ""].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {projects.map((p) => (
                <tr key={p.id} className="hover:bg-panel-2/50">
                  <td className={td}><Link href={`/projects/${p.id}`} className="font-medium hover:text-accent">{p.title}</Link><div className="text-[11px] text-muted">Created {date(p.created_at)}</div></td>
                  <td className={`${td} text-xs`}>{label(p.type)}</td>
                  <td className={`${td} max-w-64 text-xs text-muted`}><span className="line-clamp-2">{p.objective || "—"}</span></td>
                  <td className={`${td} text-xs`}>{label(p.execution_config?.provider)}</td>
                  <td className={td}><Badge tone={statusTone(p.status)}>{label(p.status)}</Badge>{p.run_stop_reason && p.status !== "active" && <div className="mt-1 max-w-48 text-[11px] text-muted">{p.run_stop_reason}</div>}</td>
                  <td className={`${td} tabular-nums`}>{p.contacts}</td>
                  <td className={`${td} tabular-nums`}>{p.sent}</td>
                  <td className={`${td} tabular-nums`}>{p.replies}</td>
                  <td className={`${td} max-w-48 text-xs text-muted`}>{p.current_step ?? "—"}</td>
                  <td className={`${td} text-xs text-muted`}>{ago(p.last_activity_at)}</td>
                  <td className={`${td} text-right`}>
                    {p.status === "active" ? <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "pause" }} variant="ghost">Pause</ActionButton>
                      : p.status === "archived" ? <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "unarchive" }} variant="ghost">Unarchive</ActionButton>
                      : <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "start" }} variant="ghost">{p.run_status === "paused" ? "Resume" : "Start"}</ActionButton>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
