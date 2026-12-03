import Link from "next/link";
import * as core from "@atlas/core";
import { pauseAllAction, workspaceSettingsAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Card, CardHeader, Field, Input, PageHeader, Table, td, th } from "@/components/ui";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Settings" };

export default async function Settings() {
  const s = await requireSession();
  const [w] = await core.db()`select * from workspaces where id = ${s.workspaceId}`;
  const st = (w.settings ?? {}) as { daily_budget_usd?: number; monthly_budget_usd?: number; retention_days?: number };
  return (
    <>
      <PageHeader title="Settings" />
      <div className="mb-4 flex flex-wrap gap-4 text-xs text-accent"><Link href="/profile">Edit personal profile</Link><Link href="/agents">Worker diagnostics</Link><Link href="/automations">Background jobs</Link><Link href="/analytics">Detailed analytics</Link><Link href="/onboarding">Setup checklist</Link></div>
      <div className="mx-auto max-w-3xl space-y-4">
        <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div><div className="text-[13px] font-semibold">Stop everything</div><div className="text-xs text-muted">Pauses all projects and cancels emails that haven't sent.</div></div>
          <ActionButton action={pauseAllAction} variant="danger" confirm="Pause all projects and cancel pending sends?">Pause all</ActionButton>
        </Card>
        <Card>
          <CardHeader title="General" />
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
        <details>
          <summary className="cursor-pointer text-xs text-muted hover:text-fg">Technical details</summary>
          <div className="mt-3 space-y-4">
            <Card>
              <CardHeader title="OpenAI price estimates (USD per 1M tokens)" />
              <Table className="text-xs">
                <thead><tr>{["Model", "Input", "Cached", "Output"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                <tbody>{Object.entries(core.DEFAULT_PRICES).map(([m, p]) => <tr key={m}><td className={`${td} font-mono`}>{m}</td><td className={td}>{p.input}</td><td className={td}>{p.cached_input}</td><td className={td}>{p.output}</td></tr>)}</tbody>
              </Table>
              <p className="p-4 text-xs text-muted">Web search ≈ ${core.WEB_SEARCH_CALL_USD} per call. Estimates only; OpenAI's billing page is the real number. ChatGPT (Codex) use is covered by your plan.</p>
            </Card>
            <Card className="space-y-2 p-4 text-xs text-muted">
              <p>Signed in as {s.email}. Sessions last {core.SESSION_TTL_DAYS} days.</p>
              <p>Tokens and API keys are encrypted with ATLAS_ENCRYPTION_KEY. If you change that key, reconnect your accounts.</p>
              <p>To stop the worker: Ctrl-C in its terminal, or <code className="font-mono">scripts/launchd.sh uninstall</code> if it runs in the background.</p>
            </Card>
          </div>
        </details>
      </div>
    </>
  );
}
