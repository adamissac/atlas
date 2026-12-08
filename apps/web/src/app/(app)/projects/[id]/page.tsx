import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Download, ExternalLink } from "lucide-react";
import * as core from "@atlas/core";
import { answerQuestionAction, bulkResultStatusAction, introAction, deleteProjectAction, monitorAction, followUpAction, giveEmailAction, memoryAction, resultStatusAction, runControlAction, savePromptAction, updateContactNoteAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { ProjectStatus } from "@/components/project-status";
import { AutoRefresh } from "@/components/auto-refresh";
import { Steps } from "@/components/working";
import { DraftReview } from "@/components/draft-review";
import { LiveFeed, type FeedEvent } from "@/components/live-feed";
import { Badge, ButtonLink, Card, CardHeader, cn, Empty, Input, PageHeader, Segments, Select, Split, StatStrip, Table, Tabs, td, th, wideOnly, type Tone } from "@/components/ui";
import { ago, date, dateTime, host, label, statusTone, usd } from "@/lib/format";
import { requireSession } from "@/lib/session";
import { ProjectFiles, ProjectSettings, PromptEditor } from "./client";

export const metadata = { title: "Project" };
/** Three views of one project. Older links (emails, people, replies, chat, setup…) land on the view that now holds them. */
const OLD: Record<string, string> = {
  emails: "results", people: "results", contacts: "results", tracker: "results", replies: "results", inbox: "results", research: "results",
  chat: "overview", agent: "overview", setup: "instructions", prompt: "instructions", files: "instructions", settings: "instructions",
};
const AI_NAME: Record<string, string> = { atlas: "Atlas (built-in)", codex_local: "ChatGPT (Codex)", openai_api: "OpenAI API", simulated: "Test mode" };

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; draft?: string; item?: string; show?: string; q?: string; sort?: string; n?: string }> }) {
  const s = await requireSession();
  const { id } = await params;
  const sp = await searchParams;
  const sql = core.db();
  const p = await core.getProject(sql, s.workspaceId, id).catch(() => null);
  if (!p) notFound();
  const outreach = p.workflow === "outreach";
  // A link to one email opens the person it was written to.
  const item = sp.item ?? (sp.draft ? (await sql`select contact_id from email_drafts where id = ${sp.draft} and project_id = ${id}`)[0]?.contact_id : undefined);
  const want = OLD[sp.tab ?? ""] ?? sp.tab ?? (item ? "results" : "");
  const tab = ["overview", "results", "instructions"].includes(want) ? want : "overview";
  const [[counts], run] = await Promise.all([
    sql`select
      (select count(*)::int from project_contacts where project_id = ${id}) as contacts,
      (select count(*)::int from email_drafts where project_id = ${id} and status = 'pending_approval') as pending,
      (select count(*)::int from email_drafts where project_id = ${id} and status = 'approved') as approved,
      (select count(*)::int from email_drafts where project_id = ${id} and status in ('failed', 'uncertain')) as stuck,
      (select count(*)::int from project_contacts where project_id = ${id} and status not in ('discovered', 'skipped', 'do_not_contact')) as qualified,
      (select count(*)::int from project_contacts where project_id = ${id} and status = 'existing_relationship') as prior,
      (select count(*)::int from sent_messages where project_id = ${id} and source = 'atlas') as sent,
      (select count(distinct m.thread_id)::int from thread_project_links l join email_messages m on m.thread_id = l.thread_id where l.project_id = ${id} and m.direction = 'inbound'
        and coalesce(m.classification, '') not in ('automatic_response', 'delivery_failure')) as replies,
      (select count(*)::int from research_items where project_id = ${id} and kind in ('finding','opportunity') and coalesce(user_status, '') <> 'dismissed') as results,
      (select count(*)::int from research_items where project_id = ${id} and kind in ('finding','opportunity') and verification_status = 'verified') as verified_results,
      (select count(*)::int from research_items where project_id = ${id} and kind = 'opportunity' and user_status = 'applied') as applied,
      (select count(*)::int from research_items where project_id = ${id} and kind = 'opportunity' and (data->>'deadline') >= to_char(now(), 'YYYY-MM-DD') and coalesce(user_status, '') not in ('dismissed','applied')) as upcoming`,
    sql`select * from ai_runs where project_id = ${id} order by created_at desc limit 1`.then((r) => r[0]),
  ]);
  const running = run && ["queued", "running"].includes(run.status);
  const base = `/projects/${id}`;
  // Why the last run ended, said by kind (done, nothing left, a limit, a pause, a real error), with the one action that fits.
  const stopType = run && !running ? await core.stopEventType(sql, s.workspaceId, run.id) : null;
  const stop = run && !running ? core.describeStop(run as { status: string; stop_reason: string | null }, stopType) : null;
  // An empty list says which kind of empty it is: not started, looking now, nothing fit, or what stopped it.
  const noun = outreach ? "people" : p.workflow === "opportunities" ? "opportunities" : "findings";
  const emptyNote: { title: string; body: string; href?: string; go?: string } =
    p.status === "draft" ? { title: "Not started yet", body: "Check what Atlas understood, then press Start.", href: base, go: "Overview" }
    : running ? { title: "Atlas is looking now", body: `${noun[0].toUpperCase()}${noun.slice(1)} show up here as soon as each one is checked.` }
    : stop?.kind === "nothing_left" ? { title: `Atlas looked and found no ${noun} that fit`, body: stop.detail ?? "Broader instructions usually help: more places, more kinds of people, fewer must-haves.", href: `${base}?tab=instructions`, go: "Widen the search" }
    : stop && stop.tone !== "ok" ? { title: `No ${noun} yet`, body: stop.title, href: stop.action && stop.action !== "resume" ? ({ instructions: `${base}?tab=instructions`, connections: "/integrations", settings: "/settings", results: base } as Record<string, string>)[stop.action] : undefined, go: stop.go }
    : { title: `No ${noun} yet`, body: outreach ? "People Atlas finds and checks show up here, each with the email it wrote for you to approve." : "Each result shows its source, and Atlas opens that page to check the quoted evidence." };

  return (
    <>
      <PageHeader
        crumb={<Link href="/projects" className="hover:text-fg">← Projects</Link>}
        title={p.title}
        sub={<ProjectStatus status={p.status} run={{ status: run?.status ?? null, stop_reason: run?.stop_reason ?? null, stop_type: stopType }} />}
        actions={<RunControls id={id} status={p.status} runStatus={run?.status} />}
      />
      <Tabs base={base} active={tab} tabs={[
        { key: "overview", label: "Overview" },
        { key: "results", label: outreach ? "People and emails" : p.workflow === "opportunities" ? "Opportunities" : "Findings", count: outreach ? counts.contacts : counts.results },
        { key: "instructions", label: "Instructions" },
      ]} />
      {tab === "overview" && <Overview ws={s.workspaceId} p={p} counts={counts} run={run} stop={stop} />}
      {tab === "results" && (outreach ? <PeopleAndEmails ws={s.workspaceId} id={id} item={item} show={sp.show} q={sp.q} sort={sp.sort} n={Number(sp.n) || PAGE} empty={emptyNote} /> : <ResultsTab ws={s.workspaceId} p={p} empty={emptyNote} />)}
      {tab === "instructions" && <InstructionsTab ws={s.workspaceId} p={p} />}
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

/** What Atlas made of the request, the one thing to do next, the numbers that matter for this kind of project, and what happened lately. */
async function Overview({ ws, p, counts, run, stop }: { ws: string; p: core.ProjectRow; counts: Counts; run?: Record<string, any>; stop: core.StopView | null }) {
  const sql = core.db();
  const [events, coverage, accounts, conns, worker, follow] = await Promise.all([
    core.listEvents(sql, ws, { projectId: p.id, limit: 20 }), core.mailCoverage(sql, p.id), core.listEmailAccounts(sql, ws), core.listAIConnections(sql, ws), core.workerStatus(sql),
    core.followProject(sql, ws, p.id),
  ]);
  // Continuing is the Resume / Run again button beside the title, so a stop whose action is "resume" adds no button here.
  const stopHref: Record<string, string> = { results: `/projects/${p.id}?tab=results`, instructions: `/projects/${p.id}?tab=instructions`, connections: "/integrations", settings: "/settings" };
  const u = core.readUnderstanding(p);
  const outreach = p.workflow === "outreach";
  const reading = !!u && u.by === "rules" && !u.note && Date.now() - Date.parse(u.at || "") < 180_000;
  const drafts = outreach && p.execution_config.mode !== "research_only";
  const aiOk = p.execution_config.provider === "simulated" || (p.execution_config.provider === "atlas" ? await core.atlasModelsOnline() : p.execution_config.provider === "codex_local" ? core.chatGPTStatus(conns).status === "connected" : conns.some((c) => c.provider === "openai_api" && c.status === "connected"));
  const mailbox = accounts.find((a) => a.id === p.email_config.account_id && a.status === "connected");
  const running = run && ["queued", "running"].includes(run.status);
  // The one next thing, most blocking first.
  const next: { tone: Tone; text: string; href?: string; go?: string; detail?: string } =
    !aiOk ? { tone: "warn", text: "Connect an AI before this can start", href: "/integrations", go: "Connect" }
    : drafts && !mailbox ? { tone: "warn", text: accounts.some((a) => a.status === "connected") ? "Pick the mailbox these emails go from. Atlas can research and write drafts meanwhile, but nothing can be sent" : "Gmail isn't connected. Atlas can research and write drafts, but nothing can be sent until it is", href: accounts.some((a) => a.status === "connected") ? `/projects/${p.id}?tab=instructions` : "/integrations", go: accounts.some((a) => a.status === "connected") ? "Pick" : "Connect" }
    : counts.pending + counts.approved + counts.stuck ? { tone: "accent", text: needsYou(counts, follow?.needsFixing ?? 0), href: `/projects/${p.id}?tab=results&show=review`, go: "Review" }
    : running ? { tone: "ok", text: p.current_step ? `Working. ${p.current_step}` : "Working" }
    : u?.start_when_ready && !run ? { tone: "ok", text: u.question ? "Answer the question below and Atlas starts" : "Starts by itself as soon as Atlas has read your request" }
    : p.status === "draft" ? { tone: "neutral", text: "Check what Atlas understood, then press Start" }
    : stop ? { tone: stop.tone, text: stop.title, detail: stop.detail, href: stop.action && stop.action !== "resume" ? stopHref[stop.action] : undefined, go: stop.go }
    : { tone: "neutral", text: "Nothing waiting on you" };
  // Outcomes first: what is ready for the person, what went out, who answered. How Atlas got there is folded away.
  const [ready, replied] = drafts || outreach ? await Promise.all([
    sql`select d.id, v.subject, c.full_name, o.name as organization, d.kind from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version
      left join contacts c on c.id = d.contact_id left join organizations o on o.id = c.organization_id
      where d.workspace_id = ${ws} and d.project_id = ${p.id} and d.status in ('pending_approval','approved') order by d.created_at desc limit 6`,
    sql`select t.id, t.subject, coalesce(c.full_name, m.from_name) as from_name, m.from_email, m.classification, m.sent_at from thread_project_links l join email_threads t on t.id = l.thread_id
      join lateral (select from_name, from_email, classification, sent_at from email_messages m where m.thread_id = t.id and m.direction = 'inbound' and coalesce(m.classification, '') not in ('automatic_response', 'delivery_failure') order by m.sent_at desc limit 1) m on true
      left join lateral (select c.full_name from contact_email_addresses a join contacts c on c.id = a.contact_id where a.workspace_id = ${ws} and a.email_normalized = lower(m.from_email) limit 1) c on true
      where l.project_id = ${p.id} and t.workspace_id = ${ws} order by m.sent_at desc limit 4`,
  ]) : [[], []];
  const fresh = p.status === "draft" || !!u?.question || reading;
  // What Atlas understood, as plain pairs: who and where to look, then (outreach) what the emails are for and how they should go.
  const ec = p.email_config;
  const understood: [string, string][] = [
    ...Object.entries(p.targets ?? {}).filter(([k, v]) => k !== "min_relevance" && String(v).trim()).map(([k, v]) => [label(k), String(v)] as [string, string]),
    ...(drafts ? ([
      ["Emails are for", ec.purpose ? PURPOSE_LABEL[ec.purpose] : ""], ["Writing to", ec.audience ?? ""], ["You and them", ec.relationship ? RELATIONSHIP_LABEL[ec.relationship] : ""],
      ["Hoping for", ec.desired_result ?? ""], ["If not, asking for", ec.soft_ask ?? ""], ["Emails sound", ec.tone],
    ] as [string, string][]).filter(([, v]) => v) : []),
  ];
  const fullLog = (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer text-muted hover:text-fg">Every step, with the searches</summary>
      <div className="mt-1 max-h-[420px] overflow-y-auto rounded-md border border-line"><LiveFeed initial={events as unknown as FeedEvent[]} projectId={p.id} compact /></div>
    </details>
  );
  return (
    <div className="space-y-4">
      {(reading || running) && <AutoRefresh every={reading ? 3000 : 6000} />}
      <Card className="space-y-2 px-4 py-3 text-[13px]">
        <div className="flex flex-wrap items-center gap-3">
          <span className={cn("size-2 shrink-0 rounded-full", next.tone === "warn" ? "bg-warn" : next.tone === "accent" ? "bg-accent" : next.tone === "ok" ? "bg-ok" : next.tone === "err" ? "bg-err" : "bg-muted")} />
          <span className={cn("min-w-0 flex-1", next.tone === "accent" && "font-medium")}>{next.text}</span>
          {next.href && <ButtonLink href={next.tone === "accent" && ready[0] ? `/approvals?draft=${ready[0].id}` : next.href} variant={next.tone === "accent" ? "primary" : "secondary"}>{next.tone === "accent" ? "Review emails" : next.go}</ButtonLink>}
        </div>
        {next.detail && <p className="pl-5 text-xs text-muted">{next.detail}</p>}
        {/* F02: the one activity line. What it is doing now (from the last real step), this run's numbers, the project's totals.
            Opens to the readable steps; the full log with raw searches is one more click. */}
        {follow && (run || follow.steps.length > 0) ? (
          <Steps live={!!running} steps={follow.steps.filter((x) => !x.raw)} openWhileLive={false}
            title={<span>{running ? <span className="text-fg">{follow.phase ?? "Working"}…</span> : <>Last run{follow.runAt ? `, ${dateTime(follow.runAt)}` : ""}</>}
              <span className="text-muted"> · {runSummary(follow, outreach)}</span></span>}
            more={fullLog} />
        ) : events.length > 0 && (
          <details className="text-xs"><summary className="cursor-pointer text-muted hover:text-fg">Activity</summary>{fullLog}</details>
        )}
      </Card>

      {u?.question && !run && (
        <Card className="p-4">
          <div className="text-[13px] font-medium">Atlas has one question before it starts</div>
          <p className="mt-1 text-[13px]">{u.question}</p>
          <ActionForm action={answerQuestionAction} hidden={{ projectId: p.id }} resetOnSuccess className="mt-3 flex gap-2">
            <div className="min-w-0 flex-1"><Input name="answer" placeholder="Answer in a few words" aria-label="Your answer" required /></div>
            <Submit>Answer</Submit>
          </ActionForm>
          <p className="mt-2 text-xs text-muted">Or press Start and Atlas goes with its best guess.</p>
        </Card>
      )}

      {(run || counts.contacts > 0 || counts.results > 0) && (
        <StatStrip items={(outreach
          ? [["Emails need you", counts.pending + counts.approved + counts.stuck, "&show=review"], ["Sent", counts.sent, "&show=sent"], ["Replied", counts.replies, "&show=replied"],
            ["People found", counts.qualified < counts.contacts ? <>{counts.contacts}<span className="ml-1.5 text-xs font-normal text-muted">{counts.qualified} a good match</span></> : counts.contacts, ""]]
          : [[p.workflow === "opportunities" ? "Opportunities" : "Findings", counts.results, ""], ["Verified", counts.verified_results, ""],
            ...(p.workflow === "opportunities" ? [["Deadline ahead", counts.upcoming, ""], ["Applied", counts.applied, ""]] : [])]
        ).map(([name, value, q]) => ({ label: String(name), value: value as ReactNode, href: `/projects/${p.id}?tab=results${q}` }))} />
      )}
      {outreach && counts.prior > 0 && <p className="-mt-2 text-xs text-muted">{counts.prior} {counts.prior === 1 ? "person" : "people"} you had already emailed {counts.prior === 1 ? "was" : "were"} left out of first emails.</p>}

      {ready.length > 0 && (
        <Card>
          <CardHeader title="Ready for you" action={counts.pending + counts.approved > ready.length ? <Link href={`/projects/${p.id}?tab=results&show=review`} className="text-xs text-muted hover:text-fg">All {counts.pending + counts.approved}</Link> : undefined} />
          <ul className="divide-y divide-line">
            {ready.map((d) => (
              <li key={d.id}>
                <Link href={`/approvals?draft=${d.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-panel-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium">{d.full_name ?? "Someone"}{d.organization && <span className="font-normal text-muted"> · {d.organization}</span>}</div>
                    <div className="truncate text-xs text-muted">{d.kind === "follow_up" ? "Follow-up: " : d.kind === "reply" ? "Reply: " : ""}{d.subject}</div>
                  </div>
                  <span className="shrink-0 text-xs text-muted">Review ›</span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {replied.length > 0 && (
        <Card>
          <CardHeader title="Latest replies" />
          <ul className="divide-y divide-line">
            {replied.map((t) => (
              <li key={t.id}>
                <Link href={`/inbox?thread=${t.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-panel-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium">{t.from_name || t.from_email}</div>
                    <div className="truncate text-xs text-muted">{t.classification ? `${label(t.classification)} · ` : ""}{t.subject}</div>
                  </div>
                  <span className="shrink-0 text-xs text-muted">{dateTime(t.sent_at)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <details open={fresh} className="group relative">
          <summary className="cursor-pointer px-4 py-3 pr-16 text-[13px] font-semibold">{p.brief ? "What Atlas understood" : "Goal"}</summary>
          <Link href={`/projects/${p.id}?tab=instructions`} className="absolute top-3 right-4 text-xs text-muted hover:text-fg">Edit</Link>
          <div className="border-t border-line">
            <div className="space-y-3 p-4 text-[13px]">
                {p.brief && <p className="border-l-2 border-line pl-3 whitespace-pre-wrap text-muted">You asked: {p.brief.length > 400 ? `${p.brief.slice(0, 400)}…` : p.brief}</p>}
                <p>{(u?.by === "ai" ? u.summary : p.objective) || <span className="text-muted">No goal yet. Say what you want in Instructions, or ask Atlas.</span>}</p>
                {reading && worker.macOnline && <p className="text-xs text-muted">Atlas is reading your request…</p>}
                {u?.by === "rules" && !u.note && !worker.macOnline && p.execution_config.provider === "codex_local" && <p className="text-xs text-muted">This is a first guess. Atlas reads the request properly when your Mac is on (the AI runs there).</p>}
                {u?.note && <p className="text-xs text-warn">{u.note}</p>}
                {u?.attach && (u.attach.filename
                  ? <p className="text-xs">Every email gets your résumé attached: <span className="font-medium">{u.attach.filename}</span></p>
                  : <p className="text-xs text-warn">You asked to attach your résumé, but there is none in Library yet. <Link href="/files" className="underline">Upload it</Link> and the emails will carry it.</p>)}
                {understood.length > 0 && (
                  <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[max-content_1fr]">
                    {understood.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>)}
                  </dl>
                )}
                {u?.based_on && <p className="text-xs"><span className="text-muted">Based on </span><Link href={`/projects/${u.based_on.id}`} className="underline hover:text-accent">{u.based_on.title}</Link></p>}
                {!!u?.assumptions.length && (
                  <div className="text-xs">
                    <div className="text-muted">Atlas assumed</div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">{u.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
                    <p className="mt-2 text-muted">Wrong? Tell Ask Atlas, or edit it in Instructions.</p>
                  </div>
                )}
                {coverage.map((c) => (
                  <p key={c.email} className="text-xs text-muted">
                    Past emails in {c.email}: {c.status === "done" ? `searched (${c.scanned} checked, ${c.stored} new)` : c.status === "error" ? <span className="text-err">search stopped: {c.error}</span> : `searching… ${c.scanned} checked so far`}
                  </p>
                ))}
              </div>
          </div>
        </details>
      </Card>

    </div>
  );
}

const PURPOSE_LABEL: Record<string, string> = { research_position: "Getting involved in their research", discussion: "Discussing their work", job: "A job or internship", networking: "Advice or a short chat", other: "What you asked" };
const RELATIONSHIP_LABEL: Record<string, string> = { first_contact: "First contact", met_before: "You've met", referred: "Someone referred you", existing: "You already know them" };

/** This run's numbers, then the project's totals, in a few words. Only counted things; nothing estimated. */
function runSummary(f: core.ProjectFollow, outreach: boolean) {
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const pl = f.pipeline;
  const left = pl ? [pl.alreadyEmailed && `${pl.alreadyEmailed} already emailed`, pl.notFit && `${pl.notFit} not a fit`, pl.unconfirmed && `${pl.unconfirmed} not confirmed`,
    pl.noAddress && `${pl.noAddress} with no published address`].filter(Boolean) : [];
  const run = [n(f.searches, "web search", "web searches"),
    pl ? `${pl.found} found, ${pl.checked} checked${left.length ? ` (${left.join(", ")})` : ""}` : `${f.foundThisRun} new`,
    pl?.written ? `${n(pl.written, "email")} written` : null].filter(Boolean).join(", ");
  const all = outreach
    ? `${f.waiting} waiting for you${f.needsFixing ? ` (${f.needsFixing} ${f.needsFixing === 1 ? "needs" : "need"} fixing)` : ""}, ${f.sent} sent`
    : `${f.results}`;
  return `this run: ${run} · in all: ${all}`;
}

/** What the waiting emails need, in a few words: read and approve, fix, send, or look at a send that didn't go. */
function needsYou(c: Counts, fixing: number) {
  const parts = [
    c.pending - fixing > 0 && `${c.pending - fixing} to read and approve`, fixing > 0 && `${fixing} to fix`,
    c.approved > 0 && `${c.approved} approved, not sent yet`, c.stuck > 0 && `${c.stuck} didn't send`,
  ].filter(Boolean);
  const n = c.pending + c.approved + c.stuck;
  return `${n} ${n === 1 ? "email needs" : "emails need"} you: ${parts.join(", ")}`;
}

/** The one list for an outreach project: every person, where they stand, and (on the right) everything about the one you pick. */
const PAGE = 100;

type EmptyNote = { title: string; body: string; href?: string; go?: string };
const EmptyCard = ({ e }: { e: EmptyNote }) => <Card><Empty title={e.title} action={e.href ? <ButtonLink href={e.href}>{e.go}</ButtonLink> : undefined}>{e.body}</Empty></Card>;

async function PeopleAndEmails({ ws, id, item, show = "", q = "", sort = "", n = PAGE, empty }: { ws: string; id: string; item?: string; show?: string; q?: string; sort?: string; n?: number; empty: EmptyNote }) {
  const all = await core.trackerRows(core.db(), ws, id);
  if (!all.length) return <EmptyCard e={empty} />;
  const needle = q.trim().toLowerCase();
  const rows = all
    .filter((r) => core.inFilter(r.where, show))
    .filter((r) => !needle || [r.contact_name, r.institution, r.email, r.subject, r.next_action, r.notes, r.alignment].some((v) => v?.toLowerCase().includes(needle)));
  // Best match first unless asked otherwise.
  if (sort === "name") rows.sort((a, b) => a.contact_name.localeCompare(b.contact_name));
  if (sort === "recent") rows.sort((a, b) => +new Date(b.sent_date ?? b.updated_at) - +new Date(a.sent_date ?? a.updated_at));
  const href = (o: { item?: string; show?: string; sort?: string; n?: number }) => `/projects/${id}?${new URLSearchParams(Object.entries({ tab: "results", show: o.show ?? show, q, sort: o.sort ?? sort, item: o.item, n: o.n && o.n !== PAGE ? String(o.n) : "" }).filter(([, v]) => v) as [string, string][])}`;
  const shown = rows.slice(0, Math.max(PAGE, n));
  const picked = item ? all.find((r) => r.contact_id === item) : undefined;
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <Segments items={core.STAGE_FILTERS.map(([k, l]) => [k, l, all.filter((r) => core.inFilter(r.where, k)).length] as const)
          .filter(([k, , n]) => !k || k === show || n > 0) // a filter shows only when someone is in it
          .map(([k, l, n]) => ({ href: href({ show: k, item: undefined }).replace(/&show=$/, ""), label: `${l}${k ? ` ${n}` : ""}`, active: k === show }))} />
        <div className="flex gap-3 pt-2 text-xs">
          <a href={`/api/projects/${id}/export?format=md`} className="inline-flex items-center gap-1 text-muted hover:text-fg"><Download size={12} />Report</a>
          <a href={`/api/projects/${id}/export?format=xlsx`} className="inline-flex items-center gap-1 text-muted hover:text-fg"><Download size={12} />Excel</a>
          <a href={`/api/projects/${id}/export?format=csv`} className="inline-flex items-center gap-1 text-muted hover:text-fg"><Download size={12} />CSV</a>
        </div>
      </div>
      <Split
        picked={!!picked}
        back={href({ item: undefined })}
        cols="lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]"
        list={
          <Card>
            <form action={`/projects/${id}`} className="flex flex-wrap gap-2 border-b border-line p-2">
              <input type="hidden" name="tab" value="results" />{show && <input type="hidden" name="show" value={show} />}
              <div className="min-w-0 flex-1 basis-full sm:basis-40"><Input name="q" defaultValue={q} placeholder="Search people, schools, notes" aria-label="Search this list" /></div>
              <Select name="sort" defaultValue={sort} aria-label="Order" className="min-w-0 flex-1 sm:w-36 sm:flex-none"><option value="">Best match</option><option value="recent">Most recent</option><option value="name">Name</option></Select>
              <Submit variant="secondary">Go</Submit>
            </form>
            {!rows.length ? <Empty title="Nobody here">{needle ? `Nothing matches “${q}”.` : "No one is in this state right now."}</Empty> : (
              <Table>
                <thead><tr>{["Person", "Match", "Where it stands", "Last", "Next"].map((h, i) => <th key={h} className={cn(th, (i === 1 || i >= 3) && wideOnly, i >= 3 && picked && "lg:hidden")}>{h}</th>)}</tr></thead>
                <tbody>
                  {shown.map((r) => {
                    const st = r.where;
                    return (
                      <tr key={r.contact_id} className={cn("hover:bg-panel-2", r.contact_id === item && "bg-panel-2")}>
                        <td className={td}><Link href={href({ item: r.contact_id })} className="font-medium hover:text-accent">{r.contact_name}</Link><div className="text-xs text-muted">{r.institution ?? ""}</div></td>
                        <td className={`${td} ${wideOnly} tabular-nums`}>{r.alignment_score === null ? "–" : Math.round(Number(r.alignment_score))}</td>
                        <td className={td}><Badge tone={st.tone}>{st.label}</Badge></td>
                        <td className={cn(td, wideOnly, picked && "lg:hidden", "text-xs text-muted")}>{r.sent_date ? `Sent ${date(r.sent_date)}` : ago(r.updated_at)}</td>
                        <td className={cn(td, wideOnly, picked && "lg:hidden", "max-w-56 text-xs text-muted")}><span className="line-clamp-2">{st.next ?? r.next_action ?? "–"}</span></td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
            {rows.length > shown.length && (
              <div className="border-t border-line px-3 py-2 text-xs text-muted">
                Showing {shown.length} of {rows.length}. <Link href={href({ item, n: shown.length + PAGE })} className="text-accent underline">Show {Math.min(PAGE, rows.length - shown.length)} more</Link>
              </div>
            )}
          </Card>
        }
        detail={picked && <PersonDetail ws={ws} id={id} r={picked} />}
      />
    </>
  );
}

/** Everything about one person in this project: why them, the email, the conversation, your notes. Nothing here is a copy. */
async function PersonDetail({ ws, id, r }: { ws: string; id: string; r: core.TrackerRow }) {
  const claims = await core.db()`select id, claim, source_url, verification_status from research_claims where project_id = ${id} and contact_id = ${r.contact_id} and workspace_id = ${ws} order by retrieved_at limit 12`;
  // Every paper Atlas found for them, not only the first (the list and the export keep one column).
  const work = await core.db()`select id, title, url, verification_status from research_items where project_id = ${id} and contact_id = ${r.contact_id} and workspace_id = ${ws}
    and kind = 'publication' and verification_status <> 'rejected' order by created_at limit 8`;
  const st = r.where;
  // Someone the owner already knows who is linked to this person: one line, only when there is one, and not again once asked.
  const [intro] = await core.db()`select d.id, c.full_name from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version left join contacts c on c.id = d.contact_id
    where d.workspace_id = ${ws} and d.project_id = ${id} and d.kind = 'intro' and d.status not in ('rejected', 'superseded', 'failed') and v.body_text ilike ${"%" + r.contact_name + "%"} order by d.created_at desc limit 1`;
  const known = intro || r.next_action?.startsWith("Intro ask") ? undefined : (await core.warmPaths(core.db(), ws, r.contact_id))[0];
  const timeline = await core.personTimeline(core.db(), ws, r.contact_id);
  // Gmail's own search for every email with them: the way into history Atlas didn't keep (it keeps only project mail).
  const [box] = await core.db()`select a.email, a.provider from projects p join email_accounts a on a.id::text = p.email_config->>'account_id' where p.id = ${id} and p.workspace_id = ${ws}`;
  const mailbox = r.email_account ?? (box?.provider === "gmail" ? box.email : null);
  const gmailHistory = r.email && mailbox ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(mailbox)}#search/${encodeURIComponent(r.email)}` : null;
  const current = r.open_draft_id ?? r.draft_id;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={r.contact_name} sub={[r.role, r.department, r.institution].filter(Boolean).join(" · ")} action={<Badge tone={st.tone}>{st.label}</Badge>} />
        <div className="space-y-3 p-4 text-[13px]">
          {(st.reason || st.next) && <p className="text-xs"><span className="text-muted">{st.reason}{st.reason && st.next ? ". " : ""}</span>{st.next && <span className="font-medium">{st.next}.</span>}</p>}
          <div className="text-xs text-muted">{r.email ?? "No email found"}{r.email && (!r.email_verified ? " · not confirmed" : r.email_source ? " · found on an official page" : " · given by you")} · <Link href={`/contacts?contact=${r.contact_id}`} className="underline hover:text-fg">Full record</Link></div>
          {!r.email && (
            <ActionForm action={giveEmailAction} hidden={{ projectId: id, contactId: r.contact_id }} className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted">Atlas found no published address and never guesses one. Know it yourself?</span>
              <div className="min-w-0 flex-1 basis-48"><Input name="email" type="email" placeholder="their@email" aria-label="Their email address" required /></div>
              <Submit variant="secondary">Use this address</Submit>
            </ActionForm>
          )}
          {intro && (
            <p className="rounded-md bg-panel-2 px-3 py-2">Atlas wrote {intro.full_name} asking for an intro. <Link href={`/approvals?draft=${intro.id}`} className="text-accent underline">Review it</Link></p>
          )}
          {known && (
            <div className="flex flex-wrap items-center gap-2 rounded-md bg-panel-2 px-3 py-2">
              <span>You've emailed back and forth with <span className="font-medium">{known.name}</span>{known.why === "same_place" ? `, also at ${known.organization ?? r.institution ?? "the same place"}` : `, who was on a thread with ${r.contact_name.split(" ")[0]}`}. They might know {r.contact_name.split(" ")[0]}. Ask for an intro?</span>
              <ActionButton action={introAction} hidden={{ projectId: id, contactId: r.contact_id, connectorId: known.contactId }} variant="secondary">Write it</ActionButton>
            </div>
          )}
          {r.alignment && <div><div className="text-xs text-muted">Why this person</div><p className="mt-1">{r.alignment}</p></div>}
          {work.length > 0 && (
            <div>
              <div className="text-xs text-muted">{work.length === 1 ? "Their work Atlas found" : `Their work Atlas found (${work.length}${work.length === 8 ? "+" : ""})`}</div>
              <ul className="mt-1 space-y-0.5 text-xs">
                {work.map((w) => (
                  <li key={w.id}>{w.url ? <a href={w.url} target="_blank" rel="noreferrer" className="hover:text-accent">{w.title} <span className="text-muted">({host(w.url)})</span></a> : w.title}
                    {w.verification_status !== "verified" && <span className="text-warn"> · not checked</span>}</li>
                ))}
              </ul>
            </div>
          )}
          {claims.length > 0 && (
            <ul className="space-y-1 text-xs">
              {claims.map((c) => (
                <li key={c.id}><span className={c.verification_status === "verified" ? "text-ok" : "text-warn"}>{c.verification_status === "verified" ? "Checked" : "Not checked"}</span> · {c.claim}{" "}
                  <a href={c.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-accent">{host(c.source_url)}<ExternalLink size={10} /></a></li>
              ))}
            </ul>
          )}
          {r.follow_up_date && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span>{new Date(r.follow_up_date) <= new Date() ? "A follow-up is due now" : `A follow-up is planned for ${date(r.follow_up_date)}`}. Atlas drafts it for your OK and never sends it on its own.</span>
              <ActionButton action={followUpAction} hidden={{ projectId: id, contactId: r.contact_id, op: "snooze" }} variant="ghost">Later (1 week)</ActionButton>
              <ActionButton action={followUpAction} hidden={{ projectId: id, contactId: r.contact_id, op: "cancel" }} variant="ghost">Don&apos;t follow up</ActionButton>
            </div>
          )}
          {r.outreach_status === "existing_relationship" && (
            <p className="rounded-md bg-panel-2 px-3 py-2 text-xs">
              You&apos;ve already been in touch with {r.contact_name.split(" ")[0]}, so Atlas didn&apos;t write a first email.{" "}
              {timeline.length ? "Your emails with them are below." : "Atlas keeps only mail about your projects, so the earlier emails are in your mailbox."}
              {gmailHistory && <> <a href={gmailHistory} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent underline">See them in Gmail<ExternalLink size={10} /></a></>}
            </p>
          )}
        </div>
      </Card>
      {current ? <DraftReview workspaceId={ws} draftId={current} /> : <Card className="p-4 text-[13px] text-muted">No email written for this person{r.next_action ? `: ${r.next_action}` : ""}.</Card>}
      {timeline.length > 0 && (
        <Card>
          <CardHeader title="Your emails with them" action={gmailHistory ? <a href={gmailHistory} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">All in Gmail<ExternalLink size={10} /></a> : undefined} />
          <ol className="divide-y divide-line">
            {timeline.map((t, i) => {
              const who = t.kind === "received" ? r.contact_name.split(" ")[0] : t.kind === "sent" ? "You" : `${t.draft_kind === "follow_up" ? "Follow-up" : t.draft_kind === "reply" ? "Reply" : t.draft_kind === "initial" ? "First email" : "Email"}, not sent yet`;
              const note = t.kind === "received" && t.classification && t.classification !== "unclassified" ? label(t.classification) : t.kind === "draft" ? (t.draft_status === "pending_approval" ? "Needs your OK" : t.draft_status === "approved" ? "Ready to send" : t.draft_status === "failed" ? "Didn't send" : label(t.draft_status)) : null;
              const link = t.kind === "draft" && t.draft_id ? `/approvals?draft=${t.draft_id}` : t.thread_id ? `/inbox?thread=${t.thread_id}` : null;
              return (
                <li key={i} className="flex gap-3 px-4 py-2.5 text-[13px]">
                  <span className="w-16 shrink-0 text-xs text-muted tabular-nums">{date(t.at)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className={cn("font-medium", t.kind === "draft" && "text-accent")}>{who}</span>
                      {note && <span className="text-xs text-muted">{note}</span>}
                    </div>
                    <div className="truncate text-xs text-muted">{link ? <Link href={link} className="hover:text-fg">{t.subject || "(no subject)"}</Link> : t.subject || "(no subject)"}{t.snippet ? ` · ${t.snippet}` : ""}</div>
                  </div>
                </li>
              );
            })}
          </ol>
        </Card>
      )}
      <Card className="p-4">
        <ActionForm action={updateContactNoteAction} hidden={{ projectId: id, contactId: r.contact_id }} className="space-y-2">
          <Input name="nextAction" defaultValue={r.next_action ?? ""} placeholder="Next step" aria-label="Next step" />
          <Input name="notes" defaultValue={r.notes ?? ""} placeholder="Notes" aria-label="Notes" />
          <label className="flex items-center gap-2 text-xs text-muted">Remind me on <Input name="remindOn" type="date" defaultValue={r.remind_on ?? ""} className="w-44" aria-label="Remind me on" /></label>
          <Submit variant="secondary">Save</Submit>
        </ActionForm>
      </Card>
    </div>
  );
}

const USER_STATUS: [string, string][] = [["new", "New"], ["interested", "Interested"], ["applied", "Applied"], ["dismissed", "Dismissed"]];

async function ResultsTab({ ws, p, empty }: { ws: string; p: core.ProjectRow; empty: EmptyNote }) {
  const opp = p.workflow === "opportunities";
  const items = await core.db()`select * from research_items where project_id = ${p.id} and workspace_id = ${ws} and kind in ('finding','opportunity')
    order by coalesce(user_status, '') = 'dismissed', ${opp ? core.db()`(data->>'deadline') nulls last,` : core.db()``} created_at desc limit 500`;
  if (!items.length) return <EmptyCard e={empty} />;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
        <ActionForm id="bulk-results" action={bulkResultStatusAction} resetOnSuccess className="mr-auto flex flex-wrap items-center gap-2">
          <span className="text-muted">Tick results, then mark them</span>
          <Select name="status" defaultValue="dismissed" className="w-32" aria-label="Mark ticked results as">{USER_STATUS.filter(([v]) => opp || v !== "applied").map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
          <Submit variant="secondary">Mark ticked</Submit>
        </ActionForm>
        <a href={`/api/projects/${p.id}/export?format=md`} className="inline-flex items-center gap-1 text-muted hover:text-fg"><Download size={12} />Report</a>
        <a href={`/api/projects/${p.id}/export?format=csv`} className="inline-flex items-center gap-1 text-muted hover:text-fg"><Download size={12} />CSV</a>
        <a href={`/api/projects/${p.id}/export?format=xlsx`} className="inline-flex items-center gap-1 text-muted hover:text-fg"><Download size={12} />Excel</a>
      </div>
      {items.map((r) => {
        const d = r.data as Record<string, string | null>;
        const past = !!d.deadline && d.deadline < today;
        return (
          <Card key={r.id} className={r.user_status === "dismissed" ? "p-4 opacity-50" : "p-4"}>
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <input type="checkbox" name="ids" value={r.id} form="bulk-results" aria-label={`Tick ${r.title}`} />
              <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium hover:text-accent">{r.title}<ExternalLink size={11} /></a>
              {d.organization && <span className="text-xs text-muted">· {d.organization}</span>}
              {r.verification_status === "verified" ? <Badge tone="ok">Verified</Badge> : r.verification_status === "partially_verified" ? <Badge tone="warn">Partly verified</Badge> : <Badge tone="warn">Unverified</Badge>}
              {d.deadline && <Badge tone={past ? "err" : "neutral"}>{past ? "Closed " : "Due "}{d.deadline}</Badge>}
              {d.location && <span className="text-xs text-muted">{d.location}</span>}
              <ActionForm action={resultStatusAction} hidden={{ itemId: r.id }} className="ml-auto flex items-center gap-1">
                <Select name="status" defaultValue={r.user_status ?? "new"} className="w-32" aria-label="Your mark">{USER_STATUS.filter(([v]) => opp || v !== "applied").map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
                <Submit variant="secondary">Save</Submit>
              </ActionForm>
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

/** Runs, usage and the raw log. For when something looks wrong, not for daily use. */
async function Technical({ ws, id }: { ws: string; id: string }) {
  const sql = core.db();
  const [events, runs, usage] = await Promise.all([
    core.listEvents(sql, ws, { projectId: id, limit: 100 }),
    sql`select * from ai_runs where project_id = ${id} order by created_at desc limit 20`,
    sql`select provider, model, usage_source, count(*)::int as calls, coalesce(sum(input_tokens),0)::bigint as input, coalesce(sum(output_tokens),0)::bigint as output,
      coalesce(sum(estimated_cost_usd),0)::float as cost from usage_records where project_id = ${id} and usage_source <> 'reserved' group by 1,2,3 order by 1`,
  ]);
  return (
      <details>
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
  );
}

async function InstructionsTab({ ws, p }: { ws: string; p: core.ProjectRow }) {
  const sql = core.db();
  const rules = (await core.listMemory(sql, ws)).filter((m) => m.project_id === p.id);
  const [versions, docs, assigned, accounts] = await Promise.all([
    core.getPromptVersions(sql, p.id), core.listDocuments(sql, ws),
    sql`select document_id, usage from project_documents where project_id = ${p.id}`,
    core.listEmailAccounts(sql, ws).then((a) => a.filter((x) => x.status === "connected")),
  ]);
  const cur = versions[0] ?? { version: 0, content: "" };
  // The paid OpenAI API is not offered any more; a project already set to it keeps showing it so it can be switched off.
  const providers = [{ id: "codex_local", label: "ChatGPT (Codex)" }, { id: "atlas", label: "Atlas (built-in, no other AI account needed)" }, ...(p.execution_config.provider === "openai_api" ? [{ id: "openai_api", label: "OpenAI API (paid)" }] : []),
    ...(core.config.simulatedProviders ? [{ id: "simulated", label: "Test mode" }] : [])];
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      {p.brief && (
        <Card className="p-5">
          <h2 className="mb-2 text-sm font-semibold">What you asked</h2>
          <p className="whitespace-pre-wrap text-[13px] text-muted">{p.brief}</p>
        </Card>
      )}
      <Card>
        <CardHeader title="Rules for this project" sub="Things you told Atlas that apply here only. They apply to every email and search from now on" />
        <ul className="divide-y divide-line">
          {rules.map((m) => (
            <li key={m.id} className="flex items-start gap-3 px-4 py-3 text-[13px]">
              <Badge tone={m.kind === "exclusion" ? "warn" : "neutral"}>{m.kind === "exclusion" ? "Never mention" : m.kind === "instruction" ? "Instruction" : label(m.kind)}</Badge>
              <span className="min-w-0 flex-1 whitespace-pre-wrap">{m.value}</span>
              <ActionButton action={memoryAction} hidden={{ op: "delete", id: m.id }} variant="ghost">Remove</ActionButton>
            </li>
          ))}
          {!rules.length && <li className="px-4 py-3 text-[13px] text-muted">None yet. Tell Ask Atlas, e.g. “dont mention my gpa in this project”, or add one here</li>}
        </ul>
        <ActionForm action={memoryAction} hidden={{ op: "add", projectId: p.id }} resetOnSuccess className="flex flex-wrap gap-2 border-t border-line p-4">
          <Select name="kind" className="w-40" aria-label="Kind of rule"><option value="instruction">Instruction</option><option value="exclusion">Never mention</option></Select>
          <div className="min-w-0 flex-1 basis-48"><Input name="text" placeholder="e.g. only west coast schools" required /></div>
          <Submit variant="secondary">Add</Submit>
        </ActionForm>
      </Card>
      {p.workflow !== "outreach" && (
        <Card className="p-5">
          <h2 className="text-sm font-semibold">Check again for new results</h2>
          <p className="mb-3 text-[12px] text-muted">Atlas looks again on its own and tells you only when it finds something new.{p.monitor_last_at ? ` Last checked ${ago(p.monitor_last_at)}.` : ""}{p.monitor_next_at ? ` Next check ${date(p.monitor_next_at)}.` : ""}</p>
          <ActionForm action={monitorAction} hidden={{ projectId: p.id }} className="flex flex-wrap gap-2">
            <Select name="every" defaultValue={p.monitor_every ?? ""} className="w-40" aria-label="How often to check again">
              <option value="">Off</option><option value="daily">Every day</option><option value="weekly">Every week</option>
            </Select>
            <Submit variant="secondary">Save</Submit>
          </ActionForm>
        </Card>
      )}
      <Card className="p-5">
        <h2 className="mb-3 text-sm font-semibold">Basics</h2>
        <ProjectSettings projectId={p.id} atlasWebSearch={new core.AtlasProvider().getCapabilities().webSearch} accounts={accounts.map((a) => ({ id: a.id, email: a.email, provider: a.provider }))} providers={providers}
          project={{ workflow: p.workflow, title: p.title, description: p.description, objective: p.objective, success_criteria: p.success_criteria, priority: p.priority, targets: p.targets, email: p.email_config as never, exec: p.execution_config as never }} />
      </Card>
      <Card className="p-5">
        <h2 className="mb-3 text-sm font-semibold">Instructions for the AI</h2>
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
        <h2 className="mb-3 text-sm font-semibold">Files</h2>
        <ProjectFiles projectId={p.id} docs={docs.map((d) => ({ id: d.id, title: d.title, filename: d.filename, category: d.category }))} assigned={Object.fromEntries(assigned.map((a) => [a.document_id, a.usage]))} />
      </Card>
      <Technical ws={ws} id={p.id} />
      <details className="rounded-lg border border-line p-4">
        <summary className="cursor-pointer text-[13px] text-muted hover:text-fg">Archive or delete</summary>
        <div className="mt-3 flex flex-wrap items-start gap-4">
          {p.status !== "archived" && <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "archive" }}>Archive (keeps everything)</ActionButton>}
          <ActionButton action={deleteProjectAction} hidden={{ projectId: p.id }} variant="danger" next="/projects"
            confirm={`Delete “${p.title}”?\n\nIts people, findings and emails (sent and unsent) are removed from Atlas. Emails already sent stay in your Gmail. This can't be undone.`}>
            Delete project
          </ActionButton>
        </div>
      </details>
    </div>
  );
}
