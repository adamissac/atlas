import Link from "next/link";
import { Send } from "lucide-react";
import { db } from "@atlas/core";
import { Badge, Card, CardHeader, Empty, Notice, PageHeader } from "@/components/ui";
import { ago, date } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Outbox" };

const STATUS: Record<string, [string, "ok" | "warn" | "err" | "neutral"]> = {
  pending: ["Waiting", "neutral"], processing: ["Sending", "neutral"], succeeded: ["Done", "ok"], failed: ["Failed", "err"], uncertain: ["Checking", "warn"], cancelled: ["Cancelled", "neutral"],
};

export default async function Outbox() {
  const s = await requireSession();
  const sql = db();
  const [jobs, followups] = await Promise.all([
    sql`select o.id, o.action, o.status, o.last_error, o.created_at, o.updated_at, o.draft_id, v.to_email, v.subject, p.title as project_title, d.project_id
      from outbox_jobs o join draft_versions v on v.id = o.draft_version_id join email_drafts d on d.id = o.draft_id join projects p on p.id = d.project_id
      where o.workspace_id = ${s.workspaceId} order by o.created_at desc limit 200`,
    sql`select f.id, f.due_at, c.full_name, p.title as project_title from follow_up_tasks f left join contacts c on c.id = f.contact_id join projects p on p.id = f.project_id
      where f.workspace_id = ${s.workspaceId} and f.status = 'pending' order by f.due_at limit 100`,
  ]);
  const uncertain = jobs.filter((j) => j.status === "uncertain").length;
  return (
    <>
      <PageHeader title="Outbox" sub="Emails being sent and already sent." />
      {uncertain > 0 && <div className="mb-4"><Notice tone="warn">{uncertain} email{uncertain > 1 ? "s" : ""} didn't confirm. Atlas is checking your Sent folder and won't resend unless it's sure it didn't go out.</Notice></div>}
      <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
        <Card>
          {!jobs.length ? <Empty icon={<Send size={22} />} title="Nothing sent yet">Emails you approve and send show up here.</Empty> : (
            <ul className="divide-y divide-line">
              {jobs.map((j) => {
                const [txt, tone] = STATUS[j.status] ?? [j.status, "neutral"];
                return (
                  <li key={j.id}>
                    <Link href={`/projects/${j.project_id}?tab=emails&draft=${j.draft_id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-panel-2/60">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px]"><span className="font-medium">{j.to_email}</span> <span className="text-muted">· {j.subject}</span></div>
                        <div className="truncate text-xs text-muted">{j.action === "send" ? "Email" : "Saved to Gmail drafts"} · {j.project_title}{j.status === "failed" && j.last_error ? <span className="text-err"> · {j.last_error}</span> : null}</div>
                      </div>
                      <Badge tone={tone}>{j.action === "send" && j.status === "succeeded" ? "Sent" : txt}</Badge>
                      <span className="w-14 text-right text-xs text-muted">{ago(j.updated_at)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <Card className="self-start">
          <CardHeader title="Follow-ups coming up" />
          {!followups.length ? <p className="px-4 py-3 text-xs text-muted">None scheduled.</p> : (
            <ul className="divide-y divide-line text-xs">
              {followups.map((f) => <li key={f.id} className="flex justify-between gap-2 px-4 py-2"><span className="truncate">{f.full_name ?? "—"} <span className="text-muted">· {f.project_title}</span></span><span className="text-muted">{date(f.due_at)}</span></li>)}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
