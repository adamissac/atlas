import Link from "next/link";
import { ExternalLink, Inbox as InboxIcon, Search } from "lucide-react";
import * as core from "@atlas/core";
import { assignThreadAction, createReplyDraftAction, briefAction, markThreadReadAction, threadDoneAction, threadLaterAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { MailStatus } from "@/components/mail-status";
import { OpenAsk } from "@/components/open-ask";
import { Shown } from "@/components/selection";
import { Badge, Button, Card, cn, Empty, Input, Notice, PageHeader, SectionTabs, Segments, Select, Split, Textarea } from "@/components/ui";
import { ago, dateTime } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Inbox" };
/** Four views cover what to do; the rest are narrower lists, one pick away. Each is a separate question, so unread,
 * needs an answer and has no project never stand in for each other. */
const VIEWS = [["waiting", "Needs you"], ["drafts", "Drafts"], ["them", "Waiting on them"], ["all", "All"]] as const;
const MORE = [["unread", "Unread"], ["replies", "Replies"], ["positive", "Good news"], ["unassigned", "No project"], ["review", "Needs a look"]] as const;
const EMPTY: Record<string, string> = {
  waiting: "Nothing needs your answer right now.", drafts: "No replies waiting for your OK.", them: "No one owes you an answer.",
  unread: "Nothing unread.", replies: "No replies yet.", positive: "No good news yet.", unassigned: "Every conversation is in a project.", review: "Nothing to look at.",
};
const PAGE = 100;

export default async function Inbox({ searchParams }: { searchParams: Promise<{ filter?: string; project?: string; thread?: string; q?: string; n?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const sql = core.db();
  // Open on what needs you; when nothing does, on everything.
  const filter = sp.filter ?? ((await core.repliesWaiting(sql, s.workspaceId)) > 0 ? "waiting" : "all");
  const limit = Math.min(1000, Math.max(PAGE, Number(sp.n) || PAGE));
  const [projects, accounts] = await Promise.all([core.listProjects(sql, s.workspaceId, { includeArchived: true }), core.listEmailAccounts(sql, s.workspaceId)]);
  const q = sp.q?.trim();
  const threads = await sql`
    select t.id, t.subject, t.last_message_at, t.needs_review, a.email as account_email, ${core.waitsOnYou(sql)} as waits,
      exists (select 1 from email_drafts d where d.reply_to_thread_id = t.id and d.status in ('pending_approval', 'approved', 'failed')) as has_draft,
      (select coalesce(m.from_name, m.from_email) from email_messages m where m.thread_id = t.id order by m.sent_at desc limit 1) as last_from,
      (select m.snippet from email_messages m where m.thread_id = t.id order by m.sent_at desc limit 1) as snippet,
      -- Their latest real answer; an auto-reply or a bounce only when nothing real came back.
      (select m.classification from email_messages m where m.thread_id = t.id and m.direction = 'inbound'
        order by (coalesce(m.classification, '') not in ('automatic_response', 'delivery_failure')) desc, m.sent_at desc limit 1) as classification,
      (select bool_or(m.is_unread) from email_messages m where m.thread_id = t.id) as unread,
      (select array_agg(p.title) from thread_project_links l join projects p on p.id = l.project_id where l.thread_id = t.id) as projects
    from email_threads t join email_accounts a on a.id = t.account_id
    where t.workspace_id = ${s.workspaceId}
      ${sp.project ? sql`and exists (select 1 from thread_project_links l where l.thread_id = t.id and l.project_id = ${sp.project})` : sql``}
      ${filter === "unread" ? sql`and exists (select 1 from email_messages m where m.thread_id = t.id and m.is_unread)` : sql``}
      ${filter === "replies" ? sql`and exists (select 1 from email_messages m where m.thread_id = t.id and m.direction = 'inbound' and coalesce(m.classification, '') not in ('automatic_response', 'delivery_failure'))` : sql``}
      ${filter === "positive" ? sql`and (select m.classification from email_messages m where m.thread_id = t.id and m.direction = 'inbound'
          and coalesce(m.classification, '') not in ('automatic_response', 'delivery_failure') order by m.sent_at desc limit 1) in ${sql(core.POSITIVE)}` : sql``}
      ${filter === "drafts" ? sql`and exists (select 1 from email_drafts d where d.reply_to_thread_id = t.id and d.status in ('pending_approval', 'approved', 'failed'))` : sql``}
      ${filter === "them" ? sql`and ${core.waitsOnThem(sql)}` : sql``}
      ${filter === "meetings" ? sql`and exists (select 1 from email_messages m where m.thread_id = t.id and m.classification in ('meeting_invitation','interview_invitation'))` : sql``}
      ${filter === "review" ? sql`and t.needs_review` : sql``}
      ${filter === "waiting" ? sql`and ${core.waitsOnYou(sql)}` : sql``}
      ${filter === "unassigned" ? sql`and not exists (select 1 from thread_project_links l where l.thread_id = t.id)` : sql``}
      ${q ? sql`and (t.subject ilike ${"%" + q + "%"} or exists (select 1 from email_messages m where m.thread_id = t.id and (m.from_email ilike ${"%" + q + "%"} or m.body_text ilike ${"%" + q + "%"})))` : sql``}
    order by t.last_message_at desc nulls last limit ${limit + 1}`;
  const more = threads.length > limit;
  if (more) threads.pop();
  const selected = sp.thread ?? threads[0]?.id;
  const [{ waiting }] = await sql`select count(*)::int as waiting from email_drafts where workspace_id = ${s.workspaceId} and status = 'pending_approval'`;
  const qs = (o: Record<string, string | undefined>) => "/inbox?" + new URLSearchParams(Object.entries({ filter, project: sp.project, q, n: limit > PAGE ? String(limit) : undefined, ...o }).filter(([, v]) => v) as [string, string][]).toString();

  return (
    <>
      <PageHeader title="Inbox" />
      <SectionTabs section="inbox" active="/inbox" counts={{ "/approvals": waiting }} />
      <MailStatus workspaceId={s.workspaceId} />
      {!accounts.length && <div className="mb-4"><Notice tone="warn"><Link href="/integrations" className="underline">Connect Gmail</Link> to see replies here.</Notice></div>}
      <Segments items={VIEWS.map(([k, l]) => ({ href: qs({ filter: k, thread: undefined, n: undefined }), label: l, active: k === filter }))} />
      <Split
        picked={!!sp.thread}
        back={qs({ thread: undefined })}
        cols="lg:grid-cols-[360px_minmax(0,1fr)]"
        list={
          <Card className="lg:max-h-[80vh] lg:overflow-y-auto">
            <form className="flex flex-wrap gap-2 border-b border-line p-2" action="/inbox">
              <div className="min-w-0 flex-1 basis-full"><Input name="q" defaultValue={q} placeholder="Search" aria-label="Search conversations" /></div>
              <div className="min-w-0 flex-1"><Select name="filter" defaultValue={filter} aria-label="Show">{[...VIEWS, ...MORE].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></div>
              <div className="min-w-0 flex-1"><Select name="project" defaultValue={sp.project ?? ""} aria-label="Project"><option value="">All projects</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</Select></div>
              <Button aria-label="Search" className="shrink-0"><Search size={14} /></Button>
            </form>
            {!threads.length ? <Empty icon={<InboxIcon size={20} />} title={q ? `Nothing matches “${q}”` : EMPTY[filter] ?? "No conversations"}>{filter !== "all" && <Link href={qs({ filter: "all", thread: undefined, n: undefined })} className="text-accent underline">See all conversations</Link>}</Empty> : (
              <ul className="divide-y divide-line">
                {threads.map((t) => (
                  <li key={t.id}>
                    <Link href={qs({ thread: t.id })} className={cn("block px-4 py-3 hover:bg-panel-2", t.id === selected && "lg:bg-panel-2")}>
                      <div className="flex items-center justify-between gap-2">
                        <span className={cn("truncate text-[13px]", t.unread && "font-semibold")}>{t.last_from}</span>
                        <span className="shrink-0 text-xs text-muted">{ago(t.last_message_at)}</span>
                      </div>
                      <div className={cn("truncate text-xs", t.unread ? "text-fg" : "text-muted")}>{t.subject || "(no subject)"}</div>
                      {/* Color only for what to do or how it went; which project it's in is plain text. */}
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {t.waits && <Badge tone="accent">Needs your answer</Badge>}
                        {t.has_draft && <Badge tone="accent">Reply waiting for your OK</Badge>}
                        {t.needs_review && <Badge tone="warn">Needs a look</Badge>}
                        {t.classification && <Badge tone={core.POSITIVE.includes(t.classification) ? "ok" : t.classification === "rejection" || t.classification === "delivery_failure" ? "err" : "neutral"}>{core.CLASSIFICATION_LABEL[t.classification as core.Classification] ?? t.classification}</Badge>}
                        <span className="min-w-0 truncate text-xs text-muted">{t.projects?.length ? (t.projects as string[]).slice(0, 2).join(", ") : "No project"}</span>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {more && <div className="border-t border-line px-4 py-2 text-xs"><Link href={qs({ n: String(limit + PAGE), thread: sp.thread })} className="text-accent underline">Show {PAGE} more</Link></div>}
          </Card>
        }
        detail={selected ? <><Shown threadId={selected} /><Thread ws={s.workspaceId} id={selected} projects={projects.map((p) => ({ id: p.id, title: p.title }))} /></> : <Card><Empty title="No conversation picked" /></Card>}
      />
    </>
  );
}

async function Thread({ ws, id, projects }: { ws: string; id: string; projects: { id: string; title: string }[] }) {
  const sql = core.db();
  const [t] = await sql`select t.*, a.email as account_email, a.provider from email_threads t join email_accounts a on a.id = t.account_id where t.id = ${id} and t.workspace_id = ${ws}`;
  if (!t) return <Card><Empty title="Conversation not found" /></Card>;
  const [messages, links, brief] = await Promise.all([
    sql`select * from email_messages where thread_id = ${id} order by sent_at`,
    sql`select l.*, p.title from thread_project_links l join projects p on p.id = l.project_id where l.thread_id = ${id}`,
    core.getBrief(sql, ws, id),
  ]);
  const [{ waiting, has_draft }] = await sql`select ${core.waitsOnYou(sql)} as waiting,
    exists (select 1 from email_drafts d where d.reply_to_thread_id = t.id and d.status in ('pending_approval', 'approved', 'failed')) as has_draft
    from email_threads t where t.id = ${id}`;
  const linked = new Set(links.map((l) => l.project_id));
  const hasInbound = messages.some((m) => m.direction === "inbound");
  // What their latest reply asked for decides the suggestions; an email already waiting for approval means none.
  const lastIn = [...messages].reverse().find((m) => m.direction === "inbound");
  const ideas = lastIn && !has_draft ? core.REPLY_IDEAS[lastIn.classification as core.Classification] ?? [] : [];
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
          <div className="min-w-0">
            <div className="text-[15px] font-semibold">{t.subject || "(no subject)"}</div>
            <div className="text-xs text-muted">
              {messages.length} message{messages.length === 1 ? "" : "s"} · in {t.provider === "mock" ? "the simulated mailbox" : t.account_email}
              {t.provider === "gmail" && t.provider_thread_id && <> · <a href={`https://mail.google.com/mail/?authuser=${encodeURIComponent(t.account_email)}#all/${t.provider_thread_id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg">Open in Gmail<ExternalLink size={10} /></a></>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {!brief && hasInbound && linked.size > 0 && <ActionButton action={briefAction} hidden={{ threadId: id }} variant="ghost">Brief me</ActionButton>}
            {messages.some((m) => m.is_unread) && <ActionButton action={markThreadReadAction} hidden={{ threadId: id }} variant="ghost">Mark read</ActionButton>}
            {waiting && <ActionButton action={threadLaterAction} hidden={{ threadId: id, op: "day" }} variant="ghost" title="Out of your list until tomorrow, or until they write again">Tomorrow</ActionButton>}
            {waiting && <ActionButton action={threadLaterAction} hidden={{ threadId: id, op: "week" }} variant="ghost" title="Out of your list for a week, or until they write again">Next week</ActionButton>}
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
              <pre className="mt-2 max-w-[46rem] font-sans text-[15px] leading-relaxed whitespace-pre-wrap break-words">{m.body_text || m.snippet}</pre>
              {Array.isArray(m.attachments) && m.attachments.length > 0 && <div className="mt-2 text-xs text-muted">Attachments: {m.attachments.map((a: { filename: string }) => a.filename).join(", ")}</div>}
            </div>
          ))}
        </div>
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2"><span className="text-[13px] font-semibold">Reply</span>{hasInbound && <OpenAsk className="text-xs text-accent underline underline-offset-2">Have Atlas draft it</OpenAsk>}</div>
          {ideas.length > 0 && (
            <div role="group" aria-label="Ways to answer" className="mb-3 flex flex-wrap gap-1.5">
              {ideas.map((i) => <OpenAsk key={i} text={`Write a reply: ${i.charAt(0).toLowerCase()}${i.slice(1)}.`} className="min-h-11 rounded-full border border-line px-3 text-xs text-fg hover:bg-panel-2 md:min-h-8">{i}</OpenAsk>)}
            </div>
          )}
          {!hasInbound ? <p className="text-xs text-muted">No reply yet.</p> : (
            <ActionForm action={createReplyDraftAction} hidden={{ threadId: id }} resetOnSuccess className="space-y-2">
              {links.length > 1 ? <Select name="projectId" aria-label="Project">{links.map((l) => <option key={l.project_id} value={l.project_id}>{l.title}</option>)}</Select> : links.length === 1 ? <input type="hidden" name="projectId" value={links[0].project_id} /> : null}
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
