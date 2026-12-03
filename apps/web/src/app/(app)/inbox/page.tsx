import Link from "next/link";
import { Inbox as InboxIcon } from "lucide-react";
import * as core from "@atlas/core";
import { assignThreadAction, createReplyDraftAction, emailAccountAction, markThreadReadAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Badge, Card, cn, Empty, Input, Notice, PageHeader, Select, Textarea } from "@/components/ui";
import { ago, dateTime } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Unified inbox" };
const FILTERS = [
  ["all", "All conversations"], ["unread", "Unread"], ["replies", "Has replies"], ["positive", "Positive replies"], ["meetings", "Meetings & interviews"],
  ["review", "Needs review"], ["unassigned", "Unassigned"],
] as const;

export default async function Inbox({ searchParams }: { searchParams: Promise<{ filter?: string; project?: string; thread?: string; q?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const sql = core.db();
  const filter = sp.filter ?? "all";
  const [projects, accounts] = await Promise.all([core.listProjects(sql, s.workspaceId, { includeArchived: true }), core.listEmailAccounts(sql, s.workspaceId)]);
  const q = sp.q?.trim();
  const threads = await sql`
    select t.id, t.subject, t.last_message_at, t.needs_review, a.email as account_email,
      (select coalesce(m.from_name, m.from_email) from email_messages m where m.thread_id = t.id order by m.sent_at desc limit 1) as last_from,
      (select m.snippet from email_messages m where m.thread_id = t.id order by m.sent_at desc limit 1) as snippet,
      (select m.classification from email_messages m where m.thread_id = t.id and m.direction = 'inbound' order by m.sent_at desc limit 1) as classification,
      (select bool_or(m.is_unread) from email_messages m where m.thread_id = t.id) as unread,
      (select array_agg(p.title) from thread_project_links l join projects p on p.id = l.project_id where l.thread_id = t.id) as projects
    from email_threads t join email_accounts a on a.id = t.account_id
    where t.workspace_id = ${s.workspaceId}
      ${sp.project ? sql`and exists (select 1 from thread_project_links l where l.thread_id = t.id and l.project_id = ${sp.project})` : sql``}
      ${filter === "unread" ? sql`and exists (select 1 from email_messages m where m.thread_id = t.id and m.is_unread)` : sql``}
      ${filter === "replies" ? sql`and exists (select 1 from email_messages m where m.thread_id = t.id and m.direction = 'inbound')` : sql``}
      ${filter === "positive" ? sql`and exists (select 1 from email_messages m where m.thread_id = t.id and m.classification in ${sql(core.POSITIVE)})` : sql``}
      ${filter === "meetings" ? sql`and exists (select 1 from email_messages m where m.thread_id = t.id and m.classification in ('meeting_invitation','interview_invitation'))` : sql``}
      ${filter === "review" ? sql`and t.needs_review` : sql``}
      ${filter === "unassigned" ? sql`and not exists (select 1 from thread_project_links l where l.thread_id = t.id)` : sql``}
      ${q ? sql`and (t.subject ilike ${"%" + q + "%"} or exists (select 1 from email_messages m where m.thread_id = t.id and (m.from_email ilike ${"%" + q + "%"} or m.body_text ilike ${"%" + q + "%"})))` : sql``}
    order by t.last_message_at desc nulls last limit 200`;
  const selected = sp.thread ?? threads[0]?.id;
  const qs = (o: Record<string, string | undefined>) => "/inbox?" + new URLSearchParams(Object.entries({ filter, project: sp.project, q, ...o }).filter(([, v]) => v) as [string, string][]).toString();

  return (
    <>
      <PageHeader crumb="Workspace / Unified inbox" title="Unified inbox" sub="Only conversations relevant to your projects are imported — Atlas does not copy your whole mailbox." />
      {!accounts.length && <div className="mb-4"><Notice tone="warn">No mailbox connected. <Link href="/integrations" className="underline">Connect Gmail</Link> to sync sent emails and replies.</Notice></div>}
      <div className="grid gap-4 lg:grid-cols-[200px_340px_1fr]">
        <div className="space-y-4">
          <nav className="space-y-0.5 text-[13px]">
            {FILTERS.map(([k, l]) => <Link key={k} href={qs({ filter: k, thread: undefined })} className={cn("block rounded-md px-2 py-1.5", k === filter ? "bg-accent-soft font-medium" : "text-muted hover:text-fg")}>{l}</Link>)}
          </nav>
          <div>
            <div className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wide text-muted">Projects</div>
            <Link href={qs({ project: undefined, thread: undefined })} className={cn("block rounded-md px-2 py-1 text-[13px]", !sp.project ? "font-medium" : "text-muted hover:text-fg")}>Any project</Link>
            {projects.map((p) => <Link key={p.id} href={qs({ project: p.id, thread: undefined })} className={cn("block truncate rounded-md px-2 py-1 text-[13px]", sp.project === p.id ? "bg-accent-soft font-medium" : "text-muted hover:text-fg")}>{p.title}</Link>)}
          </div>
          {accounts.map((a) => (
            <ActionButton key={a.id} action={emailAccountAction} hidden={{ accountId: a.id, op: "sync" }} variant="ghost" className="w-full" title={`Last sync ${ago(a.last_incremental_at)}`}>Sync {a.email}</ActionButton>
          ))}
        </div>

        <Card className="max-h-[80vh] overflow-y-auto">
          <form className="border-b border-line p-2" action="/inbox">
            <input type="hidden" name="filter" value={filter} />{sp.project && <input type="hidden" name="project" value={sp.project} />}
            <Input name="q" defaultValue={q} placeholder="Search subject, sender, text…" />
          </form>
          {!threads.length ? <Empty icon={<InboxIcon size={22} />} title="No conversations" /> : (
            <ul className="divide-y divide-line">
              {threads.map((t) => (
                <li key={t.id}>
                  <Link href={qs({ thread: t.id })} className={cn("block px-3 py-2.5 hover:bg-panel-2/60", t.id === selected && "bg-accent-soft")}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={cn("truncate text-[13px]", t.unread && "font-semibold")}>{t.last_from}</span>
                      <span className="shrink-0 text-[11px] text-muted">{ago(t.last_message_at)}</span>
                    </div>
                    <div className={cn("truncate text-xs", t.unread ? "text-fg" : "text-muted")}>{t.subject || "(no subject)"}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {t.classification && <Badge tone={core.POSITIVE.includes(t.classification) ? "ok" : t.classification === "rejection" || t.classification === "delivery_failure" ? "err" : "neutral"}>{core.CLASSIFICATION_LABEL[t.classification as core.Classification] ?? t.classification}</Badge>}
                      {t.needs_review && <Badge tone="warn">needs review</Badge>}
                      {(t.projects ?? []).slice(0, 2).map((p: string) => <Badge key={p}>{p}</Badge>)}
                      {!t.projects?.length && <Badge tone="warn">unassigned</Badge>}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {selected ? <Thread ws={s.workspaceId} id={selected} projects={projects.map((p) => ({ id: p.id, title: p.title }))} /> : <Card><Empty title="Select a conversation" /></Card>}
      </div>
    </>
  );
}

async function Thread({ ws, id, projects }: { ws: string; id: string; projects: { id: string; title: string }[] }) {
  const sql = core.db();
  const [t] = await sql`select t.*, a.email as account_email from email_threads t join email_accounts a on a.id = t.account_id where t.id = ${id} and t.workspace_id = ${ws}`;
  if (!t) return <Card><Empty title="Conversation not found" /></Card>;
  const [messages, links] = await Promise.all([
    sql`select * from email_messages where thread_id = ${id} order by sent_at`,
    sql`select l.*, p.title from thread_project_links l join projects p on p.id = l.project_id where l.thread_id = ${id}`,
  ]);
  const linked = new Set(links.map((l) => l.project_id));
  const hasInbound = messages.some((m) => m.direction === "inbound");
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div><div className="text-[15px] font-semibold">{t.subject || "(no subject)"}</div><div className="text-xs text-muted">{t.account_email} · {messages.length} message(s)</div></div>
          {messages.some((m) => m.is_unread) && <ActionButton action={markThreadReadAction} hidden={{ threadId: id }} variant="ghost">Mark read in Atlas</ActionButton>}
        </div>
        {!messages.length && <p className="px-4 py-6 text-xs text-muted">Sent from Atlas. The message itself appears here after the next mailbox sync (queued automatically after sending).</p>}
        <div className="divide-y divide-line">
          {messages.map((m) => (
            <div key={m.id} className="px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span><span className="font-medium text-fg">{m.from_name ? `${m.from_name} <${m.from_email}>` : m.from_email}</span> <span className="text-muted">→ {(m.to_emails ?? []).join(", ")}</span></span>
                <span className="flex items-center gap-2 text-muted">{m.classification && <Badge tone={core.POSITIVE.includes(m.classification) ? "ok" : "neutral"}>{core.CLASSIFICATION_LABEL[m.classification as core.Classification] ?? m.classification} · {m.classification_source}</Badge>}{m.direction === "outbound" ? "Sent" : "Received"} {dateTime(m.sent_at)}</span>
              </div>
              <pre className="mt-2 font-sans text-[13px] leading-relaxed whitespace-pre-wrap">{m.body_text || m.snippet}</pre>
              {Array.isArray(m.attachments) && m.attachments.length > 0 && <div className="mt-2 text-[11px] text-muted">Attachments: {m.attachments.map((a: { filename: string }) => a.filename).join(", ")}</div>}
            </div>
          ))}
        </div>
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="p-4">
          <div className="mb-2 text-[13px] font-semibold">Projects</div>
          {links.length > 0 && <ul className="mb-3 space-y-1 text-xs text-muted">{links.map((l) => <li key={l.project_id}>{l.title} — linked by {l.source.replace(/_/g, " ")} (confidence {Number(l.confidence).toFixed(1)})</li>)}</ul>}
          <ActionForm action={assignThreadAction} hidden={{ threadId: id }} className="space-y-1.5">
            {projects.map((p) => <label key={p.id} className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="projectIds" value={p.id} defaultChecked={linked.has(p.id)} /> {p.title}</label>)}
            <Submit variant="secondary">Save assignment</Submit>
          </ActionForm>
        </Card>
        <Card className="p-4">
          <div className="mb-2 text-[13px] font-semibold">Reply</div>
          {!hasInbound ? <p className="text-xs text-muted">No reply received in this conversation yet.</p> : !links.length ? <p className="text-xs text-muted">Assign this conversation to a project to draft a reply.</p> : (
            <ActionForm action={createReplyDraftAction} hidden={{ threadId: id }} resetOnSuccess className="space-y-2">
              {links.length > 1 ? <Select name="projectId">{links.map((l) => <option key={l.project_id} value={l.project_id}>{l.title}</option>)}</Select> : <input type="hidden" name="projectId" value={links[0].project_id} />}
              <Textarea name="body" rows={6} placeholder="Write your reply. It goes to the approval queue first; nothing is sent until you approve and send it." required />
              <Submit>Save reply for approval</Submit>
            </ActionForm>
          )}
        </Card>
      </div>
    </div>
  );
}
