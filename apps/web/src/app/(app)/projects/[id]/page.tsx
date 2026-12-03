import Link from "next/link";
import { notFound } from "next/navigation";
import { Download, ExternalLink } from "lucide-react";
import * as core from "@atlas/core";
import { deleteProjectAction, resolveChangeRequestAction, runControlAction, savePromptAction, sendChatAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { DraftReview } from "@/components/draft-review";
import { LiveFeed, type FeedEvent } from "@/components/live-feed";
import { Badge, ButtonLink, Card, CardHeader, Dot, Empty, Input, Notice, PageHeader, Select, Stat, Table, Tabs, Textarea, td, th } from "@/components/ui";
import { ago, date, dateTime, label, statusTone, usd } from "@/lib/format";
import { requireSession } from "@/lib/session";
import { ProjectFiles, ProjectSettings, PromptEditor } from "./client";

export const metadata = { title: "Project" };
const TABS = ["overview", "prompt", "research", "contacts", "emails", "inbox", "files", "agent", "tracker", "settings"] as const;

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; draft?: string }> }) {
  const s = await requireSession();
  const { id } = await params;
  const sp = await searchParams;
  const sql = core.db();
  const p = await core.getProject(sql, s.workspaceId, id).catch(() => null);
  if (!p) notFound();
  const tab = (TABS as readonly string[]).includes(sp.tab ?? "") ? sp.tab! : "overview";
  const [[counts], run] = await Promise.all([
    sql`select
      (select count(*)::int from project_contacts where project_id = ${id}) as contacts,
      (select count(*)::int from project_contacts where project_id = ${id} and status not in ('discovered','skipped')) as qualified,
      (select count(*)::int from email_drafts where project_id = ${id} and status not in ('superseded','rejected')) as drafts,
      (select count(*)::int from email_drafts where project_id = ${id} and status = 'pending_approval') as pending,
      (select count(*)::int from sent_messages where project_id = ${id} and source = 'atlas') as sent,
      (select count(distinct m.thread_id)::int from thread_project_links l join email_messages m on m.thread_id = l.thread_id where l.project_id = ${id} and m.direction = 'inbound') as replies,
      (select count(*)::int from research_items where project_id = ${id}) as research,
      (select count(*)::int from thread_project_links where project_id = ${id}) as threads,
      (select count(*)::int from project_documents where project_id = ${id}) as files`,
    sql`select * from ai_runs where project_id = ${id} order by created_at desc limit 1`.then((r) => r[0]),
  ]);
  const running = run && ["queued", "running"].includes(run.status);
  const base = `/projects/${id}`;

  return (
    <>
      <PageHeader
        crumb={<><Link href="/projects" className="hover:text-fg">Projects</Link> / {p.title}</>}
        title={p.title}
        sub={<span className="flex flex-wrap items-center gap-2"><Badge tone={statusTone(running ? "running" : p.status)}>{running ? <><Dot tone="ok" pulse /> {label(run.status)}</> : label(p.status)}</Badge>{label(p.type)} · {label(p.execution_config.provider)}{p.execution_config.model ? ` (${p.execution_config.model})` : ""} · {label(p.execution_config.mode)}{run?.stop_reason && !running ? <span className="text-muted">· {run.stop_reason}</span> : null}</span>}
        actions={<RunControls id={id} status={p.status} runStatus={run?.status} />}
      />
      <Tabs base={base} active={tab} tabs={[
        { key: "overview", label: "Overview" }, { key: "prompt", label: "Master prompt" }, { key: "research", label: "Research", count: counts.research },
        { key: "contacts", label: "Contacts", count: counts.contacts }, { key: "emails", label: "Emails", count: counts.drafts }, { key: "inbox", label: "Inbox", count: counts.threads },
        { key: "files", label: "Files", count: counts.files }, { key: "agent", label: "Agent" }, { key: "tracker", label: "Tracker" }, { key: "settings", label: "Settings" },
      ]} />
      {tab === "overview" && <Overview s={s} p={p} counts={counts} run={run} />}
      {tab === "prompt" && <PromptTab id={id} />}
      {tab === "research" && <ResearchTab ws={s.workspaceId} id={id} />}
      {tab === "contacts" && <ContactsTab ws={s.workspaceId} id={id} />}
      {tab === "emails" && <EmailsTab ws={s.workspaceId} id={id} draft={sp.draft} />}
      {tab === "inbox" && <InboxTab id={id} />}
      {tab === "files" && <FilesTab ws={s.workspaceId} id={id} />}
      {tab === "agent" && <AgentTab ws={s.workspaceId} id={id} />}
      {tab === "tracker" && <TrackerTab ws={s.workspaceId} id={id} />}
      {tab === "settings" && <SettingsTab ws={s.workspaceId} p={p} />}
    </>
  );
}

function RunControls({ id, status, runStatus }: { id: string; status: string; runStatus?: string }) {
  if (status === "archived") return <ActionButton action={runControlAction} hidden={{ projectId: id, op: "unarchive" }}>Unarchive</ActionButton>;
  return (
    <>
      {status === "active"
        ? <ActionButton action={runControlAction} hidden={{ projectId: id, op: "pause" }}>Pause</ActionButton>
        : <ActionButton action={runControlAction} hidden={{ projectId: id, op: "start" }} variant="primary">{runStatus === "paused" ? "Resume" : "Start agent"}</ActionButton>}
      {(runStatus === "running" || runStatus === "queued" || runStatus === "paused") && (
        <ActionButton action={runControlAction} hidden={{ projectId: id, op: "cancel" }} variant="ghost" confirm="Cancel the current run? Progress so far is kept; a new run starts fresh next time.">Cancel run</ActionButton>
      )}
    </>
  );
}

type Counts = Record<string, number>;
async function Overview({ s, p, counts, run }: { s: { workspaceId: string }; p: core.ProjectRow; counts: Counts; run?: Record<string, any> }) {
  const sql = core.db();
  const [events, [usage]] = await Promise.all([
    core.listEvents(sql, s.workspaceId, { projectId: p.id, limit: 40 }),
    sql`select coalesce(sum(coalesce(input_tokens,0)+coalesce(output_tokens,0)),0)::bigint as tokens, coalesce(sum(estimated_cost_usd),0)::float as cost,
      count(*) filter (where usage_source = 'unavailable')::int as unreported from usage_records where project_id = ${p.id}`,
  ]);
  const cp = (run?.checkpoint ?? {}) as { seen?: string[]; qualified?: number; summary?: string };
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Contacts" value={counts.contacts} sub={`${counts.qualified} qualified`} href={`/projects/${p.id}?tab=contacts`} />
        <Stat label="Awaiting approval" value={counts.pending} sub={`${counts.drafts} drafts`} href={`/projects/${p.id}?tab=emails`} />
        <Stat label="Sent" value={counts.sent} sub={`${counts.replies} replied`} href={`/projects/${p.id}?tab=tracker`} />
        <Stat label="AI usage" value={Number(usage.tokens).toLocaleString()} sub={`tokens${usage.cost ? ` · ${usd(usage.cost)} est.` : ""}${usage.unreported ? ` · ${usage.unreported} unreported` : ""}`} href={`/projects/${p.id}?tab=agent`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
        <Card>
          <CardHeader title="Objective" />
          <div className="space-y-3 p-4 text-[13px]">
            <p>{p.objective || <span className="text-muted">No objective set.</span>}</p>
            {p.success_criteria && <p className="text-muted"><span className="text-fg">Success: </span>{p.success_criteria}</p>}
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
              <dt className="text-muted">Current step</dt><dd>{p.current_step ?? "—"}</dd>
              <dt className="text-muted">Run</dt><dd>{run ? `${label(run.status)} · step ${run.step_count}/${p.execution_config.max_steps_per_run}` : "Never started"}</dd>
              <dt className="text-muted">Candidates reviewed</dt><dd>{cp.seen?.length ?? 0}</dd>
              <dt className="text-muted">Stop after</dt><dd>{p.execution_config.max_qualified_total} qualified · {p.execution_config.max_runtime_minutes} min</dd>
              <dt className="text-muted">Started</dt><dd>{date(p.start_date)}</dd>
              <dt className="text-muted">Deadline</dt><dd>{date(p.deadline)}</dd>
              <dt className="text-muted">Last activity</dt><dd>{ago(p.last_activity_at)}</dd>
            </dl>
            {run?.stop_reason && <Notice tone={run.status === "failed" ? "err" : "neutral"} title="Last stop reason">{run.stop_reason}</Notice>}
          </div>
        </Card>
        <Card className="max-h-[520px] overflow-y-auto">
          <CardHeader title="Live activity" />
          <LiveFeed initial={events as unknown as FeedEvent[]} projectId={p.id} compact />
        </Card>
      </div>
    </div>
  );
}

async function PromptTab({ id }: { id: string }) {
  const versions = await core.getPromptVersions(core.db(), id);
  const cur = versions[0] ?? { version: 0, content: "" };
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_300px]">
      <Card className="p-4"><PromptEditor projectId={id} content={cur.content} version={cur.version} /></Card>
      <Card>
        <CardHeader title="Versions" sub="Every save is immutable. Restoring creates a new version." />
        <ul className="divide-y divide-line text-xs">
          {versions.map((v) => (
            <li key={v.id} className="px-4 py-2">
              <details>
                <summary className="cursor-pointer"><span className="font-medium">v{v.version}</span> · {dateTime(v.created_at)}{v.note ? ` · ${v.note}` : ""}</summary>
                <pre className="mt-2 max-h-60 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-muted">{v.content}</pre>
                {v.version !== cur.version && (
                  <ActionForm action={savePromptAction} hidden={{ projectId: id, content: v.content, note: `Restored from v${v.version}` }} className="mt-2">
                    <Submit variant="secondary">Restore this version</Submit>
                  </ActionForm>
                )}
              </details>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

async function ResearchTab({ ws, id }: { ws: string; id: string }) {
  const sql = core.db();
  const items = await sql`select r.*, c.full_name as contact_name,
      (select json_agg(json_build_object('claim', rc.claim, 'url', rc.source_url, 'status', rc.verification_status, 'evidence', rc.evidence) order by rc.retrieved_at) from research_claims rc where rc.research_item_id = r.id) as claims
    from research_items r left join contacts c on c.id = r.contact_id where r.project_id = ${id} and r.workspace_id = ${ws} order by r.created_at desc limit 300`;
  if (!items.length) return <Card><Empty title="No research yet">Start the agent; verified findings and their sources appear here.</Empty></Card>;
  return (
    <div className="space-y-2">
      {items.map((r) => (
        <Card key={r.id} className="p-4">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <Badge>{label(r.kind)}</Badge><Badge tone={statusTone(r.verification_status)}>{label(r.verification_status)}</Badge>
            <span className="font-medium">{r.title}</span>
            {r.contact_name && <span className="text-xs text-muted">· {r.contact_name}</span>}
            {r.confidence !== null && <span className="text-xs text-muted">· confidence {Number(r.confidence).toFixed(2)}</span>}
            <span className="ml-auto text-[11px] text-muted">{dateTime(r.created_at)}</span>
          </div>
          {r.summary && <p className="mt-1.5 text-xs text-muted">{r.summary}</p>}
          {r.url && <a href={r.url} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs text-accent">{r.url}<ExternalLink size={10} /></a>}
          {r.claims?.length > 0 && (
            <ul className="mt-2 space-y-1 border-t border-line pt-2 text-xs">
              {r.claims.map((c: { claim: string; url: string; status: string; evidence: string | null }, i: number) => (
                <li key={i} className="flex gap-2"><Badge tone={statusTone(c.status)}>{label(c.status)}</Badge><span>{c.claim} <a href={c.url} target="_blank" rel="noreferrer" className="text-muted hover:text-accent">[source]</a>{c.evidence && <span className="text-muted"> — “{c.evidence}”</span>}</span></li>
              ))}
            </ul>
          )}
        </Card>
      ))}
    </div>
  );
}

async function ContactsTab({ ws, id }: { ws: string; id: string }) {
  const rows = await core.listContacts(core.db(), ws, { projectId: id });
  if (!rows.length) return <Card><Empty title="No contacts yet">Contacts the agent verifies for this project appear here.</Empty></Card>;
  return (
    <Card>
      <Table>
        <thead><tr>{["Name", "Organization", "Email", "Status", "Relevance", "Alignment", "Next action"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id}>
              <td className={td}><Link href={`/contacts?contact=${c.id}`} className="font-medium hover:text-accent">{c.full_name}</Link><div className="text-[11px] text-muted">{c.role ?? ""}</div></td>
              <td className={`${td} text-xs`}>{c.organization ?? "—"}<div className="text-muted">{c.department ?? ""}</div></td>
              <td className={`${td} text-xs`}>{c.emails?.[0] ?? "—"}{c.suppressed && <Badge tone="err" className="ml-1">do not contact</Badge>}</td>
              <td className={td}><Badge tone={statusTone(c.project_status)}>{label(c.project_status)}</Badge></td>
              <td className={`${td} tabular-nums`}>{c.relevance_score ?? "—"}</td>
              <td className={`${td} max-w-80 text-xs text-muted`}><span className="line-clamp-3">{c.alignment ?? "—"}</span></td>
              <td className={`${td} text-xs`}>{c.next_action ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

async function EmailsTab({ ws, id, draft }: { ws: string; id: string; draft?: string }) {
  const drafts = await core.listDrafts(core.db(), ws, { projectId: id });
  if (!drafts.length) return <Card><Empty title="No emails yet">Personalized drafts appear here after research qualifies a contact.</Empty></Card>;
  const selected = draft ?? drafts.find((d) => d.status === "pending_approval")?.id ?? drafts[0].id;
  return (
    <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
      <Card className="max-h-[80vh] overflow-y-auto">
        <ul className="divide-y divide-line">
          {drafts.map((d) => (
            <li key={d.id}>
              <Link href={`/projects/${id}?tab=emails&draft=${d.id}`} className={`block px-3 py-2.5 hover:bg-panel-2/60 ${d.id === selected ? "bg-accent-soft" : ""}`}>
                <div className="flex items-center justify-between gap-2"><span className="truncate text-[13px] font-medium">{d.contact_name ?? d.to_email}</span><Badge tone={statusTone(d.status)}>{label(d.status)}</Badge></div>
                <div className="truncate text-xs text-muted">{d.subject}</div>
                <div className="text-[11px] text-muted">{label(d.kind)} · {ago(d.updated_at)}{d.validation?.passed === false ? " · validation issues" : ""}</div>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
      <DraftReview workspaceId={ws} draftId={selected} />
    </div>
  );
}

async function InboxTab({ id }: { id: string }) {
  const threads = await core.db()`select t.id, t.subject, t.last_message_at, t.needs_review, l.source, l.confidence,
      (select from_email from email_messages m where m.thread_id = t.id order by sent_at desc limit 1) as last_from,
      (select classification from email_messages m where m.thread_id = t.id and direction = 'inbound' order by sent_at desc limit 1) as classification,
      (select bool_or(is_unread) from email_messages m where m.thread_id = t.id) as unread
    from thread_project_links l join email_threads t on t.id = l.thread_id where l.project_id = ${id} order by t.last_message_at desc nulls last limit 200`;
  if (!threads.length) return <Card><Empty title="No conversations">Sent emails and replies associated with this project appear here.</Empty></Card>;
  return (
    <Card>
      <Table>
        <thead><tr>{["Conversation", "Last from", "Classification", "Linked by", "Last message"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
        <tbody>
          {threads.map((t) => (
            <tr key={t.id}>
              <td className={td}><Link href={`/inbox?thread=${t.id}`} className={`hover:text-accent ${t.unread ? "font-semibold" : ""}`}>{t.subject || "(no subject)"}</Link>{t.needs_review && <Badge tone="warn" className="ml-2">needs review</Badge>}</td>
              <td className={`${td} text-xs`}>{t.last_from}</td>
              <td className={td}>{t.classification ? <Badge tone={core.POSITIVE.includes(t.classification) ? "ok" : "neutral"}>{core.CLASSIFICATION_LABEL[t.classification as keyof typeof core.CLASSIFICATION_LABEL] ?? t.classification}</Badge> : "—"}</td>
              <td className={`${td} text-xs text-muted`}>{label(t.source)} ({Number(t.confidence).toFixed(1)})</td>
              <td className={`${td} text-xs text-muted`}>{ago(t.last_message_at)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

async function FilesTab({ ws, id }: { ws: string; id: string }) {
  const sql = core.db();
  const [docs, assigned] = await Promise.all([core.listDocuments(sql, ws), sql`select document_id, usage from project_documents where project_id = ${id}`]);
  return (
    <Card className="p-4">
      <p className="mb-3 text-xs text-muted">Choose how each library file is used. Required attachments are verified (exists, checksum, size) before every draft and send.</p>
      <ProjectFiles projectId={id} docs={docs.map((d) => ({ id: d.id, title: d.title, filename: d.filename, category: d.category }))} assigned={Object.fromEntries(assigned.map((a) => [a.document_id, a.usage]))} />
    </Card>
  );
}

async function AgentTab({ ws, id }: { ws: string; id: string }) {
  const sql = core.db();
  const [events, runs, usage, messages] = await Promise.all([
    core.listEvents(sql, ws, { projectId: id, limit: 100 }),
    sql`select * from ai_runs where project_id = ${id} order by created_at desc limit 20`,
    sql`select provider, model, usage_source, count(*)::int as calls, coalesce(sum(input_tokens),0)::bigint as input, coalesce(sum(output_tokens),0)::bigint as output,
      coalesce(sum(cached_tokens),0)::bigint as cached, coalesce(sum(tool_calls),0)::int as tools, coalesce(sum(estimated_cost_usd),0)::float as cost, coalesce(sum(duration_ms),0)::bigint as ms
      from usage_records where project_id = ${id} group by 1,2,3 order by 1`,
    sql`select * from agent_messages where project_id = ${id} order by created_at desc limit 60`,
  ]);
  const changeRequests = messages.filter((m) => m.kind === "permanent_change_request" && m.status === "new");
  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_420px]">
      <div className="space-y-4">
        <Card className="max-h-[560px] overflow-y-auto">
          <CardHeader title="Execution log" sub="Live. Hidden reasoning is never shown; only actions and results." />
          <LiveFeed initial={events as unknown as FeedEvent[]} projectId={id} showDebug />
        </Card>
        <Card>
          <CardHeader title="Runs" />
          <Table>
            <thead><tr>{["Run", "Provider", "Status", "Steps", "Started", "Ended", "Stop reason"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className={`${td} font-mono text-[11px]`}>{String(r.id).slice(0, 8)}</td>
                  <td className={`${td} text-xs`}>{label(r.provider)}{r.model ? ` · ${r.model}` : ""}</td>
                  <td className={td}><Badge tone={statusTone(r.status)}>{label(r.status)}</Badge></td>
                  <td className={`${td} tabular-nums`}>{r.step_count}</td>
                  <td className={`${td} text-xs`}>{dateTime(r.started_at)}</td>
                  <td className={`${td} text-xs`}>{dateTime(r.ended_at)}</td>
                  <td className={`${td} max-w-72 text-xs text-muted`}>{r.stop_reason ?? "—"}</td>
                </tr>
              ))}
              {!runs.length && <tr><td className={`${td} text-xs text-muted`} colSpan={7}>No runs yet.</td></tr>}
            </tbody>
          </Table>
        </Card>
        <Card>
          <CardHeader title="Usage" sub="Provider-reported where available. Atlas never shows subscription limits or remaining quota, because providers do not expose them." />
          <Table>
            <thead><tr>{["Provider", "Model", "Source", "Calls", "Input", "Output", "Cached", "Tool calls", "Time", "Est. cost"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>
              {usage.map((u, i) => (
                <tr key={i} className="tabular-nums">
                  <td className={`${td} text-xs`}>{label(u.provider)}</td><td className={`${td} text-xs`}>{u.model ?? "—"}</td><td className={`${td} text-xs`}>{label(u.usage_source)}</td>
                  <td className={td}>{u.calls}</td><td className={td}>{Number(u.input).toLocaleString()}</td><td className={td}>{Number(u.output).toLocaleString()}</td>
                  <td className={td}>{Number(u.cached).toLocaleString()}</td><td className={td}>{u.tools}</td><td className={td}>{Math.round(Number(u.ms) / 1000)}s</td>
                  <td className={td}>{u.provider === "openai_api" ? usd(u.cost) : "n/a"}</td>
                </tr>
              ))}
              {!usage.length && <tr><td className={`${td} text-xs text-muted`} colSpan={10}>No AI calls recorded.</td></tr>}
            </tbody>
          </Table>
        </Card>
      </div>
      <div className="space-y-4">
        {changeRequests.length > 0 && (
          <Card>
            <CardHeader title="Proposed permanent changes" sub="The agent suggested updating the master prompt. Nothing changes until you confirm." />
            <ul className="divide-y divide-line">
              {changeRequests.map((m) => (
                <li key={m.id} className="space-y-2 p-4 text-xs">
                  <pre className="font-sans whitespace-pre-wrap">{m.content}</pre>
                  <div className="flex gap-2">
                    <ActionButton action={resolveChangeRequestAction} hidden={{ messageId: m.id, decision: "confirm" }} variant="primary">Apply as new prompt version</ActionButton>
                    <ActionButton action={resolveChangeRequestAction} hidden={{ messageId: m.id, decision: "decline" }} variant="ghost">Decline</ActionButton>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
        <Card>
          <CardHeader title="Agent chat" sub="Ask questions or give instructions. Temporary instructions apply to the current run only." />
          <div className="flex max-h-[480px] flex-col-reverse gap-2 overflow-y-auto p-4">
            {messages.filter((m) => m.kind !== "permanent_change_request").map((m) => (
              <div key={m.id} className={`max-w-[90%] rounded-lg px-3 py-2 text-[13px] ${m.role === "user" ? "self-end bg-accent-soft" : "self-start border border-line"}`}>
                {m.kind === "temporary_instruction" && <div className="mb-1 text-[10px] uppercase tracking-wide text-muted">Temporary instruction · {label(m.status)}</div>}
                <div className="whitespace-pre-wrap">{m.content}</div>
                <div className="mt-1 text-[10px] text-muted">{ago(m.created_at)}{m.role === "user" && m.kind === "chat" && m.status === "new" ? " · waiting for worker" : ""}</div>
              </div>
            ))}
            {!messages.length && <p className="text-xs text-muted">No messages yet. Try “What have you found so far?”</p>}
          </div>
          <ActionForm action={sendChatAction} hidden={{ projectId: id }} resetOnSuccess className="space-y-2 border-t border-line p-4">
            <Textarea name="content" rows={3} placeholder="Message the agent…" required />
            <div className="flex items-center gap-2">
              <Select name="kind" className="w-56"><option value="chat">Question / chat</option><option value="temporary_instruction">Temporary instruction (this run)</option></Select>
              <Submit>Send</Submit>
            </div>
          </ActionForm>
        </Card>
      </div>
    </div>
  );
}

async function TrackerTab({ ws, id }: { ws: string; id: string }) {
  const rows = await core.trackerRows(core.db(), ws, id);
  const cols = core.TRACKER_COLUMNS.filter(([k]) => !["email_body", "research_summary", "notes", "thread_link"].includes(k));
  return (
    <Card>
      <CardHeader title="Tracker" sub="Live view of the database; exports are snapshots." action={<div className="flex gap-2">
        <ButtonLink href={`/api/projects/${id}/export?format=xlsx`} variant="secondary" prefetch={false}><Download size={13} /> Excel</ButtonLink>
        <ButtonLink href={`/api/projects/${id}/export?format=csv`} variant="secondary" prefetch={false}><Download size={13} /> CSV</ButtonLink>
      </div>} />
      {!rows.length ? <Empty title="Nothing to track yet" /> : (
        <Table className="text-xs">
          <thead><tr>{cols.map(([, h]) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={String((r as Record<string, unknown>).contact_id)}>
                {cols.map(([k]) => {
                  const v = (r as Record<string, unknown>)[k];
                  return <td key={k} className={`${td} max-w-60 truncate`}>{v instanceof Date ? date(v) : typeof v === "boolean" ? (v ? "Yes" : "No") : k === "publication_url" && v ? <a href={String(v)} target="_blank" rel="noreferrer" className="text-accent">link</a> : String(v ?? "—")}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

async function SettingsTab({ ws, p }: { ws: string; p: core.ProjectRow }) {
  const accounts = (await core.listEmailAccounts(core.db(), ws)).filter((a) => a.status === "connected");
  const providers = [{ id: "codex_local", label: "Codex (local worker)" }, { id: "openai_api", label: "OpenAI API (paid)" }, ...(core.config.simulatedProviders ? [{ id: "simulated", label: "Simulated (test data)" }] : [])];
  return (
    <div className="space-y-4">
      <Card className="p-5">
        <ProjectSettings projectId={p.id} accounts={accounts.map((a) => ({ id: a.id, email: a.email, provider: a.provider }))} providers={providers}
          project={{ title: p.title, description: p.description, objective: p.objective, success_criteria: p.success_criteria, priority: p.priority, targets: p.targets, email: p.email_config as never, exec: p.execution_config as never }} />
      </Card>
      <Card className="p-5">
        <h3 className="mb-1 text-[13px] font-semibold">Archive or delete</h3>
        <p className="mb-3 text-xs text-muted">Archiving pauses the agent and hides the project; everything is kept. Deleting removes the project, its drafts, research and links. Global contacts and sent-mail records used for duplicate prevention are kept.</p>
        <div className="flex flex-wrap items-start gap-4">
          {p.status !== "archived" && <ActionButton action={runControlAction} hidden={{ projectId: p.id, op: "archive" }}>Archive project</ActionButton>}
          <ActionForm action={deleteProjectAction} hidden={{ projectId: p.id }} className="flex items-center gap-2">
            <Input name="confirm" placeholder="Type DELETE" className="w-36" />
            <Submit variant="danger">Delete project</Submit>
          </ActionForm>
        </div>
      </Card>
    </div>
  );
}
