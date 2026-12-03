import Link from "next/link";
import * as core from "@atlas/core";
import { markNotificationsReadAction } from "@/app/actions";
import { ActionButton, Submit } from "@/components/action-form";
import { LiveFeed, type FeedEvent } from "@/components/live-feed";
import { Badge, Card, cn, Empty, Input, PageHeader, Select, Table, td, th } from "@/components/ui";
import { ago, dateTime, label } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Activity log" };

export default async function Activity({ searchParams }: { searchParams: Promise<{ view?: string; project?: string; type?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const sql = core.db();
  const view = sp.view === "notifications" ? "notifications" : sp.view === "audit" ? "audit" : "events";
  const projects = await core.listProjects(sql, s.workspaceId, { includeArchived: true });
  return (
    <>
      <PageHeader crumb="Operations / Activity log" title="Activity log" sub="Everything agents and you did, in order. Secrets and tokens are never logged." />
      <div className="mb-4 flex gap-1 text-[13px]">
        {(["events", "notifications", "audit"] as const).map((v) => <Link key={v} href={`/activity?view=${v}`} className={cn("rounded-md px-3 py-1.5", v === view ? "bg-accent-soft font-medium" : "text-muted hover:text-fg")}>{v === "events" ? "Agent events" : v === "notifications" ? "Notifications" : "Audit trail"}</Link>)}
      </div>
      {view === "events" && (
        <>
          <form className="mb-4 flex flex-wrap gap-2" action="/activity">
            <Select name="project" defaultValue={sp.project ?? ""} className="w-56"><option value="">All projects</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</Select>
            <Input name="type" defaultValue={sp.type} placeholder="Event type, e.g. email.* or draft.created" className="w-72" />
            <Submit variant="secondary">Filter</Submit>
          </form>
          <Card>
            <LiveFeed key={`${sp.project}-${sp.type}`} initial={(await core.listEvents(sql, s.workspaceId, { projectId: sp.project || undefined, type: sp.type || undefined, limit: 200 })) as unknown as FeedEvent[]} projectId={sp.project || undefined} showDebug max={300} />
          </Card>
        </>
      )}
      {view === "notifications" && <Notifications ws={s.workspaceId} />}
      {view === "audit" && <Audit ws={s.workspaceId} />}
    </>
  );
}

async function Notifications({ ws }: { ws: string }) {
  const rows = await core.db()`select * from notifications where workspace_id = ${ws} order by created_at desc limit 200`;
  return (
    <Card>
      <div className="flex justify-end border-b border-line p-2"><ActionButton action={markNotificationsReadAction} variant="ghost">Mark all read</ActionButton></div>
      {!rows.length ? <Empty title="No notifications" /> : (
        <ul className="divide-y divide-line">
          {rows.map((n) => (
            <li key={n.id} className={cn("px-4 py-3", !n.read_at && "bg-accent-soft/40")}>
              <div className="flex items-center justify-between gap-2 text-[13px]"><span className={cn(!n.read_at && "font-medium")}>{n.link ? <Link href={n.link} className="hover:text-accent">{n.title}</Link> : n.title}</span><span className="text-[11px] text-muted">{ago(n.created_at)}</span></div>
              {n.body && <p className="mt-0.5 text-xs text-muted">{n.body}</p>}
              <Badge className="mt-1">{label(n.kind)}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

async function Audit({ ws }: { ws: string }) {
  const rows = await core.db()`select a.*, u.email from audit_logs a left join users u on u.id = a.user_id where a.workspace_id = ${ws} order by a.id desc limit 300`;
  return (
    <Card>
      {!rows.length ? <Empty title="No audit entries" /> : (
        <Table className="text-xs">
          <thead><tr>{["When", "Who", "Action", "Entity", "Details"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((a) => <tr key={a.id}><td className={td}>{dateTime(a.created_at)}</td><td className={td}>{a.email ?? "system"}</td><td className={`${td} font-mono`}>{a.action}</td><td className={td}>{a.entity ?? "—"} <span className="font-mono text-muted">{String(a.entity_id ?? "").slice(0, 8)}</span></td><td className={`${td} max-w-96 truncate font-mono text-muted`}>{Object.keys(a.metadata ?? {}).length ? JSON.stringify(a.metadata) : ""}</td></tr>)}</tbody>
        </Table>
      )}
    </Card>
  );
}
