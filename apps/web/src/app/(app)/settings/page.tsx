import * as core from "@atlas/core";
import { pauseAllAction, workspaceSettingsAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Card, CardHeader, Field, Input, Notice, PageHeader, Table, td, th } from "@/components/ui";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Settings" };

export default async function Settings() {
  const s = await requireSession();
  const [w] = await core.db()`select * from workspaces where id = ${s.workspaceId}`;
  const st = (w.settings ?? {}) as { daily_budget_usd?: number; monthly_budget_usd?: number; retention_days?: number };
  return (
    <>
      <PageHeader crumb="Configuration / Settings" title="Settings" />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Workspace & spending caps" sub="Caps apply to paid API providers across all projects; a project stops when any cap is reached. 0 = no paid API spending allowed." />
          <ActionForm action={workspaceSettingsAction} className="space-y-3 p-4">
            <Field label="Workspace name"><Input name="name" defaultValue={w.name} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Daily API budget (USD)"><Input name="daily_budget_usd" type="number" step="0.5" min={0} defaultValue={st.daily_budget_usd ?? 0} /></Field>
              <Field label="Monthly API budget (USD)"><Input name="monthly_budget_usd" type="number" step="1" min={0} defaultValue={st.monthly_budget_usd ?? 0} /></Field>
            </div>
            <Field label="Keep agent event logs for (days, 0 = forever)"><Input name="retention_days" type="number" min={0} defaultValue={st.retention_days ?? 0} /></Field>
            <Submit>Save</Submit>
          </ActionForm>
        </Card>
        <Card>
          <CardHeader title="Emergency stop" sub="Pauses every active project and cancels sends that have not started. Approved drafts stay approved." />
          <div className="p-4"><ActionButton action={pauseAllAction} variant="danger" confirm="Pause all projects and cancel pending sends?">Pause all workflows</ActionButton></div>
          <div className="border-t border-line p-4 text-xs text-muted">To stop the worker process itself: press Ctrl-C in its terminal, or run <code className="font-mono">scripts/launchd.sh uninstall</code> if you installed it as a background service.</div>
        </Card>
        <Card>
          <CardHeader title="Cost estimates" sub="Used only to estimate OpenAI API spending. Verify against current OpenAI pricing; actual billing is on your OpenAI account." />
          <Table className="text-xs">
            <thead><tr>{["Model", "Input $/1M", "Cached $/1M", "Output $/1M"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
            <tbody>{Object.entries(core.DEFAULT_PRICES).map(([m, p]) => <tr key={m}><td className={`${td} font-mono`}>{m}</td><td className={td}>{p.input}</td><td className={td}>{p.cached_input}</td><td className={td}>{p.output}</td></tr>)}</tbody>
          </Table>
          <p className="p-4 text-xs text-muted">Web search calls are estimated at ${core.WEB_SEARCH_CALL_USD} each. Codex usage through your ChatGPT plan is not billed by Atlas and is shown as tokens only.</p>
        </Card>
        <Card>
          <CardHeader title="Security" />
          <div className="space-y-2 p-4 text-xs text-muted">
            <p>Signed in as {s.email}. Sessions last {core.SESSION_TTL_DAYS} days.</p>
            <p>OAuth tokens and API keys are encrypted at rest with AES-256-GCM using ATLAS_ENCRYPTION_KEY. Changing that key makes stored tokens unreadable; reconnect integrations afterwards.</p>
            <Notice>Every email requires explicit approval of an exact version, and sending runs through an idempotent outbox. These rules are enforced in the backend and cannot be turned off.</Notice>
          </div>
        </Card>
      </div>
    </>
  );
}
