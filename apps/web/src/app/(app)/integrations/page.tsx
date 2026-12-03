import type { ReactNode } from "react";
import * as core from "@atlas/core";
import { checkCodexAction, emailAccountAction, openAIKeyAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Badge, ButtonLink, Card, Input, Notice, PageHeader } from "@/components/ui";
import { ago } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Integrations" };

function Service({ name, what, status, children }: { name: string; what: string; status: [string, "ok" | "warn" | "err" | "neutral"]; children: ReactNode }) {
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div><div className="text-[14px] font-semibold">{name}</div><div className="text-xs text-muted">{what}</div></div>
        <Badge tone={status[1]}>{status[0]}</Badge>
      </div>
      <div className="space-y-3 text-xs">{children}</div>
    </Card>
  );
}
function HowTo({ children }: { children: ReactNode }) {
  return (
    <details>
      <summary className="cursor-pointer text-muted hover:text-fg">How to connect</summary>
      <ol className="mt-2 list-decimal space-y-1 pl-4 text-muted">{children}</ol>
    </details>
  );
}
const code = (s: string) => <code className="rounded bg-panel-2 px-1 font-mono">{s}</code>;

export default async function Integrations({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const sql = core.db();
  const [accounts, conns, worker] = await Promise.all([core.listEmailAccounts(sql, s.workspaceId), core.listAIConnections(sql, s.workspaceId), core.workerStatus(sql)]);
  const codex = conns.find((c) => c.provider === "codex_local");
  const openai = conns.find((c) => c.provider === "openai_api");
  const googleReady = !!(core.config.googleClientId && core.config.googleClientSecret);
  const gmail = accounts.filter((a) => a.provider === "gmail");
  const mock = accounts.filter((a) => a.provider === "mock");
  const gmailStatus: [string, "ok" | "warn" | "neutral"] = gmail.some((a) => a.status === "connected") ? ["Connected", "ok"] : gmail.some((a) => a.status === "reauth_required") ? ["Reconnect needed", "warn"] : ["Not connected", "neutral"];
  const codexStatus: [string, "ok" | "warn" | "neutral"] = codex?.status === "connected" ? ["Ready", "ok"] : codex?.status === "error" ? ["Not signed in", "warn"] : ["Not checked", "neutral"];

  return (
    <>
      <PageHeader title="Integrations" sub="Connect your email and AI." />
      {sp.ok && <div className="mb-4"><Notice tone="ok">{sp.ok}</Notice></div>}
      {sp.error && <div className="mb-4"><Notice tone="err">{sp.error}</Notice></div>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Service name="Gmail" what="Read replies, save drafts, send what you approve." status={gmailStatus}>
          {gmail.map((a) => <Account key={a.id} a={a} />)}
          {googleReady ? (
            <ButtonLink href="/api/oauth/google/start" variant={gmail.length ? "secondary" : "primary"} prefetch={false}>
              {gmail.some((a) => a.status === "reauth_required") ? "Reconnect Gmail" : gmail.length ? "Add another Gmail" : "Connect Gmail"}
            </ButtonLink>
          ) : (
            <>
              <p className="text-warn">One-time setup needed first.</p>
              <HowTo>
                <li>In Google Cloud Console, create a project and turn on the <b>Gmail API</b>.</li>
                <li>Create an OAuth client (type: Web application) with redirect URL {code(`${core.config.appUrl}/api/oauth/google/callback`)}</li>
                <li>Add yourself as a test user.</li>
                <li>Put the client ID and secret in {code(".env")} and restart. Full steps: SETUP.md.</li>
              </HowTo>
            </>
          )}
        </Service>

        <Service name="ChatGPT (Codex)" what="The default AI. Uses your ChatGPT plan." status={codexStatus}>
          {!worker.online && <p className="text-warn">Start the worker first: {code("pnpm worker:dev")}</p>}
          {codex?.status === "connected" && <p className="text-muted">Checked {ago(codex.last_verified_at)}</p>}
          <ActionButton action={checkCodexAction} variant={codex?.status === "connected" ? "ghost" : "secondary"}>Check now</ActionButton>
          {codex?.status !== "connected" && (
            <HowTo>
              <li>On your Mac, run {code("npx @openai/codex login")} and sign in with ChatGPT.</li>
              <li>Click <b>Check now</b>.</li>
            </HowTo>
          )}
        </Service>

        <Service name="OpenAI API" what="Optional. Paid per use." status={openai?.status === "connected" ? ["Connected", "ok"] : openai?.status === "error" ? ["Key didn't work", "warn"] : ["Not connected", "neutral"]}>
          {openai?.last_error && <p className="text-err">{openai.last_error}</p>}
          <ActionForm action={openAIKeyAction} resetOnSuccess className="flex gap-2">
            <Input name="apiKey" type="password" autoComplete="off" placeholder={openai?.has_secret ? "Replace key" : "Paste API key (sk-…)"} required />
            <Submit>Save</Submit>
          </ActionForm>
          {openai?.has_secret && <ActionButton action={openAIKeyAction} hidden={{ op: "remove" }} variant="ghost" confirm="Remove the OpenAI API key?">Remove key</ActionButton>}
        </Service>

        {core.config.simulatedProviders && (
          <Service name="Test mailbox" what="Fake mailbox for trying things out. Never sends real email." status={mock.length ? ["On", "ok"] : ["Off", "neutral"]}>
            {mock.map((a) => <Account key={a.id} a={a} />)}
            {!mock.length && <ActionButton action={emailAccountAction} hidden={{ op: "simulated" }} variant="secondary">Turn on</ActionButton>}
          </Service>
        )}
      </div>
      <div className="mt-6 space-y-1 text-xs text-muted">
        <p><b className="font-medium text-fg">Outlook: not implemented.</b> School Outlook accounts (like Georgia Tech) usually need the university&apos;s IT to approve a Microsoft Graph app before any outside tool can read or draft mail, and Atlas doesn&apos;t include an Outlook connector. Outlook mail is not checked for duplicates.</p>
        <p><b className="font-medium text-fg">Google Sheets sync: not implemented.</b> Use the Excel or CSV export on each project.</p>
      </div>
    </>
  );
}

function Account({ a }: { a: Awaited<ReturnType<typeof core.listEmailAccounts>>[number] }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line px-3 py-2">
      <div>
        <div className="text-[13px] font-medium">{a.email}</div>
        <div className="text-muted">{a.last_error ?? a.sync_error ?? `Synced ${ago(a.last_incremental_at ?? a.last_full_sync_at)}`}</div>
      </div>
      <div className="flex gap-1">
        <ActionButton action={emailAccountAction} hidden={{ accountId: a.id, op: "sync" }} variant="ghost">Sync</ActionButton>
        <ActionButton action={emailAccountAction} hidden={{ accountId: a.id, op: "test" }} variant="ghost">Test</ActionButton>
        <ActionButton action={emailAccountAction} hidden={{ accountId: a.id, op: "disconnect" }} variant="ghost" confirm={`Disconnect ${a.email}?`}>Disconnect</ActionButton>
      </div>
    </div>
  );
}
