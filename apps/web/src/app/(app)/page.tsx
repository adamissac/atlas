import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { chatGPTStatus, db, dueReminders, homeDigest, repliesWaiting, listAIConnections, listEmailAccounts, listProjects, overviewStats, replyInsight, SAID_NO, SAID_YES, waitsOnThem, waitsOnYou, workerStatus } from "@atlas/core";
import { insightAction, reminderAction } from "@/app/actions";
import { ActionButton } from "@/components/action-form";
import { Composer } from "@/components/composer";
import { ProjectStatus } from "@/components/project-status";
import { OpenAsk } from "@/components/open-ask";
import { Card, Dot, type Tone } from "@/components/ui";
import { ago } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Home" };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One line of a Home list: what it is, a muted second line, and where it goes. */
function Row({ tone, href, go, text, sub }: { tone: Tone; href: string; go: string; text: ReactNode; sub?: string }) {
  return (
    <li>
      <Link href={href} className="flex min-h-12 items-center gap-3 px-4 py-2 text-[13px] hover:bg-panel-2">
        <Dot tone={tone} />
        <span className="min-w-0 flex-1"><span className="line-clamp-2">{text}</span>{sub && <span className="block truncate text-xs text-muted">{sub}</span>}</span>
        <span className="flex shrink-0 items-center gap-1 text-accent">{go} <ChevronRight size={14} /></span>
      </Link>
    </li>
  );
}
const More = ({ href, text }: { href: string; text: string }) => (
  <li><Link href={href} className="block px-4 py-2 pl-9 text-xs text-muted hover:text-fg">{text} ›</Link></li>
);
/** Events worth a line on Home: something was found, written, sent, answered or finished. Not every step of the machinery. */
// Emails waiting for the owner are listed under Needs you, so they aren't repeated here.
const MEANINGFUL = ["research.result", "email.sent", "email.sent_from_mailbox", "reply.received", "project.understood", "run.completed", "email.failed"];

export default async function HomePage() {
  const s = await requireSession();
  const sql = db();
  const [st, projects, worker, accounts, conns, [me], recent, insight, briefs, due, digest, waiting, toReview, toAnswer, [others]] = await Promise.all([
    overviewStats(sql, s.workspaceId), listProjects(sql, s.workspaceId), workerStatus(sql),
    listEmailAccounts(sql, s.workspaceId), listAIConnections(sql, s.workspaceId),
    sql`select (select count(*)::int from documents where workspace_id = ${s.workspaceId} and (is_default_resume or category in ('resume', 'cv') or title ~* '(r[eé]sum[eé]|(^|[^a-z])cv([^a-z]|$))'))
        + (select count(*)::int from profile_facts where workspace_id = ${s.workspaceId} and status = 'confirmed' and section in ('experience', 'education', 'projects', 'research') and superseded_at is null) as resumes,
      (select count(*)::int from profile_facts where workspace_id = ${s.workspaceId} and status = 'pending_review') as unchecked,
      (select count(*)::int from follow_up_tasks where workspace_id = ${s.workspaceId} and status = 'pending' and due_at <= now()) as followups,
      (select coalesce(json_agg(x), '[]'::json) from (select pc.project_id, pc.contact_id, c.full_name, pc.next_action from project_contacts pc join contacts c on c.id = pc.contact_id
        where c.workspace_id = ${s.workspaceId} and pc.remind_on <= current_date order by pc.remind_on limit 5) x) as reminders,
      (select coalesce(json_agg(x), '[]'::json) from (select a.project_id, p.title, count(*)::int as n from assistant_actions a left join projects p on p.id = a.project_id
        where a.workspace_id = ${s.workspaceId} and a.status = 'proposed' and exists (select 1 from agent_messages g where g.id = a.message_id and g.archived_at is null) group by 1, 2 limit 4) x) as proposals`,
    sql`select e.id, e.type, e.message, e.created_at, e.project_id, e.metadata, p.title from agent_events e left join projects p on p.id = e.project_id
      where e.workspace_id = ${s.workspaceId} and e.type in ${sql(MEANINGFUL)} and e.message not like 'No new people%' order by e.created_at desc limit 6`,
    replyInsight(sql, s.workspaceId),
    // Briefs from the last week, where their latest reply still says yes to a call or interview (a later "sorry, can't" wins).
    sql<{ thread_id: string; name: string }[]>`select b.thread_id, coalesce(c.full_name, 'They') as name from meeting_briefs b left join contacts c on c.id = b.contact_id
      where b.workspace_id = ${s.workspaceId} and b.created_at > now() - interval '7 days'
        and (select m.classification from email_messages m where m.thread_id = b.thread_id and m.direction = 'inbound' and m.classification in ${sql([...SAID_YES, ...SAID_NO])} order by m.sent_at desc limit 1) in ${sql(SAID_YES)}
      order by b.created_at desc limit 3`,
    dueReminders(sql, s.workspaceId),
    homeDigest(sql, s.workspaceId),
    repliesWaiting(sql, s.workspaceId),
    // The emails and replies themselves, so each line opens that exact email or conversation.
    sql`select d.id, d.kind, d.status, coalesce(c.full_name, v.to_email) as name, v.subject, (v.validation->>'passed')::boolean as passed, count(*) over ()::int as total
      from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version left join contacts c on c.id = d.contact_id
      where d.workspace_id = ${s.workspaceId} and d.status in ('pending_approval', 'approved', 'failed', 'uncertain') order by d.status = 'failed' desc, d.created_at desc limit 4`,
    sql`select t.id, t.subject, (select coalesce(c.full_name, m.from_name, m.from_email) from email_messages m
        left join contact_email_addresses a on a.workspace_id = m.workspace_id and a.email_normalized = lower(m.from_email) left join contacts c on c.id = a.contact_id
        where m.thread_id = t.id and m.direction = 'inbound' order by m.sent_at desc limit 1) as name
      from email_threads t where t.workspace_id = ${s.workspaceId} and ${waitsOnYou(sql)} order by t.last_message_at desc nulls last limit 3`,
    sql`select count(*)::int as n, min(t.last_message_at) as oldest from email_threads t where t.workspace_id = ${s.workspaceId} and ${waitsOnThem(sql)}`,
  ]);
  // "Since you were last here", in plain counts; nothing shows when nothing happened.
  const away = [digest.results && plural(digest.results, "new result", "new results"), digest.sent && plural(digest.sent, "email sent", "emails sent"),
    digest.replies && plural(digest.replies, "reply", "replies"), ...digest.finished.map((f) => `“${f.title}” finished`)].filter(Boolean) as string[];
  const aiOk = chatGPTStatus(conns).status === "connected" || conns.some((c) => c.provider === "openai_api" && c.status === "connected");

  // Everything that waits on the owner, most urgent first. Setup gaps come last and only while they still block something.
  const todo: { tone: Tone; text: string; href: string; go: string; ask?: boolean }[] = [];
  // The emails to review and the replies to answer are listed one by one above these; mail Atlas couldn't place is separate.
  if (st.unassigned_threads) todo.push({ tone: "neutral", text: `${plural(st.unassigned_threads, "conversation", "conversations")} Atlas couldn't match to a project`, href: "/inbox?filter=review", go: "Look" });
  for (const b of briefs) todo.push({ tone: "accent", text: `${b.name} said yes. Your brief is ready`, href: `/inbox?thread=${b.thread_id}`, go: "Open" });
  for (const r of me.reminders as { project_id: string; contact_id: string; full_name: string; next_action: string | null }[]) {
    todo.push({ tone: "accent", text: `Reminder: ${r.full_name}${r.next_action ? `. ${r.next_action}` : ""}`, href: `/projects/${r.project_id}?tab=results&item=${r.contact_id}`, go: "Open" });
  }
  if (me.followups) todo.push({ tone: "accent", text: `${plural(me.followups, "follow-up", "follow-ups")} due`, href: "/approvals?view=sent", go: "View" });
  for (const q of me.proposals as { project_id: string | null; title: string | null; n: number }[]) {
    todo.push({ tone: "accent", text: `Atlas is waiting for your yes or no${q.title ? ` in “${q.title}”` : ""}`, href: q.project_id ? `/projects/${q.project_id}` : "/", go: "Answer", ask: true });
  }
  if (me.unchecked) todo.push({ tone: "accent", text: `${plural(me.unchecked, "fact", "facts")} about you to check before Atlas uses ${me.unchecked === 1 ? "it" : "them"}`, href: "/profile", go: "Check" });
  if (!aiOk) todo.push({ tone: "warn", text: "AI isn't connected, so nothing can be researched or written", href: "/integrations", go: "Connect" });
  // Atlas writes emails without a mailbox; only sending needs one, so say so only when something is waiting to go or an outreach project is live.
  if (!accounts.some((a) => a.status === "connected") && (toReview.length || projects.some((p) => p.workflow === "outreach" && p.status === "active"))) {
    todo.push({ tone: "warn", text: accounts.length ? "Gmail needs you to sign in again. Emails are kept; none can go until you do" : "Gmail isn't connected. Atlas can write emails, but none can be sent until it is", href: "/integrations", go: "Connect" });
  }
  // A résumé helps first emails to people you don't know; a reply or a one-off email doesn't need one, so don't ask until it would be used.
  if (!me.resumes && projects.some((p) => p.workflow === "outreach" && p.status !== "archived")) todo.push({ tone: "neutral", text: "Adding your résumé lets Atlas mention your real experience in first emails", href: "/profile", go: "Add it" });
  if (!worker.macOnline) {
    todo.push(worker.cloudOnline
      ? { tone: "neutral", text: "Your Mac is off. Mail and sending still run; research waits for it", href: "/settings#diagnostics", go: "Details" }
      : { tone: "err", text: "Atlas isn't running anywhere, so research, mail and sending wait", href: "/settings#diagnostics", go: "Details" });
  }
  const live = projects.filter((p) => p.status !== "archived").slice(0, 5);
  /** Where a recent result opens: the email, the conversation or the person it is about, else its project. */
  const target = (e: { type: string; project_id: string | null; metadata: Record<string, string> | null }) => {
    const m = e.metadata ?? {};
    if (m.threadId) return `/inbox?thread=${m.threadId}`;
    if (m.draftId) return `/approvals?draft=${m.draftId}`;
    if (m.contactId && e.project_id) return `/projects/${e.project_id}?tab=results&item=${m.contactId}`;
    if (m.itemId && e.project_id) return `/projects/${e.project_id}?tab=results`;
    return e.project_id ? `/projects/${e.project_id}` : "/activity";
  };
  const reviewTotal = toReview[0]?.total ?? 0;
  const sub = (p: (typeof projects)[number]) => p.workflow === "outreach"
    ? [p.contacts && plural(p.contacts, "person found", "people found"), p.pending_approval && `${p.pending_approval} to review`, p.sent && `${p.sent} sent`, p.replies && plural(p.replies, "reply", "replies")].filter(Boolean).join(" · ") || "Nobody found yet"
    : p.results ? plural(p.results, p.workflow === "opportunities" ? "opportunity" : "finding", p.workflow === "opportunities" ? "opportunities" : "findings") : "Nothing found yet";

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">What do you want to do?</h1>
      <Composer />

      {away.length > 0 && digest.since && (
        <Card className="mt-4 px-4 py-3 text-[13px]" data-testid="digest">
          <p><span className="text-muted">Since you were here {ago(digest.since)}:</span> {away.join(" · ")}</p>
        </Card>
      )}

      {due.length > 0 && (
        <>
          <h2 className="mt-8 mb-2 text-base font-semibold">Reminders</h2>
          <Card>
            <ul className="divide-y divide-line">
              {due.map((r) => (
                <li key={r.id} className="flex min-h-12 flex-wrap items-center gap-2 px-4 py-2 text-[13px]">
                  <Dot tone="accent" />
                  <span className="min-w-0 flex-1">{r.text}{r.repeat && <span className="text-muted"> · every {r.repeat === "weekly" ? "week" : "month"}</span>}</span>
                  {r.thread_id ? <Link href={`/inbox?thread=${r.thread_id}`} className="text-xs text-accent">Open</Link> : r.project_id ? <Link href={`/projects/${r.project_id}${r.contact_id ? `?tab=results&item=${r.contact_id}` : ""}`} className="text-xs text-accent">Open</Link> : null}
                  <ActionButton action={reminderAction} hidden={{ id: r.id, op: "snooze_day" }} variant="ghost">Tomorrow</ActionButton>
                  <ActionButton action={reminderAction} hidden={{ id: r.id, op: "snooze_week" }} variant="ghost">Next week</ActionButton>
                  <ActionButton action={reminderAction} hidden={{ id: r.id, op: "done" }} variant="secondary">Done</ActionButton>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}

      <h2 className="mt-8 mb-2 text-base font-semibold">Needs you</h2>
      <Card>
        {!todo.length && !toReview.length && !toAnswer.length ? (
          <p className="px-4 py-4 text-[13px] text-muted">Nothing needs you right now</p>
        ) : (
          <ul className="divide-y divide-line">
            {toReview.map((d) => {
              const what = d.kind === "follow_up" ? "Follow-up to " : d.kind === "reply" ? "Reply to " : "";
              const state = d.status === "failed" ? "didn't send" : d.status === "uncertain" ? "checking the send" : d.status === "approved" ? "approved, not sent" : d.passed === false ? "needs fixing" : null;
              return <Row key={d.id} tone={d.status === "failed" || d.passed === false ? "warn" : "accent"} href={`/approvals?draft=${d.id}`} go="Review"
                text={<>{what}{d.name}{state && <span className="text-muted"> · {state}</span>}</>} sub={d.subject} />;
            })}
            {reviewTotal > toReview.length && <More href="/approvals" text={`All ${reviewTotal} emails to review`} />}
            {toAnswer.map((t) => <Row key={t.id} tone="accent" href={`/inbox?thread=${t.id}`} go="Answer" text={<>{t.name ?? "Someone"} <span className="text-muted">wrote back</span></>} sub={t.subject} />)}
            {waiting > toAnswer.length && <More href="/inbox?filter=waiting" text={`All ${waiting} replies waiting for your answer`} />}
            {todo.map((t) => (
              <li key={t.text + t.href}>
                {t.ask ? (
                  <OpenAsk href={t.href} className="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left text-[13px] hover:bg-panel-2">
                    <Dot tone={t.tone} />
                    <span className="min-w-0 flex-1">{t.text}</span>
                    <span className="flex shrink-0 items-center gap-1 text-accent">{t.go} <ChevronRight size={14} /></span>
                  </OpenAsk>
                ) : (
                  <Link href={t.href} className="flex min-h-12 items-center gap-3 px-4 py-2 text-[13px] hover:bg-panel-2">
                    <Dot tone={t.tone} />
                    <span className="min-w-0 flex-1">{t.text}</span>
                    <span className="flex shrink-0 items-center gap-1 text-accent">{t.go} <ChevronRight size={14} /></span>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {digest.working.length > 0 && (
        <>
          <h2 className="mt-8 mb-2 text-base font-semibold">Atlas is working</h2>
          <Card>
            <ul className="divide-y divide-line">
              {digest.working.map((w) => <Row key={w.id} tone="ok" href={`/projects/${w.id}`} go="Open" text={w.title} sub={w.step ?? undefined} />)}
            </ul>
          </Card>
        </>
      )}

      {others.n > 0 && (
        <>
          <h2 className="mt-8 mb-2 text-base font-semibold">Waiting on others</h2>
          <Card>
            <ul className="divide-y divide-line">
              <Row tone="neutral" href="/inbox?filter=them" go="See them"
                text={`${plural(others.n, "conversation where", "conversations where")} you wrote last`}
                sub={others.oldest ? `The oldest went quiet ${ago(others.oldest)}. Atlas drafts follow-ups for your OK when they're due.` : undefined} />
            </ul>
          </Card>
        </>
      )}

      {insight && (
        <Card className="mt-3 p-4 text-[13px]">
          <p className="font-medium">{insight.title}</p>
          <p className="mt-1 text-muted">{insight.a.label}: {insight.a.answered} of {insight.a.sent} answered. {insight.b.label}: {insight.b.answered} of {insight.b.sent}.</p>
          <p className="mt-1 text-xs text-muted">{insight.caveat}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <ActionButton action={insightAction} hidden={{ key: insight.key, op: "take" }} variant="primary">Do this from now on</ActionButton>
            <ActionButton action={insightAction} hidden={{ key: insight.key, op: "dismiss" }} variant="ghost">Not now</ActionButton>
          </div>
        </Card>
      )}

      {live.length > 0 && (
        <>
          <div className="mt-8 mb-2 flex items-baseline justify-between">
            <h2 className="text-base font-semibold">Your projects</h2>
            <Link href="/projects" className="text-xs text-muted hover:text-fg">See all</Link>
          </div>
          <div className="space-y-2">
            {live.map((p) => {
              return (
                <Link key={p.id} href={`/projects/${p.id}`} className="flex items-center gap-3 rounded-lg border border-line bg-panel px-4 py-2.5 hover:border-muted/50">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium">{p.title}</div>
                    <div className="truncate text-xs text-muted">{sub(p)}</div>
                  </div>
                  <ProjectStatus status={p.status} run={{ status: p.run_status, stop_reason: p.run_stop_reason, stop_type: p.run_stop_type }} />
                  <ChevronRight size={14} className="shrink-0 text-muted" />
                </Link>
              );
            })}
          </div>
        </>
      )}

      {recent.length > 0 && (
        <>
          <h2 className="mt-8 mb-2 text-base font-semibold">Recent results</h2>
          <Card>
            <ul className="divide-y divide-line">
              {recent.map((e) => (
                <li key={e.id}>
                  <Link href={target(e as never)} className="flex items-baseline gap-3 px-4 py-2.5 text-[13px] hover:bg-panel-2">
                    <span className="min-w-0 flex-1">{e.message}{e.title && <span className="text-muted"> · {e.title}</span>}</span>
                    <span className="shrink-0 text-xs text-muted">{ago(e.created_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
