import Link from "next/link";
import { Inbox as InboxIcon, Search } from "lucide-react";
import * as core from "@atlas/core";
import { assignThreadAction, createReplyDraftAction, emailAccountAction, briefAction, markThreadReadAction, threadDoneAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { OpenAsk } from "@/components/open-ask";
import { Shown } from "@/components/selection";
import { Badge, Button, Card, cn, Empty, Input, Notice, PageHeader, SectionTabs, Segments, Select, Split, Textarea } from "@/components/ui";
import { ago, dateTime } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Inbox" };
const FILTERS = [["all", "All"], ["waiting", "Waiting on you"], ["unassigned", "No project"], ["unread", "Unread"], ["replies", "Replies"], ["positive", "Good news"], ["review", "Needs a look"]] as const;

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
      ${filter === "waiting" ? sql`and ${core.waitsOnYou(sql)}` : sql``}
      ${filter === "unassigned" ? sql`and not exists (select 1 from thread_project_links l where l.thread_id = t.id)` : sql``}
      ${q ? sql`and (t.subject ilike ${"%" + q + "%"} or exists (select 1 from email_messages m where m.thread_id = t.id and (m.from_email ilike ${"%" + q + "%"} or m.body_text ilike ${"%" + q + "%"})))` : sql``}
    order by t.last_message_at desc nulls last limit 200`;
  const selected = sp.thread ?? threads[0]?.id;
  const [{ waiting }] = await sql`select count(*)::int as waiting from email_drafts where workspace_id = ${s.workspaceId} and status = 'pending_approval'`;
  const qs = (o: Record<string, string | undefined>) => "/inbox?" + new URLSearchParams(Object.entries({ filter, project: sp.project, q, ...o }).filter(([, v]) => v) as [string, string][]).toString();

  return (
    <>
      <PageHeader title="Inbox" actions={accounts.map((a) => (
        <ActionButton key={a.id} action={emailAccountAction} hidden={{ accountId: a.id, op: "sync" }} variant="secondary" title={`${a.email} · last synced ${ago(a.last_incremental_at)}`}>Sync now</ActionButton>
      ))} />
      <SectionTabs section="inbox" active="/inbox" counts={{ "/approvals": waiting }} />
      {!accounts.length && <div className="mb-4"><Notice tone="warn"><Link href="/integrations" className="underline">Connect Gmail</Link> to see replies here.</Notice></div>}
      <Segments items={FILTERS.map(([k, l]) => ({ href: qs({ filter: k, thread: undefined }), label: l, active: k === filter }))} />
      <Split
        picked={!!sp.thread}
        back={qs({ thread: undefined })}
        cols="lg:grid-cols-[360px_minmax(0,1fr)]"
        list={
          <Card className="lg:max-h-[80vh] lg:overflow-y-auto">
            <form className="flex gap-2 border-b border-line p-2" action="/inbox">
              <input type="hidden" name="filter" value={filter} />
              <div className="min-w-0 flex-1"><Input name="q" defaultValue={q} placeholder="Search" /></div>
              <div className="w-32 shrink-0"><Select name="project" defaultValue={sp.project ?? ""} aria-label="Project"><option value="">All projects</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</Select></div>
              <Button aria-label="Search" className="shrink-0"><Search size={14} /></Button>
            </form>
            {!threads.length ? <Empty icon={<InboxIcon size={20} />} title="No conversations" /> : (
              <ul className="divide-y divide-line">
                {threads.map((t) => (
                  <li key={t.id}>
                    <Link href={qs({ thread: t.id })} className={cn("block px-4 py-3 hover:bg-panel-2", t.id === selected && "lg:bg-panel-2")}>
                      <div className="flex items-center justify-between gap-2">
                        <span className={cn("truncate text-[13px]", t.unread && "font-semibold")}>{t.last_from}</span>
                        <span className="shrink-0 text-xs text-muted">{ago(t.last_message_at)}</span>
                      </div>
                      <div className={cn("truncate text-xs", t.unread ? "text-fg" : "text-muted")}>{t.subject || "(no subject)"}</div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {t.classification && <Badge tone={core.POSITIVE.includes(t.classification) ? "ok" : t.classification === "rejection" || t.classification === "delivery_failure" ? "err" : "neutral"}>{core.CLASSIFICATION_LABEL[t.classification as core.Classification] ?? t.classification}</Badge>}
                        {t.needs_review && <Badge tone="warn">Needs a look</Badge>}
                        {(t.projects ?? []).slice(0, 2).map((p: string) => <Badge key={p}>{p}</Badge>)}
                        {!t.projects?.length && <Badge tone="accent">No project</Badge>}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        }
        detail={selected ? <><Shown threadId={selected} /><Thread ws={s.workspaceId} id={selected} projects={projects.map((p) => ({ id: p.id, title: p.title }))} /></> : <Card><Empty title="No conversation picked" /></Card>}
      />
    </>
  );
}

async function Thread({ ws, id, projects }: { ws: string; id: string; projects: { id: string; title: string }[] }) {
  const sql = core.db();
  const [t] = await sql`select t.*, a.email as account_email from email_threads t join email_accounts a on a.id = t.account_id where t.id = ${id} and t.workspace_id = ${ws}`;
  if (!t) return <Card><Empty title="Conversation not found" /></Card>;
  const [messages, links, brief] = await Promise.all([
    sql`select * from email_messages where thread_id = ${id} order by sent_at`,
    sql`select l.*, p.title from thread_project_links l join projects p on p.id = l.project_id where l.thread_id = ${id}`,
    core.getBrief(sql, ws, id),
  ]);
  const [{ waiting }] = await sql`select ${core.waitsOnYou(sql)} as waiting from email_threads t where t.id = ${id}`;
  const linked = new Set(links.map((l) => l.project_id));
  const hasInbound = messages.some((m) => m.direction === "inbound");
  return (
    <div className="space-y-4">
      {brief && (
        <Card>
          <details open className="group">
            <summary className="cursor-pointer list-none px-4 py-3 text-[13px] font-semibold">Your brief</summary>
            <div className="space-y-3 border-t border-line px-4 py-3 text-[13px]">
              <p>{brief.who}</p>
              {brief.connect.length > 0 && <div><div className="text-xs text-muted">How you connect</div><ul className="mt-1 list-disc space-y-1 pl-4">{brief.connect.map((c) => <li key={c}>{c}</li>)}</ul></div>}
              <div><div className="text-xs text-muted">Ask them</div><ul className="mt-1 list-disc space-y-1 pl-4">{brief.questions.map((q) => <li key={q}>{q}</li>)}</ul></div>
              {brief.sources.length > 0 && <p className="text-xs text-muted">{brief.sources.map((x, i) => <span key={x.url}>{i ? " · " : ""}<a href={x.url} target="_blank" rel="noreferrer" className="underline hover:text-accent">{x.title}</a></span>)}</p>}
            </div>
          </details>
        </Card>
      )}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div><div className="text-[15px] font-semibold">{t.subject || "(no subject)"}</div><div className="text-xs text-muted">{messages.length} message{messages.length === 1 ? "" : "s"}</div></div>
          <div className="flex gap-2">
            {!brief && hasInbound && linked.size > 0 && <ActionButton action={briefAction} hidden={{ threadId: id }} variant="ghost">Brief me</ActionButton>}
            {messages.some((m) => m.is_unread) && <ActionButton action={markThreadReadAction} hidden={{ threadId: id }} variant="ghost">Mark read</ActionButton>}
            {waiting ? <ActionButton action={threadDoneAction} hidden={{ threadId: id }} variant="secondary" title="Nothing more to do here until they write again">Done</ActionButton>
              : t.done_at && <ActionButton action={threadDoneAction} hidden={{ threadId: id, op: "undo" }} variant="ghost">Not done</ActionButton>}
          </div>
        </div>
        {!messages.length && <p className="px-4 py-6 text-xs text-muted">Sent. The message shows up here after the next sync.</p>}
        <div className="divide-y divide-line">
          {messages.map((m) => (
            <div key={m.id} className="px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span><span className="font-medium text-fg">{m.from_name ? `${m.from_name} <${m.from_email}>` : m.from_email}</span> <span className="text-muted">→ {(m.to_emails ?? []).join(", ")}</span></span>
                <span className="flex items-center gap-2 text-muted">{m.classification && <Badge tone={core.POSITIVE.includes(m.classification) ? "ok" : "neutral"}>{core.CLASSIFICATION_LABEL[m.classification as core.Classification] ?? m.classification}</Badge>}{m.direction === "outbound" ? "Sent" : "Received"} {dateTime(m.sent_at)}</span>
              </div>
              <pre className="mt-2 font-sans text-[13px] leading-relaxed whitespace-pre-wrap">{m.body_text || m.snippet}</pre>
              {Array.isArray(m.attachments) && m.attachments.length > 0 && <div className="mt-2 text-[11px] text-muted">Attachments: {m.attachments.map((a: { filename: string }) => a.filename).join(", ")}</div>}
            </div>
          ))}
        </div>
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2"><span className="text-[13px] font-semibold">Reply</span>{hasInbound && links.length > 0 && <OpenAsk className="text-xs text-accent underline underline-offset-2">Have Atlas draft it</OpenAsk>}</div>
          {!hasInbound ? <p className="text-xs text-muted">No reply yet.</p> : !links.length ? <p className="text-xs text-muted">Pick a project first.</p> : (
            <ActionForm action={createReplyDraftAction} hidden={{ threadId: id }} resetOnSuccess className="space-y-2">
              {links.length > 1 ? <Select name="projectId">{links.map((l) => <option key={l.project_id} value={l.project_id}>{l.title}</option>)}</Select> : <input type="hidden" name="projectId" value={links[0].project_id} />}
              <Textarea name="body" rows={6} placeholder="Write your reply… You will approve it before it sends." required />
              <Submit>Save for approval</Submit>
            </ActionForm>
          )}
        </Card>
        <Card className="p-4">
          <div className="mb-2 text-[13px] font-semibold">Project</div>
          <ActionForm action={assignThreadAction} hidden={{ threadId: id }} className="space-y-1.5">
            {projects.map((p) => <label key={p.id} className="flex items-center gap-2 text-[13px]"><input type="checkbox" name="projectIds" value={p.id} defaultChecked={linked.has(p.id)} /> {p.title}</label>)}
            <Submit variant="secondary">Save</Submit>
          </ActionForm>
        </Card>
      </div>
    </div>
  );
}
