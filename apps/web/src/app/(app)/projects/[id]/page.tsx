import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, ExternalLink } from "lucide-react";
import * as core from "@atlas/core";
import { deleteProjectAction, resolveChangeRequestAction, resultStatusAction, runControlAction, savePromptAction, sendChatAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { DraftReview } from "@/components/draft-review";
import { LiveFeed, type FeedEvent } from "@/components/live-feed";
import { Badge, ButtonLink, Card, CardHeader, Dot, Empty, Input, Notice, PageHeader, Select, Stat, Table, Tabs, Textarea, td, th } from "@/components/ui";
import { ago, dateTime, host, label, statusTone, usd } from "@/lib/format";
import { requireSession } from "@/lib/session";
import { ProjectFiles, ProjectSettings, PromptEditor } from "./client";

export const metadata = { title: "Project" };
const TABS = ["overview", "emails", "people", "replies", "research", "results", "chat", "setup"] as const;
const OLD: Record<string, string> = { contacts: "people", tracker: "people", inbox: "replies", agent: "chat", prompt: "setup", files: "setup", settings: "setup" };
const AI_NAME: Record<string, string> = { codex_local: "ChatGPT (Codex)", openai_api: "OpenAI API", simulated: "Test mode" };

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; draft?: string }> }) {
  const s = await requireSession();
  const { id } = await params;
  const sp = await searchParams;
  const sql = core.db();
  const p = await core.getProject(sql, s.workspaceId, id).catch(() => null);
  if (!p) notFound();
  const outreach = p.workflow === "outreach";
  const want = OLD[sp.tab ?? ""] ?? sp.tab ?? "";
  const allowed: readonly string[] = outreach ? TABS.filter((t) => t !== "results") : ["overview", "results", "chat", "setup"];
  const tab = allowed.includes(want) ? want : "overview";
  const [[counts], run] = await Promise.all([
    sql`select
      (select count(*)::int from project_contacts where project_id = ${id}) as contacts,
      (select count(*)::int from project_contacts where project_id = ${id} and status not in ('discovered','skipped')) as qualified,
      (select count(*)::int from email_drafts where project_id = ${id} and status not in ('superseded','rejected')) as drafts,
      (select count(*)::int from email_drafts where project_id = ${id} and status = 'pending_approval') as pending,
      (select count(*)::int from sent_messages where project_id = ${id} and source = 'atlas') as sent,
      (select count(distinct m.thread_id)::int from thread_project_links l join email_messages m on m.thread_id = l.thread_id where l.project_id = ${id} and m.direction = 'inbound') as replies,
      (select count(*)::int from research_items where project_id = ${id}) as research,
      (select count(*)::int from research_items where project_id = ${id} and kind in ('finding','opportunity') and coalesce(user_status, '') <> 'dismissed') as results,
      (select count(*)::int from research_items where project_id = ${id} and kind in ('finding','opportunity') and verification_status = 'verified') as verified_results,
      (select count(*)::int from research_items where project_id = ${id} and kind = 'opportunity' and user_status = 'applied') as applied,
      (select count(*)::int from research_items where project_id = ${id} and kind = 'opportunity' and (data->>'deadline') >= to_char(now(), 'YYYY-MM-DD') and coalesce(user_status, '') not in ('dismissed','applied')) as upcoming,
      (select count(*)::int from thread_project_links where project_id = ${id}) as threads`,
    sql`select * from ai_runs where project_id = ${id} order by created_at desc limit 1`.then((r) => r[0]),
  ]);
  const running = run && ["queued", "running"].includes(run.status);
  const base = `/projects/${id}`;

  return (
    <>
      <PageHeader
        crumb={<Link href="/projects" className="hover:text-fg">← Projects</Link>}
        title={p.title}
        sub={<span className="flex flex-wrap items-center gap-2"><Badge tone={statusTone(running ? "running" : p.status)}>{running ? <><Dot tone="ok" pulse /> Working</> : label(p.status)}</Badge><span>{AI_NAME[p.execution_config.provider] ?? label(p.execution_config.provider)}</span></span>}
        actions={<RunControls id={id} status={p.status} runStatus={run?.status} />}
      />
      <Tabs base={base} active={tab} tabs={outreach ? [
        { key: "overview", label: "Overview" },
        { key: "emails", label: "Emails", count: counts.pending || undefined },
        { key: "people", label: "People", count: counts.contacts },
        { key: "replies", label: "Replies", count: counts.replies },
        { key: "research", label: "Research", count: counts.research },
        { key: "chat", label: "Chat" },
        { key: "setup", label: "Setup" },
      ] : [
        { key: "overview", label: "Overview" },
        { key: "results", label: p.workflow === "opportunities" ? "Opportunities" : "Findings", count: counts.results },
        { key: "chat", label: "Chat" },
        { key: "setup", label: "Setup" },
      ]} />
      {tab === "overview" && <Overview s={s} p={p} counts={counts} run={run} />}
      {tab === "emails" && <EmailsTab ws={s.workspaceId} id={id} draft={sp.draft} />}
      {tab === "people" && <PeopleTab ws={s.workspaceId} id={id} />}
      {tab === "replies" && <InboxTab id={id} />}
      {tab === "research" && <ResearchTab ws={s.workspaceId} id={id} />}
      {tab === "results" && <ResultsTab ws={s.workspaceId} p={p} />}
      {tab === "chat" && <AgentTab ws={s.workspaceId} id={id} />}
      {tab === "setup" && <SetupTab ws={s.workspaceId} p={p} />}
    </>
  );
}

function RunControls({ id, status, runStatus }: { id: string; status: string; runStatus?: string }) {
  if (status === "archived") return <ActionButton action={runControlAction} hidden={{ projectId: id, op: "unarchive" }}>Unarchive</ActionButton>;
  return (
    <>
      {status === "active"
        ? <ActionButton action={runControlAction} hidden={{ projectId: id, op: "pause" }}>Pause</ActionButton>
        : <ActionButton action={runControlAction} hidden={{ projectId: id, op: "start" }} variant="primary">{runStatus === "paused" ? "Resume" : runStatus ? "Run again" : "Start"}</ActionButton>}
      {(runStatus === "running" || runStatus === "queued" || runStatus === "paused") && (
        <ActionButton action={runControlAction} hidden={{ projectId: id, op: "cancel" }} variant="ghost" confirm="Stop this run? Everything found so far is kept.">Stop</ActionButton>
      )}
    </>
  );
}

type Counts = Record<string, number>;
async function Overview({ s, p, counts, run }: { s: { workspaceId: string }; p: core.ProjectRow; counts: Counts; run?: Record<string, any> }) {
  const sql = core.db();
  const [events, coverage, stages, [frontier]] = await Promise.all([
    core.listEvents(sql, s.workspaceId, { projectId: p.id, limit: 40 }),
    core.mailCoverage(sql, p.id),
    sql`select stage, count(*)::int as n from project_candidates where project_id = ${p.id} and workspace_id = ${s.workspaceId} group by 1`,
    sql`select count(*)::int as total, count(*) filter (where status = 'pending')::int as open from discovery_frontier where project_id = ${p.id} and workspace_id = ${s.workspaceId}`,
  ]);
  const stage = Object.fromEntries(stages.map((r) => [r.stage, r.n])) as Record<string, number>;
  const candidates = stages.reduce((a, r) => a + r.n, 0);
  return (
    <div className="space-y-4">
      {p.workflow === "outreach" ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="People found" value={counts.contacts} href={`/projects/${p.id}?tab=people`} />
          <Stat label="Need your OK" value={counts.pending} href={`/projects/${p.id}?tab=emails`} />
          <Stat label="Sent" value={counts.sent} href={`/projects/${p.id}?tab=people`} />
          <Stat label="Replies" value={counts.replies} href={`/projects/${p.id}?tab=replies`} />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label={p.workflow === "opportunities" ? "Opportunities" : "Findings"} value={counts.results} href={`/projects/${p.id}?tab=results`} />
          <Stat label="Verified by Atlas" value={counts.verified_results} href={`/projects/${p.id}?tab=results`} />
          {p.workflow === "opportunities" && <Stat label="Deadline ahead" value={counts.upcoming} href={`/projects/${p.id}?tab=results`} />}
          {p.workflow === "opportunities" && <Stat label="Applied" value={counts.applied} href={`/projects/${p.id}?tab=results`} />}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        <Card>
          <CardHeader title="Goal" action={<Link href={`/projects/${p.id}?tab=setup`} className="text-xs text-muted hover:text-fg">Edit</Link>} />
          <div className="space-y-3 p-4 text-[13px]">
            <p>{p.objective || <span className="text-muted">No goal set.</span>}</p>
            {run?.stop_reason && run.status !== "running" && <Notice tone={run.status === "failed" ? "err" : "neutral"} title={run.status === "failed" ? "Stopped with a problem" : "Stopped"}>{run.stop_reason}</Notice>}
            {!run && <p className="text-xs text-muted">Not started yet. Press <b>Start</b> to begin.</p>}
            {candidates > 0 && (
              <p className="text-xs text-muted">
                Research: {candidates} candidate{candidates === 1 ? "" : "s"} considered ({stage.drafted ?? 0} with a draft, {stage.ready ?? 0} ready, {stage.needs_review ?? 0} to check, {(stage.rejected ?? 0) + (stage.skipped ?? 0)} skipped{stage.failed ? `, ${stage.failed} failed` : ""}) · {frontier.total} source{frontier.total === 1 ? "" : "s"} found, {frontier.open} still to explore
              </p>
            )}
            {coverage.map((c) => (
              <p key={c.email} className="text-xs text-muted">
                Past emails in {c.email}: {c.status === "done" ? `searched (${c.scanned} checked, ${c.stored} new)` : c.status === "error" ? <span className="text-err">search stopped: {c.error}</span> : `searching… ${c.scanned} checked so far`}
              </p>
            ))}
          </div>
        </Card>
        <Card className="max-h-[520px] overflow-y-auto">
          <CardHeader title="Activity" />
          <LiveFeed initial={events as unknown as FeedEvent[]} projectId={p.id} compact />
        </Card>
      </div>
    </div>
  );
}

const STATE: Record<string, [string, "warn" | "ok" | "err" | "neutral"]> = {
  pending_approval: ["Review", "warn"], approved: ["Ready to send", "ok"], failed: ["Failed", "err"], uncertain: ["Checking", "warn"],
  queued: ["Sending", "neutral"], sending: ["Sending", "neutral"], sent: ["Sent", "ok"], rejected: ["Rejected", "neutral"], draft: ["Draft", "neutral"],
};

const USER_STATUS: [string, string][] = [["new", "New"], ["interested", "Interested"], ["applied", "Applied"], ["dismissed", "Dismissed"]];

async function ResultsTab({ ws, p }: { ws: string; p: core.ProjectRow }) {
  const opp = p.workflow === "opportunities";
  const items = await core.db()`select * from research_items where project_id = ${p.id} and workspace_id = ${ws} and kind in ('finding','opportunity')
    order by coalesce(user_status, '') = 'dismissed', ${opp ? core.db()`(data->>'deadline') nulls last,` : core.db()``} created_at desc limit 500`;
  if (!items.length) return <Card><Empty title={opp ? "No opportunities yet" : "No findings yet"}>Start the project. Each result shows its source, and Atlas opens that page to check the quoted evidence.</Empty></Card>;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="space-y-2">
      <div className="flex justify-end gap-2 text-xs">
        <a href={`/api/projects/${p.id}/export?format=csv`} className="inline-flex items-center gap-1 text-muted hover:text-fg"><Download size={12} />CSV</a>
        <a href={`/api/projects/${p.id}/export?format=xlsx`} className="inline-flex items-center gap-1 text-muted hover:text-fg"><Download size={12} />Excel</a>
      </div>
      {items.map((r) => {
        const d = r.data as Record<string, string | null>;
        const past = !!d.deadline && d.deadline < today;
        return (
          <Card key={r.id} className={r.user_status === "dismissed" ? "p-4 opacity-50" : "p-4"}>
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium hover:text-accent">{r.title}<ExternalLink size={11} /></a>
              {d.organization && <span className="text-xs text-muted">· {d.organization}</span>}
              {r.verification_status === "verified" ? <Badge tone="ok">Verified</Badge> : r.verification_status === "partially_verified" ? <Badge tone="warn">Partly verified</Badge> : <Badge tone="warn">Unverified</Badge>}
              {d.deadline && <Badge tone={past ? "err" : "neutral"}>{past ? "Closed " : "Due "}{d.deadline}</Badge>}
              {d.location && <span className="text-xs text-muted">{d.location}</span>}
              {opp && (
                <ActionForm action={resultStatusAction} hidden={{ itemId: r.id }} className="ml-auto flex items-center gap-1">
                  <Select name="status" defaultValue={r.user_status ?? "new"} className="h-7 w-32 text-xs">{USER_STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
                  <Submit variant="secondary">Save</Submit>
                </ActionForm>
              )}
              {!opp && <span className="ml-auto text-[11px] text-muted">{ago(r.created_at)}</span>}
            </div>
            {r.summary && <p className="mt-1.5 text-xs text-muted">{r.summary}</p>}
            {d.eligibility && <p className="mt-1 text-xs text-muted">Eligibility: {d.eligibility}</p>}
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer text-muted hover:text-fg">Source · {host(r.url)}</summary>
              {d.evidence && <blockquote className="mt-2 border-l-2 border-line pl-2 text-muted">“{d.evidence}”</blockquote>}
              {d.check && <p className="mt-1 text-muted">Atlas check: {d.check}</p>}
            </details>
          </Card>
        );
      })}
    </div>
  );
}

async function ResearchTab({ ws, id }: { ws: string; id: string }) {
  const sql = core.db();
  const items = await sql`select r.*, c.full_name as contact_name,
      (select json_agg(json_build_object('claim', rc.claim, 'url', rc.source_url, 'status', rc.verification_status) order by rc.retrieved_at) from research_claims rc where rc.research_item_id = r.id) as claims
    from research_items r left join contacts c on c.id = r.contact_id where r.project_id = ${id} and r.workspace_id = ${ws} order by r.created_at desc limit 300`;
  if (!items.length) return <Card><Empty title="No research yet">Start the project and findings show up here, with sources.</Empty></Card>;
  return (
    <div className="space-y-2">
      {items.map((r) => (
        <Card key={r.id} className="p-4">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="font-medium">{r.title}</span>
            {r.contact_name && <span className="text-xs text-muted">· {r.contact_name}</span>}
            {r.verification_status === "verified" ? <Badge tone="ok">Verified</Badge> : <Badge tone="warn">Unverified</Badge>}
            <span className="ml-auto text-[11px] text-muted">{ago(r.created_at)}</span>
          </div>
          {r.summary && <p className="mt-1.5 text-xs text-muted">{r.summary}</p>}
          {(r.url || r.claims?.length > 0) && (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer text-muted hover:text-fg">Sources{r.claims?.length ? ` (${r.claims.length})` : ""}</summary>
              <ul className="mt-2 space-y-1">
                {r.url && <li><a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent">{host(r.url)}<ExternalLink size={10} /></a></li>}
                {r.claims?.map((c: { claim: string; url: string; status: string }, i: number) => (
                  <li key={i}>{c.status === "verified" ? "✓" : "?"} {c.claim} <a href={c.url} target="_blank" rel="noreferrer" className="text-muted hover:text-accent">({host(c.url)})</a></li>
                ))}
              </ul>
            </details>
          )}
        </Card>
      ))}
    </div>
  );
}

async function PeopleTab({ ws, id }: { ws: string; id: string }) {
  const rows = await core.listContacts(core.db(), ws, { projectId: id });
  return (
    <Card>
      <CardHeader title={`${rows.length} ${rows.length === 1 ? "person" : "people"}`} action={rows.length > 0 && <div className="flex gap-2">
        <ButtonLink href={`/api/projects/${id}/export?format=xlsx`} variant="secondary" prefetch={false}><Download size={13} /> Excel</ButtonLink>
        <ButtonLink href={`/api/projects/${id}/export?format=csv`} variant="ghost" prefetch={false}>CSV</ButtonLink>
      </div>} />
      {!rows.length ? <Empty title="No one yet">People the AI finds and checks show up here.</Empty> : (
        <Table>
          <thead><tr>{["Name", "Where", "Email", "Status", "Why them"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <td className={td}><Link href={`/contacts?contact=${c.id}`} className="font-medium hover:text-accent">{c.full_name}</Link><div className="text-[11px] text-muted">{c.role ?? ""}</div></td>
                <td className={`${td} text-xs`}>{c.organization ?? "—"}</td>
                <td className={`${td} text-xs`}>{c.emails?.[0] ?? "—"}{c.suppressed && <Badge tone="err" className="ml-1">Do not contact</Badge>}</td>
                <td className={td}><Badge tone={statusTone(c.project_status)}>{label(c.project_status)}</Badge></td>
                <td className={`${td} max-w-80 text-xs text-muted`}><span className="line-clamp-2">{c.alignment ?? "—"}</span></td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

async function EmailsTab({ ws, id, draft }: { ws: string; id: string; draft?: string }) {
  const drafts = await core.listDrafts(core.db(), ws, { projectId: id });
  if (!drafts.length) return <Card><Empty title="No emails yet">The AI writes an email for each good match. You approve before anything sends.</Empty></Card>;
  const selected = draft ?? drafts.find((d) => d.status === "pending_approval")?.id ?? drafts[0].id;
  return (
    <div className="grid gap-4 xl:grid-cols-[320px_1fr]">
      <Card className="max-h-[80vh] overflow-y-auto">
        <ul className="divide-y divide-line">
          {drafts.map((d) => {
            const [txt, tone] = STATE[d.status] ?? [label(d.status), "neutral"];
            return (
              <li key={d.id}>
                <Link href={`/projects/${id}?tab=emails&draft=${d.id}`} className={`block px-3 py-2.5 hover:bg-panel-2/60 ${d.id === selected ? "bg-accent-soft" : ""}`}>
                  <div className="flex items-center justify-between gap-2"><span className="truncate text-[13px] font-medium">{d.contact_name ?? d.to_email}</span><Badge tone={tone}>{txt}</Badge></div>
                  <div className="truncate text-xs text-muted">{d.kind === "follow_up" ? "Follow-up · " : ""}{d.subject}</div>
                </Link>
              </li>
            );
          })}
        </ul>
      </Card>
      <DraftReview workspaceId={ws} draftId={selected} />
    </div>
  );
}

async function InboxTab({ id }: { id: string }) {
  const threads = await core.db()`select t.id, t.subject, t.last_message_at, t.needs_review,
      (select from_email from email_messages m where m.thread_id = t.id order by sent_at desc limit 1) as last_from,
      (select classification from email_messages m where m.thread_id = t.id and direction = 'inbound' order by sent_at desc limit 1) as classification,
      (select bool_or(is_unread) from email_messages m where m.thread_id = t.id) as unread
    from thread_project_links l join email_threads t on t.id = l.thread_id where l.project_id = ${id} order by t.last_message_at desc nulls last limit 200`;
  if (!threads.length) return <Card><Empty title="No replies yet">Replies to this project's emails show up here.</Empty></Card>;
  return (
    <Card>
      <ul className="divide-y divide-line">
        {threads.map((t) => (
          <li key={t.id}>
            <Link href={`/inbox?thread=${t.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-panel-2/60">
              <div className="min-w-0 flex-1">
                <div className={`truncate text-[13px] ${t.unread ? "font-semibold" : ""}`}>{t.subject || "(no subject)"}</div>
                <div className="truncate text-xs text-muted">{t.last_from}</div>
              </div>
              {t.classification && <Badge tone={core.POSITIVE.includes(t.classification) ? "ok" : "neutral"}>{core.CLASSIFICATION_LABEL[t.classification as keyof typeof core.CLASSIFICATION_LABEL] ?? t.classification}</Badge>}
              {t.needs_review && <Badge tone="warn">Check this</Badge>}
              <span className="w-16 text-right text-xs text-muted">{ago(t.last_message_at)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

async function AgentTab({ ws, id }: { ws: string; id: string }) {
  const sql = core.db();
  const [events, runs, usage, messages] = await Promise.all([
    core.listEvents(sql, ws, { projectId: id, limit: 100 }),
    sql`select * from ai_runs where project_id = ${id} order by created_at desc limit 20`,
    sql`select provider, model, usage_source, count(*)::int as calls, coalesce(sum(input_tokens),0)::bigint as input, coalesce(sum(output_tokens),0)::bigint as output,
      coalesce(sum(estimated_cost_usd),0)::float as cost from usage_records where project_id = ${id} group by 1,2,3 order by 1`,
    sql`select * from agent_messages where project_id = ${id} order by created_at desc limit 60`,
  ]);
  const changeRequests = messages.filter((m) => m.kind === "permanent_change_request" && ["new", "pending_answer"].includes(m.status));
  return (
    <div className="space-y-4">
      {changeRequests.map((m) => (
        <Card key={m.id} className="space-y-2 p-4 text-xs">
          <div className="text-[13px] font-medium">The AI suggests changing its instructions</div>
          <pre className="font-sans whitespace-pre-wrap text-muted">{m.content}</pre>
          <div className="flex gap-2">
            <ActionButton action={resolveChangeRequestAction} hidden={{ messageId: m.id, decision: "confirm" }} variant="primary">Accept</ActionButton>
            <ActionButton action={resolveChangeRequestAction} hidden={{ messageId: m.id, decision: "decline" }} variant="ghost">No thanks</ActionButton>
          </div>
        </Card>
      ))}
      <Card className="mx-auto max-w-3xl">
        <div className="flex max-h-[520px] min-h-40 flex-col-reverse gap-2 overflow-y-auto p-4">
          {messages.filter((m) => m.kind !== "permanent_change_request").map((m) => (
            <div key={m.id} className={`max-w-[85%] rounded-lg px-3 py-2 text-[13px] ${m.role === "user" ? "self-end bg-accent-soft" : "self-start border border-line"}`}>
              {m.kind === "temporary_instruction" && <div className="mb-1 text-[10px] uppercase tracking-wide text-muted">For this run only</div>}
              <div className="whitespace-pre-wrap">{m.content}</div>
              <div className="mt-1 text-[10px] text-muted">{ago(m.created_at)}{m.role === "user" && m.kind === "chat" && m.status === "new" ? " · waiting for reply" : ""}</div>
            </div>
          ))}
          {!messages.length && <p className="m-auto text-xs text-muted">Ask anything, like “What have you found so far?”</p>}
        </div>
        <ActionForm action={sendChatAction} hidden={{ projectId: id }} resetOnSuccess className="flex items-end gap-2 border-t border-line p-3">
          <Textarea name="content" rows={2} placeholder="Message the AI…" required className="flex-1" />
          <div className="flex flex-col gap-1">
            <Select name="kind" className="w-40"><option value="chat">Ask a question</option><option value="temporary_instruction">Tell it what to do</option></Select>
            <Submit>Send</Submit>
          </div>
        </ActionForm>
      </Card>
      <details className="mx-auto max-w-3xl">
        <summary className="cursor-pointer text-xs text-muted hover:text-fg">Technical details</summary>
        <div className="mt-3 space-y-4">
          <Card className="max-h-[420px] overflow-y-auto"><CardHeader title="Full log" /><LiveFeed initial={events as unknown as FeedEvent[]} projectId={id} showDebug /></Card>
          <Card>
            <CardHeader title="Runs" />
            <Table>
              <thead><tr>{["Status", "Steps", "Started", "Why it stopped"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className={td}><Badge tone={statusTone(r.status)}>{label(r.status)}</Badge></td>
                    <td className={`${td} tabular-nums`}>{r.step_count}</td>
                    <td className={`${td} text-xs`}>{dateTime(r.started_at)}</td>
                    <td className={`${td} max-w-72 text-xs text-muted`}>{r.stop_reason ?? "—"}</td>
                  </tr>
                ))}
                {!runs.length && <tr><td className={`${td} text-xs text-muted`} colSpan={4}>No runs yet.</td></tr>}
              </tbody>
            </Table>
          </Card>
          <Card>
            <CardHeader title="AI usage" />
            <Table>
              <thead><tr>{["AI", "Calls", "Tokens in", "Tokens out", "Cost"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>
                {usage.map((u, i) => (
                  <tr key={i} className="tabular-nums">
                    <td className={`${td} text-xs`}>{AI_NAME[u.provider] ?? u.provider}{u.model ? ` · ${u.model}` : ""}{u.usage_source === "unavailable" ? " · not reported" : ""}</td>
                    <td className={td}>{u.calls}</td><td className={td}>{Number(u.input).toLocaleString()}</td><td className={td}>{Number(u.output).toLocaleString()}</td>
                    <td className={td}>{u.provider === "openai_api" ? `${usd(u.cost)} est.` : "Included in plan"}</td>
                  </tr>
                ))}
                {!usage.length && <tr><td className={`${td} text-xs text-muted`} colSpan={5}>No AI calls yet.</td></tr>}
              </tbody>
            </Table>
          </Card>
        </div>
      </details>
    </div>
  );
}

async function SetupTab({ ws, p }: { ws: string; p: core.ProjectRow }) {
  const sql = core.db();
  const [versions, docs, assigned, accounts] = await Promise.all([
    core.getPromptVersions(sql, p.id), core.listDocuments(sql, ws),
    sql`select document_id, usage from project_documents where project_id = ${p.id}`,
    core.listEmailAccounts(sql, ws).then((a) => a.filter((x) => x.status === "connected")),
  ]);
  const cur = versions[0] ?? { version: 0, content: "" };
  const providers = [{ id: "codex_local", label: "ChatGPT (Codex)" }, { id: "openai_api", label: "OpenAI API (paid)" }, ...(core.config.simulatedProviders ? [{ id: "simulated", label: "Test mode" }] : [])];
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Card className="p-5">
        <h3 className="mb-3 text-[13px] font-semibold">Basics</h3>
        <ProjectSettings projectId={p.id} accounts={accounts.map((a) => ({ id: a.id, email: a.email, provider: a.provider }))} providers={providers}
          project={{ workflow: p.workflow, title: p.title, description: p.description, objective: p.objective, success_criteria: p.success_criteria, priority: p.priority, targets: p.targets, email: p.email_config as never, exec: p.execution_config as never }} />
      </Card>
      <Card className="p-5">
        <h3 className="mb-3 text-[13px] font-semibold">Instructions for the AI</h3>
        <PromptEditor projectId={p.id} content={cur.content} version={cur.version} />
        {versions.length > 1 && (
          <details className="mt-3 text-xs">
            <summary className="cursor-pointer text-muted hover:text-fg">Earlier versions ({versions.length - 1})</summary>
            <ul className="mt-2 divide-y divide-line rounded-md border border-line">
              {versions.slice(1).map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span>v{v.version} · {dateTime(v.created_at)}{v.note ? ` · ${v.note}` : ""}</span>
                  <ActionForm action={savePromptAction} hidden={{ projectId: p.id, content: v.content, note: `Restored from v${v.version}` }}><Submit variant="ghost">Restore</Submit></ActionForm>
                </li>
              ))}
            </ul>
          </details>
        )}
      </Card>
      <Card className="p-5">
        <h3 className="mb-3 text-[13px] font-semibold">Files</h3>
        <ProjectFiles projectId={p.id} docs={docs.map((d) => ({ id: d.id, title: d.title, filename: d.filename, category: d.category }))} assigned={Object.fromEntries(assigned.map((a) => [a.document_id, a.usage]))} />
      </Card>
      <details className="rounded-lg border border-line p-4">
        <summary className="cursor-pointer text-[13px] text-muted hover:text-fg">Archive or delete</summary>
        <div className="mt-3 flex flex-wrap items-start gap-4">
          {p.status !== "archived" && <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "archive" }}>Archive (keeps everything)</ActionButton>}
          <ActionForm action={deleteProjectAction} hidden={{ projectId: p.id }} className="flex items-center gap-2">
            <Input name="confirm" placeholder="Type DELETE" className="w-36" />
            <Submit variant="danger">Delete project</Submit>
          </ActionForm>
        </div>
      </details>
    </div>
  );
}
