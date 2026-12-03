import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import * as core from "@atlas/core";
import { deleteAccountAction, logoutEverywhereAction } from "@/app/auth-actions";
import { checkCodexAction, pauseAllAction, resumeAllAction, workspaceSettingsAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Badge, Card, CardHeader, cn, Dot, Field, Input, Notice, PageHeader, Table, td, th } from "@/components/ui";
import { ago, usd } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Settings" };
const AI_NAME: Record<string, string> = { codex_local: "ChatGPT (Codex)", chatgpt: "ChatGPT", openai_api: "OpenAI API", simulated: "Test mode" };

/** Everything that isn't day-to-day work: setup status, the global stop, workspace limits, and (folded) diagnostics. */
export default async function Settings() {
  const s = await requireSession();
  const sql = core.db();
  const [[w], profile, docs, accounts, conns, worker, projects, jobs, usage] = await Promise.all([
    sql`select * from workspaces where id = ${s.workspaceId}`,
    core.getProfile(sql, s.workspaceId), core.listDocuments(sql, s.workspaceId), core.listEmailAccounts(sql, s.workspaceId),
    core.listAIConnections(sql, s.workspaceId), core.workerStatus(sql, s.workspaceId), core.listProjects(sql, s.workspaceId, { includeArchived: true }),
    sql`select type, count(*) filter (where status = 'queued')::int as queued, count(*) filter (where status = 'running')::int as running,
      max(updated_at) filter (where status = 'succeeded') as last_ok, max(updated_at) filter (where status = 'failed') as last_fail,
      (array_agg(last_error order by updated_at desc) filter (where status = 'failed'))[1] as last_error
      from workflow_jobs where workspace_id = ${s.workspaceId} group by type order by type`,
    sql`select provider, count(*)::int as calls, coalesce(sum(input_tokens),0)::bigint as input, coalesce(sum(output_tokens),0)::bigint as output,
      coalesce(sum(estimated_cost_usd),0)::float as cost, bool_or(usage_source = 'unavailable') as partial
      from usage_records where workspace_id = ${s.workspaceId} and created_at > now() - interval '30 days' group by 1 order by 1`,
  ]);
  const st = (w.settings ?? {}) as { daily_budget_usd?: number; monthly_budget_usd?: number; retention_days?: number };
  const name = (profile.profile as { full_name?: string }).full_name;
  const resume = docs.find((d) => d.is_default_resume) ?? docs.find((d) => d.category === "resume");
  const ai = [...(core.chatGPTStatus(conns).status === "connected" ? ["codex_local"] : []), ...(conns.some((c) => c.provider === "openai_api" && c.status === "connected") ? ["openai_api"] : [])];
  const mail = accounts.filter((a) => a.provider !== "mock" && a.status === "connected");
  const codex = conns.find((c) => c.provider === "codex_local");
  const chatgpt = core.chatGPTStatus(conns);
  const steps: [boolean, string, string, string][] = [
    [!!name, "Your name", name ?? "Used to sign emails", "/profile"],
    [!!resume, "Résumé uploaded", resume?.filename ?? "Stays private", "/files"],
    [mail.length > 0, "Gmail connected", mail.map((a) => a.email).join(", "), "/integrations"],
    [ai.length > 0, "AI connected", ai.map((p) => AI_NAME[p]).join(", "), "/integrations"],
    [worker.online, "Worker running", worker.online ? "" : "Atlas's background service is offline; work resumes when it's back", "#diagnostics"],
    [projects.length > 0, "First project", projects.length ? `${projects.length} so far` : "", "/projects/new"],
  ];
  const googleClient = await core.googleClientInfo(sql, s.workspaceId);
  let storageOk = true;
  try { await core.storage().put(`${s.workspaceId}/healthcheck`, Buffer.from("ok"), "text/plain"); await core.storage().remove(`${s.workspaceId}/healthcheck`); } catch { storageOk = false; }
  const checks: [string, boolean, string][] = [
    ["Database", true, "Connected"],
    ["Encryption key", (() => { try { return !!core.config.encryptionKey; } catch { return false; } })(), "ATLAS_ENCRYPTION_KEY"],
    ["File storage", storageOk, `${core.config.storageDriver} storage writable`],
    ["Google OAuth client", !!googleClient, googleClient ? `${googleClient.kind === "installed" ? "Desktop app" : "Web application"} client (${googleClient.source === "imported" ? "imported in Integrations" : "from .env"})` : "Not set up yet (Integrations → Gmail)"],
    ["Test mode", !core.config.simulatedProviders, core.config.simulatedProviders ? "ON: simulated mail and AI, fictional data" : "Off"],
  ];

  return (
    <>
      <PageHeader title="Settings" />
      <div className="mx-auto max-w-3xl space-y-4">
        <Card>
          <CardHeader title="Setup" sub={`${steps.filter((x) => x[0]).length} of ${steps.length} done`} />
          <ul className="grid gap-x-4 px-4 py-2 sm:grid-cols-2">
            {steps.map(([done, title, detail, href]) => (
              <li key={title} className="flex items-center gap-2 py-1.5 text-[13px]">
                {done ? <CheckCircle2 size={15} className="text-ok" /> : <Circle size={15} className="text-muted" />}
                {done ? <span>{title}</span> : <Link href={href} className="text-accent hover:underline">{title}</Link>}
                {detail && <span className="truncate text-xs text-muted">{detail}</span>}
              </li>
            ))}
          </ul>
        </Card>

        <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
          {w.outreach_paused ? (
            <>
              <div><div className="text-[13px] font-semibold text-warn">Everything is paused</div><div className="text-xs text-muted">Nothing is sent or drafted. Projects stay paused until you start them.</div></div>
              <ActionButton action={resumeAllAction} variant="primary">Resume</ActionButton>
            </>
          ) : (
            <>
              <div><div className="text-[13px] font-semibold">Stop everything</div><div className="text-xs text-muted">Pauses every project and cancels emails that haven&apos;t gone out.</div></div>
              <ActionButton action={pauseAllAction} variant="danger" confirm="Pause all projects and cancel pending sends?">Pause all</ActionButton>
            </>
          )}
        </Card>

        <Card>
          <CardHeader title="General" action={<Link href="/profile" className="text-xs text-accent hover:underline">Your profile</Link>} />
          <ActionForm action={workspaceSettingsAction} className="space-y-3 p-4">
            <Field label="Workspace name"><Input name="name" defaultValue={w.name} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="OpenAI API: max per day (USD)"><Input name="daily_budget_usd" type="number" step="0.5" min={0} defaultValue={st.daily_budget_usd ?? 0} /></Field>
              <Field label="OpenAI API: max per month (USD)"><Input name="monthly_budget_usd" type="number" step="1" min={0} defaultValue={st.monthly_budget_usd ?? 0} /></Field>
            </div>
            <Field label="Delete activity logs after (days, 0 = never)"><Input name="retention_days" type="number" min={0} defaultValue={st.retention_days ?? 0} /></Field>
            <Submit>Save</Submit>
          </ActionForm>
        </Card>

        <Card>
          <CardHeader title="Account" />
          <div className="space-y-4 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted">Signed in as <span className="font-medium text-fg">{s.email}</span></span>
              <form action={logoutEverywhereAction}><button className="text-accent hover:underline">Sign out on all devices</button></form>
            </div>
            <details>
              <summary className="cursor-pointer text-err">Delete account</summary>
              <div className="mt-3 space-y-2">
                <p className="text-muted">Permanently deletes your workspace: projects, drafts, synced mail, contacts, files and AI history. Gmail and ChatGPT access are revoked. Emails already sent are not recalled. This can&apos;t be undone.</p>
                <ActionForm action={deleteAccountAction} className="flex flex-wrap items-end gap-2">
                  <Field label={`Type ${s.email} to confirm`}><Input name="confirm" autoComplete="off" /></Field>
                  <Submit variant="danger">Delete my account</Submit>
                </ActionForm>
              </div>
            </details>
          </div>
        </Card>

        <details id="diagnostics" className="group">
          <summary className="cursor-pointer text-xs text-muted hover:text-fg">Diagnostics</summary>
          <div className="mt-3 space-y-4">
            {!worker.online && <Notice tone="warn">Atlas&apos;s background service is offline, so research, sending and mail sync are paused until it&apos;s back.</Notice>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Card className="p-4">
                <div className="text-xs text-muted">Worker</div>
                <div className="mt-1 flex items-center gap-2 text-[14px] font-semibold"><Dot tone={worker.online ? "ok" : "err"} pulse={worker.online} />{worker.online ? "Running" : "Not running"}</div>
                <div className="mt-1 text-xs text-muted">{worker.queue.queued} queued · {worker.queue.running} running · {worker.queue.failed_24h} failed in 24h</div>
              </Card>
              <Card className="p-4">
                <div className="text-xs text-muted">ChatGPT (Codex)</div>
                <div className="mt-1 text-[14px] font-semibold">{chatgpt.status === "connected" ? (chatgpt.via === "chatgpt_signin" ? `Using ChatGPT plan${chatgpt.email ? ` (${chatgpt.email})` : ""}` : "Codex CLI signed in with ChatGPT") : chatgpt.via ? "Needs sign-in" : "Not connected"}</div>
                <div className="mt-1 flex items-center gap-2 text-xs text-muted">{codex?.last_verified_at && <span>Checked {ago(codex.last_verified_at)}</span>}<ActionButton action={checkCodexAction} variant="ghost">Check</ActionButton></div>
              </Card>
            </div>
            <Card>
              <CardHeader title="System check" />
              <ul className="space-y-1.5 px-4 py-3 text-xs">
                {checks.map(([k, ok, d]) => <li key={k} className="flex items-center gap-2">{ok ? <CheckCircle2 size={13} className="text-ok" /> : <Circle size={13} className="text-warn" />}<span className="font-medium">{k}</span><span className="text-muted">{d}</span></li>)}
              </ul>
            </Card>
            <Card>
              <CardHeader title="Background jobs" />
              {!jobs.length ? <p className="px-4 py-3 text-xs text-muted">Nothing has run yet.</p> : (
                <Table className="text-xs">
                  <thead><tr>{["Job", "Queue", "Last success", "Last failure"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                  <tbody>{jobs.map((j) => (
                    <tr key={j.type}>
                      <td className={`${td} font-mono`}>{j.type}</td>
                      <td className={td}>{j.queued} queued · {j.running} running</td>
                      <td className={td}>{j.last_ok ? ago(j.last_ok) : "never"}</td>
                      <td className={cn(td, "max-w-64")}>{j.last_fail ? <><Badge tone="err">{ago(j.last_fail)}</Badge><div className="mt-1 truncate text-muted">{j.last_error}</div></> : "—"}</td>
                    </tr>
                  ))}</tbody>
                </Table>
              )}
            </Card>
            <Card>
              <CardHeader title="AI usage, last 30 days" />
              {!usage.length ? <p className="px-4 py-3 text-xs text-muted">No AI calls yet.</p> : (
                <Table className="text-xs"><thead><tr>{["AI", "Calls", "Tokens", "Cost"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                  <tbody>{usage.map((u, i) => <tr key={i} className="tabular-nums"><td className={td}>{AI_NAME[u.provider] ?? u.provider}</td><td className={td}>{u.calls}</td><td className={td}>{(Number(u.input) + Number(u.output)).toLocaleString()}{u.partial ? " (some calls didn't report usage)" : ""}</td><td className={td}>{u.provider === "openai_api" ? `${usd(u.cost)} est.` : u.provider === "codex_local" ? "Part of your ChatGPT plan" : "—"}</td></tr>)}</tbody>
                </Table>
              )}
              <p className="px-4 pb-3 text-xs text-muted">Atlas doesn&apos;t know your ChatGPT plan&apos;s remaining limits, so it doesn&apos;t show them.</p>
            </Card>
            <Card>
              <CardHeader title="OpenAI API price estimates (USD per 1M tokens)" />
              <Table className="text-xs">
                <thead><tr>{["Model", "Input", "Cached", "Output"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                <tbody>{Object.entries(core.DEFAULT_PRICES).map(([m, p]) => <tr key={m}><td className={`${td} font-mono`}>{m}</td><td className={td}>{p.input}</td><td className={td}>{p.cached_input}</td><td className={td}>{p.output}</td></tr>)}</tbody>
              </Table>
              <p className="p-4 text-xs text-muted">Web search ≈ ${core.WEB_SEARCH_CALL_USD} per call. Estimates only; OpenAI&apos;s billing page is the real number.</p>
            </Card>
            <Card className="space-y-1.5 p-4 text-xs text-muted">
              <p>Tokens and keys are encrypted at rest. Each account&apos;s data is kept in its own workspace.</p>
            </Card>
          </div>
        </details>
      </div>
    </>
  );
}
