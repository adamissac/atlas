import Link from "next/link";
import { notFound } from "next/navigation";
import * as core from "@atlas/core";
import { taskAnswerAction, taskApprovalAction, taskCorrectAction, taskControlAction } from "@/app/task-actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Badge, Card, CardHeader, cn, Input, Notice, PageHeader, Select, Table, td, th } from "@/components/ui";
import { ago, dateTime, host } from "@/lib/format";
import { requireSession } from "@/lib/session";
import { stepLine, TASK_STATE } from "@/lib/tasks";

export const metadata = { title: "Task" };

type Step = { seq: number; page_url: string | null; proposal: Parameters<typeof stepLine>[0]; risk: string | null; decision: string; decision_reason: string | null; receipt: { ok?: boolean; observed?: string } | null; has_shot: boolean; target: string | null; created_at: Date };
type Approval = { id: string; summary: { target: string; site: string; url: string; why: string; payload: { field: string; value: string }[] }; expires_at: Date };

export default async function Task({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sql = core.db();
  const [t] = await sql<core.TaskRow[]>`select * from tasks where id = ${id} and workspace_id = ${s.workspaceId}`;
  if (!t) notFound();
  const kids = await sql<(Pick<core.TaskRow, "id" | "status" | "status_reason"> & { start_url: string; approval: Approval | null })[]>`select c.id, c.status, c.status_reason, c.spec->>'startUrl' as start_url,
      (select jsonb_build_object('id', a.id, 'summary', a.summary, 'expires_at', a.expires_at) from task_approvals a where a.task_id = c.id and a.status = 'pending' and a.expires_at > now() order by a.created_at desc limit 1) as approval
    from tasks c where c.parent_id = ${id} and c.workspace_id = ${s.workspaceId} order by c.created_at`;
  if (kids.length) return <Batch t={t} kids={kids} />;
  const [steps, [approval]] = await Promise.all([
    sql<Step[]>`select seq, page_url, proposal, risk, decision, decision_reason, receipt, screenshot_key is not null as has_shot, created_at,
        coalesce(receipt->>'target', null) as target from task_steps where task_id = ${id} and workspace_id = ${s.workspaceId} order by seq`,
    sql<Approval[]>`select id, summary, expires_at from task_approvals where task_id = ${id} and workspace_id = ${s.workspaceId} and status = 'pending' and expires_at > now() order by created_at desc limit 1`,
  ]);
  const state = TASK_STATE[t.status];
  const over = core.TASK_FINAL.includes(t.status);
  const shot = [...steps].reverse().find((x) => x.has_shot);
  const page = shot?.page_url ?? t.spec.startUrl;
  const v = t.result?.verification;
  return (
    <>
      <PageHeader title={t.goal.length > 90 ? `${t.goal.slice(0, 90)}…` : t.goal} crumb={<Link href="/tasks" className="hover:text-fg">Tasks</Link>}
        sub={<span className="flex flex-wrap items-center gap-2"><Badge tone={state.tone}>{state.label}</Badge>{t.status_reason && <span>{t.status_reason}</span>}</span>}
        actions={!over && (
          <>
            {t.control === "run" ? <ActionButton action={taskControlAction} hidden={{ taskId: id, op: "pause" }}>Pause</ActionButton>
              : <ActionButton action={taskControlAction} hidden={{ taskId: id, op: "run" }} variant="primary">{t.control === "takeover" ? "I'm done, carry on" : "Resume"}</ActionButton>}
            <ActionButton action={taskControlAction} hidden={{ taskId: id, op: "cancel" }} variant="danger" confirm="Cancel this task? Atlas stops and does not pick it up again.">Cancel</ActionButton>
          </>
        )} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_400px]">
        <Card className="self-start overflow-hidden">
          <div className="flex items-center gap-2 border-b border-line bg-panel-2 px-3 py-2 text-xs">
            <span className="font-medium">{host(page)}</span>
            <span className="min-w-0 flex-1 truncate text-muted">{page}</span>
            {shot && <span className="whitespace-nowrap text-muted">Screenshot · {dateTime(shot.created_at)}</span>}
          </div>
          {shot
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={`/api/tasks/${id}/shot/${shot.seq}`} alt={`The page Atlas is working on, at step ${shot.seq}`} className="w-full" />
            : <p className="px-6 py-16 text-center text-[13px] text-muted">{over ? "No screenshot was taken." : "Atlas has not opened the page yet."}</p>}
          <p className="border-t border-line px-3 py-2 text-xs text-muted">This is a picture of Atlas's own browser at its latest step, not a live video.</p>
        </Card>

        <div className="space-y-4">
          {t.status === "waiting_for_input" && (
            <Card className="border-warn/40">
              <CardHeader title="Atlas needs an answer" sub={t.result?.question ?? t.status_reason} />
              <ActionForm action={taskAnswerAction} hidden={{ taskId: id }} className="flex flex-wrap gap-2 p-4">
                <Input name="answer" required aria-label="Your answer" className="min-w-0 flex-1" autoComplete="off" />
                <Submit>Send</Submit>
              </ActionForm>
            </Card>
          )}
          {t.status === "waiting_for_login" && (
            <Notice tone="warn" title="Atlas needs you to sign in">{t.status_reason} Atlas never types passwords or codes. Sign in on the browser window Atlas opened on your computer, then choose "I'm done, carry on".</Notice>
          )}
          {approval && (
            <Card className="border-warn/40">
              <CardHeader title={`OK to press "${approval.summary.target}"?`} sub={`${approval.summary.why} This OK is for exactly what is listed here on ${approval.summary.site}, and lapses ${ago(approval.expires_at)}.`} />
              <Table>
                <thead><tr><th className={th}>Field</th><th className={th}>What will be sent</th></tr></thead>
                <tbody>{approval.summary.payload.map((p) => <tr key={p.field}><td className={td}>{p.field}</td><td className={td}>{p.value}</td></tr>)}</tbody>
              </Table>
              <div className="flex flex-wrap gap-2 p-4">
                <ActionButton action={taskApprovalAction} hidden={{ approvalId: approval.id, decision: "approve" }} variant="primary">Yes, press it</ActionButton>
                <ActionButton action={taskApprovalAction} hidden={{ approvalId: approval.id, decision: "reject" }}>No, don't send</ActionButton>
              </div>
              <details className="px-4 pb-4 text-sm">
                <summary className="cursor-pointer text-muted hover:text-fg">Change an answer first</summary>
                <ActionForm action={taskCorrectAction} hidden={{ approvalId: approval.id }} className="mt-3 flex flex-wrap items-end gap-2">
                  <Select name="field" required aria-label="Which answer" className="w-auto max-w-full">
                      {approval.summary.payload.map((p) => <option key={p.field} value={p.field}>{p.field}</option>)}
                  </Select>
                  <Input name="value" required aria-label="The new answer" placeholder="The new answer" className="min-w-0 flex-1" autoComplete="off" />
                  <Submit>Change it</Submit>
                </ActionForm>
                <p className="mt-2 text-xs text-muted">Nothing is sent. Atlas enters the new answer and asks for your OK again.</p>
              </details>
            </Card>
          )}
          {t.result?.receipt && <Notice tone="ok" title="What the site said">{t.result.receipt}</Notice>}
          {(t.result?.downloads?.length ?? 0) > 0 && (
            <Card>
              <CardHeader title="Files the site sent" sub="Atlas kept them without opening them. Open a file only if you trust the site it came from." />
              <ul>{t.result!.downloads!.map((f) => (
                <li key={f.sha256} className="flex items-center justify-between gap-3 border-b border-line px-4 py-2 text-[13px] last:border-0">
                  <a href={`/api/tasks/${id}/file/${f.sha256}`} className="min-w-0 truncate text-accent hover:underline">{f.name}</a>
                  <span className="whitespace-nowrap text-xs text-muted">{f.size < 1024 ? `${f.size} bytes` : `${Math.round(f.size / 1024)} KB`}</span>
                </li>
              ))}</ul>
            </Card>
          )}
          {v && (
            <Card>
              <CardHeader title="Checked on the page" sub={v.outcome === "verified" ? "Every value Atlas entered was read back from the page and matches." : v.outcome === "partial" ? "Some values are in place. See what is missing." : "Nothing could be confirmed on the page."} />
              {v.checks.length > 0 && (
                <Table>
                  <thead><tr><th className={th}>Field</th><th className={th}>On the page</th><th className={th}>From</th></tr></thead>
                  <tbody>
                    {v.checks.map((c) => (
                      <tr key={c.field}>
                        <td className={td}>{c.field}</td>
                        <td className={cn(td, !c.ok && "text-err")}>{c.actual ?? "Not found"}{!c.ok && ` (expected ${c.expected})`}</td>
                        <td className={`${td} text-xs text-muted`}>{c.source === "drafted" ? "Written by Atlas" : c.source.startsWith("answer_") ? "Your answer" : "Your facts"}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {v.notes.length > 0 && <ul className="list-disc space-y-1 px-8 py-3 text-xs text-warn">{v.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
            </Card>
          )}
          <Card>
            <CardHeader title="What Atlas did" sub={steps.length ? `${steps.length} step${steps.length === 1 ? "" : "s"}` : undefined} />
            {!steps.length ? <p className="px-4 py-6 text-xs text-muted">Nothing yet.</p> : (
              <ol className="max-h-[28rem] overflow-y-auto">
                {steps.map((x) => {
                  const refused = x.decision === "deny" || x.decision === "invalid";
                  return (
                    <li key={x.seq} className="border-b border-line px-4 py-2 text-[13px] last:border-0">
                      <span className={cn(refused && "text-muted line-through")}>{stepLine(x.proposal, x.target)}</span>
                      <span className="block text-xs text-muted">
                        {refused ? `Not allowed: ${x.decision_reason}` : x.decision === "needs_approval" ? "Waited for your OK" : x.decision === "pause" ? "Waited for you" : x.receipt?.observed ?? x.decision_reason}
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
          </Card>
          <details className="rounded-lg border border-line bg-panel px-4 py-3 text-xs text-muted">
            <summary className="cursor-pointer text-[13px] font-medium text-fg">Details</summary>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt>Model that ran</dt><dd>{t.model ?? `Not run yet${t.spec.model.model ? ` (chosen: ${t.spec.model.model})` : ""}`}</dd>
              <dt>Site</dt><dd>{t.spec.allowedDomains.join(", ")}</dd>
              <dt>May do by itself</dt><dd>{t.spec.allow.includes("external_write") ? "Read, fill in, save" : "Read and fill in only"}</dd>
              <dt>Limits</dt><dd>{t.steps_used} of {t.spec.budget.maxSteps} steps · {t.spec.budget.maxMinutes} min</dd>
              <dt>Facts given</dt><dd>{t.spec.facts.length}</dd>
              {(t.result?.siteSaved?.length ?? 0) > 0 && <><dt>Saved by the site as typed</dt><dd>{t.result!.siteSaved!.join("; ")}</dd></>}
              {(t.result?.blocked?.length ?? 0) > 0 && <><dt>Blocked</dt><dd>{t.result!.blocked!.join("; ")}</dd></>}
            </dl>
          </details>
        </div>
      </div>
    </>
  );
}

type Kid = Pick<core.TaskRow, "id" | "status" | "status_reason"> & { start_url: string; approval: Approval | null };

/** Several links started together. One place to see each one's state and to give or refuse each OK, one at a time. */
function Batch({ t, kids }: { t: core.TaskRow; kids: Kid[] }) {
  const over = kids.every((k) => core.TASK_FINAL.includes(k.status));
  const waiting = kids.filter((k) => k.approval);
  return (
    <>
      <PageHeader title={t.goal.length > 90 ? `${t.goal.slice(0, 90)}…` : t.goal} crumb={<Link href="/tasks" className="hover:text-fg">Tasks</Link>}
        sub={`${kids.length} links · ${kids.filter((k) => core.TASK_FINAL.includes(k.status)).length} finished${waiting.length ? ` · ${waiting.length} waiting for your OK` : ""}`}
        actions={!over && <ActionButton action={taskControlAction} hidden={{ taskId: t.id, op: "cancel" }} variant="danger" confirm="Cancel every task in this group that is not finished?">Cancel all</ActionButton>} />
      <div className="space-y-4">
        {waiting.map((k) => (
          <Card key={k.id} className="border-warn/40">
            <CardHeader title={`${host(k.start_url)}: OK to press "${k.approval!.summary.target}"?`} sub={`${k.approval!.summary.why} This OK is for exactly what is listed here, and lapses ${ago(new Date(k.approval!.expires_at))}.`} />
            <Table>
              <thead><tr><th className={th}>Field</th><th className={th}>What will be sent</th></tr></thead>
              <tbody>{k.approval!.summary.payload.map((p) => <tr key={p.field}><td className={td}>{p.field}</td><td className={td}>{p.value}</td></tr>)}</tbody>
            </Table>
            <div className="flex flex-wrap items-center gap-2 p-4">
              <ActionButton action={taskApprovalAction} hidden={{ approvalId: k.approval!.id, decision: "approve" }} variant="primary">Yes, press it</ActionButton>
              <ActionButton action={taskApprovalAction} hidden={{ approvalId: k.approval!.id, decision: "reject" }}>No, don't send</ActionButton>
              <Link href={`/tasks/${k.id}`} className="text-xs text-muted hover:text-fg">See the page first</Link>
            </div>
              <details className="px-4 pb-4 text-sm">
                <summary className="cursor-pointer text-muted hover:text-fg">Change an answer first</summary>
                <ActionForm action={taskCorrectAction} hidden={{ approvalId: k.approval!.id }} className="mt-3 flex flex-wrap items-end gap-2">
                  <Select name="field" required aria-label="Which answer" className="w-auto max-w-full">
                      {k.approval!.summary.payload.map((p) => <option key={p.field} value={p.field}>{p.field}</option>)}
                  </Select>
                  <Input name="value" required aria-label="The new answer" placeholder="The new answer" className="min-w-0 flex-1" autoComplete="off" />
                  <Submit>Change it</Submit>
                </ActionForm>
                <p className="mt-2 text-xs text-muted">Nothing is sent. Atlas enters the new answer and asks for your OK again.</p>
              </details>
          </Card>
        ))}
        <Card>
          <CardHeader title="Each link" sub="Every one runs by itself and waits for its own OK. Nothing is sent for one because you said yes to another." />
          <ul>
            {kids.map((k) => (
              <li key={k.id} className="border-b border-line last:border-0">
                <Link href={`/tasks/${k.id}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 hover:bg-panel-2">
                  <span className="min-w-0 flex-1 basis-64">
                    <span className="block truncate text-sm font-medium">{host(k.start_url)}</span>
                    <span className="block truncate text-xs text-muted">{k.status_reason ?? k.start_url}</span>
                  </span>
                  <Badge tone={TASK_STATE[k.status].tone}>{TASK_STATE[k.status].label}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
