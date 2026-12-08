import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { chatGPTStatus, db, dueReminders, homeDigest, repliesWaiting, listAIConnections, listEmailAccounts, listProjects, overviewStats, replyInsight, SAID_NO, SAID_YES, workerStatus } from "@atlas/core";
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
/** Events worth a line on Home: something was found, written, sent, answered or finished. Not every step of the machinery. */
const MEANINGFUL = ["research.result", "approval.requested", "email.sent", "email.sent_from_mailbox", "reply.received", "followup.drafted", "project.understood", "run.completed", "email.failed"];

export default async function HomePage() {
  const s = await requireSession();
  const sql = db();
  const [st, projects, worker, accounts, conns, [me], recent, insight, briefs, due, digest, waiting] = await Promise.all([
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
    sql`select e.id, e.message, e.created_at, e.project_id, p.title from agent_events e left join projects p on p.id = e.project_id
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
  ]);
  // "Since you were last here", in plain counts; nothing shows when nothing happened.
  const away = [digest.results && plural(digest.results, "new result", "new results"), digest.sent && plural(digest.sent, "email sent", "emails sent"),
    digest.replies && plural(digest.replies, "reply", "replies"), ...digest.finished.map((f) => `“${f.title}” finished`)].filter(Boolean) as string[];
  const aiOk = chatGPTStatus(conns).status === "connected" || conns.some((c) => c.provider === "openai_api" && c.status === "connected");

  // Everything that waits on the owner, most urgent first. Setup gaps come last and only while they still block something.
  const todo: { tone: Tone; text: string; href: string; go: string; ask?: boolean }[] = [];
  if (st.awaiting_approval) todo.push({ tone: "accent", text: `${plural(st.awaiting_approval, "email", "emails")} ready for review`, href: "/approvals", go: "Review" });
  // Replies that wait on you (filed under a project or not), then mail Atlas couldn't place: two separate things.
  if (waiting) todo.push({ tone: "accent", text: `${plural(waiting, "reply waits", "replies wait")} for your answer`, href: "/inbox?filter=waiting", go: "Open" });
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
  if (!accounts.length) todo.push({ tone: "warn", text: "Gmail isn't connected, so emails can't be drafted or sent", href: "/integrations", go: "Connect" });
  // A résumé helps first emails to people you don't know; a reply or a one-off email doesn't need one, so don't ask until it would be used.
  if (!me.resumes && projects.some((p) => p.workflow === "outreach" && p.status !== "archived")) todo.push({ tone: "neutral", text: "Adding your résumé lets Atlas mention your real experience in first emails", href: "/profile", go: "Add it" });
  if (!worker.macOnline) {
    todo.push(worker.cloudOnline
      ? { tone: "neutral", text: "Your Mac is off. Mail and sending still run; research waits for it", href: "/settings#diagnostics", go: "Details" }
      : { tone: "err", text: "Atlas isn't running anywhere, so research, mail and sending wait", href: "/settings#diagnostics", go: "Details" });
  }
  const sub = (p: (typeof projects)[number]) => p.workflow === "outreach"
    ? [p.contacts && plural(p.contacts, "person found", "people found"), p.pending_approval && `${p.pending_approval} to review`, p.sent && `${p.sent} sent`, p.replies && plural(p.replies, "reply", "replies")].filter(Boolean).join(" · ") || "Nobody found yet"
    : p.results ? plural(p.results, p.workflow === "opportunities" ? "opportunity" : "finding", p.workflow === "opportunities" ? "opportunities" : "findings") : "Nothing found yet";

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-4 text-2xl font-semibold tracking-tight">What do you want to do?</h1>
      <Composer />

      {(away.length > 0 || digest.working.length > 0) && (
        <Card className="mt-4 space-y-1 px-4 py-3 text-[13px]" data-testid="digest">
          {away.length > 0 && digest.since && <p><span className="text-muted">Since you were here {ago(digest.since)}:</span> {away.join(" · ")}</p>}
          {digest.working.map((w) => (
            <p key={w.id} className="truncate"><Link href={`/projects/${w.id}`} className="hover:underline"><span className="text-muted">Working on</span> {w.title}{w.step && <span className="text-muted"> · {w.step}</span>}</Link></p>
          ))}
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

      <h2 className="mt-8 mb-2 text-base font-semibold">Needs your attention</h2>
      <Card>
        {!todo.length ? (
          <p className="px-4 py-4 text-[13px] text-muted">Nothing needs you right now</p>
        ) : (
          <ul className="divide-y divide-line">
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

      {projects.length > 0 && (
        <>
          <div className="mt-8 mb-2 flex items-baseline justify-between">
            <h2 className="text-base font-semibold">Your projects</h2>
            <Link href="/projects" className="text-xs text-muted hover:text-fg">See all</Link>
          </div>
          <div className="space-y-2">
            {projects.slice(0, 6).map((p) => {
              return (
                <Link key={p.id} href={`/projects/${p.id}`} className="flex items-center gap-3 rounded-lg border border-line bg-panel px-4 py-3 hover:border-muted/50">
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
                  <Link href={e.project_id ? `/projects/${e.project_id}` : "/activity"} className="flex items-baseline gap-3 px-4 py-2.5 text-[13px] hover:bg-panel-2">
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
