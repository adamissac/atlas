import Link from "next/link";
import { Send } from "lucide-react";
import { db } from "@atlas/core";
import { Badge, Card, CardHeader, Empty, Notice, PageHeader, Table, td, th } from "@/components/ui";
import { dateTime, label, statusTone } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Outbox" };

export default async function Outbox() {
  const s = await requireSession();
  const sql = db();
  const [jobs, sent, followups] = await Promise.all([
    sql`select o.*, v.to_email, v.subject, a.email as account_email, a.provider, p.title as project_title, d.project_id
      from outbox_jobs o join draft_versions v on v.id = o.draft_version_id join email_accounts a on a.id = o.email_account_id join email_drafts d on d.id = o.draft_id join projects p on p.id = d.project_id
      where o.workspace_id = ${s.workspaceId} order by o.created_at desc limit 200`,
    sql`select s.*, p.title as project_title from sent_messages s left join projects p on p.id = s.project_id where s.workspace_id = ${s.workspaceId} and s.source = 'atlas' order by s.sent_at desc limit 200`,
    sql`select f.*, c.full_name, p.title as project_title from follow_up_tasks f left join contacts c on c.id = f.contact_id join projects p on p.id = f.project_id
      where f.workspace_id = ${s.workspaceId} and f.status = 'pending' order by f.due_at limit 100`,
  ]);
  const uncertain = jobs.filter((j) => j.status === "uncertain");
  return (
    <>
      <PageHeader crumb="Operations / Outbox" title="Outbox" sub="Every send is a durable, idempotent job. Ambiguous results are reconciled against your mailbox before any retry." />
      {uncertain.length > 0 && <div className="mb-4"><Notice tone="warn" title={`${uncertain.length} send(s) with unknown outcome`}>The provider did not confirm these. Atlas searches your Sent folder for the Atlas Message-ID and will not resend until it is sure the email was not delivered.</Notice></div>}
      <Card>
        <CardHeader title="Send and draft jobs" />
        {!jobs.length ? <Empty icon={<Send size={22} />} title="No outbound jobs">Approved emails you send, and drafts you save to your mailbox, appear here.</Empty> : (
          <Table>
            <thead><tr>{["Created", "Action", "To", "Subject", "Project", "Account", "Status", "Attempts", "Provider ID / error"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td className={`${td} text-xs`}>{dateTime(j.created_at)}</td>
                  <td className={`${td} text-xs`}>{j.action === "send" ? "Send" : "Save draft"}</td>
                  <td className={`${td} text-xs`}>{j.to_email}</td>
                  <td className={`${td} max-w-56 truncate text-xs`}><Link href={`/projects/${j.project_id}?tab=emails&draft=${j.draft_id}`} className="hover:text-accent">{j.subject}</Link></td>
                  <td className={`${td} text-xs`}>{j.project_title}</td>
                  <td className={`${td} text-xs`}>{j.provider === "mock" ? "Simulated" : "Gmail"} {j.account_email}</td>
                  <td className={td}><Badge tone={statusTone(j.status)}>{label(j.status)}</Badge></td>
                  <td className={`${td} tabular-nums`}>{j.attempts}</td>
                  <td className={`${td} max-w-64 truncate font-mono text-[11px] text-muted`}>{j.last_error ?? j.provider_message_id ?? j.provider_draft_id ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Sent by Atlas" />
          {!sent.length ? <Empty title="Nothing sent yet" /> : (
            <Table><thead><tr>{["Sent", "To", "Subject", "Project"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>{sent.map((m) => <tr key={m.id}><td className={`${td} text-xs`}>{dateTime(m.sent_at)}</td><td className={`${td} text-xs`}>{m.to_email_normalized}</td><td className={`${td} max-w-56 truncate text-xs`}>{m.subject}</td><td className={`${td} text-xs`}>{m.project_title ?? "—"}</td></tr>)}</tbody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader title="Scheduled follow-ups" sub="A follow-up draft is prepared (never sent) when due, unless the contact replied." />
          {!followups.length ? <Empty title="No follow-ups scheduled" /> : (
            <Table><thead><tr>{["Due", "Contact", "Project"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>{followups.map((f) => <tr key={f.id}><td className={`${td} text-xs`}>{dateTime(f.due_at)}</td><td className={`${td} text-xs`}>{f.full_name ?? "—"}</td><td className={`${td} text-xs`}>{f.project_title}</td></tr>)}</tbody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
