import * as core from "@atlas/core";
import { checkCodexAction, emailAccountAction, openAIKeyAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Badge, ButtonLink, Card, CardHeader, Input, Notice, PageHeader } from "@/components/ui";
import { ago, label, statusTone } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Integrations" };

export default async function Integrations({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const sql = core.db();
  const [accounts, conns, worker] = await Promise.all([core.listEmailAccounts(sql, s.workspaceId), core.listAIConnections(sql, s.workspaceId), core.workerStatus(sql)]);
  const codex = conns.find((c) => c.provider === "codex_local");
  const openai = conns.find((c) => c.provider === "openai_api");
  const googleConfigured = !!(core.config.googleClientId && core.config.googleClientSecret);
  const gmail = accounts.filter((a) => a.provider === "gmail");
  const mock = accounts.filter((a) => a.provider === "mock");
  return (
    <>
      <PageHeader crumb="Configuration / Integrations" title="Integrations" sub="Every status here comes from a real verification call. Nothing is marked connected until it is." />
      {sp.ok && <div className="mb-4"><Notice tone="ok">{sp.ok}</Notice></div>}
      {sp.error && <div className="mb-4"><Notice tone="err">{sp.error}</Notice></div>}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Gmail" sub="OAuth 2.0 with PKCE. Scopes: read (to sync relevant mail and prevent duplicates) and compose (drafts + sending approved emails)." action={<Badge tone={gmail.some((a) => a.status === "connected") ? "ok" : "neutral"}>{gmail.length ? label(gmail[0].status) : "Not connected"}</Badge>} />
          <div className="space-y-3 p-4 text-xs">
            {gmail.map((a) => <Account key={a.id} a={a} />)}
            {googleConfigured ? (
              <ButtonLink href="/api/oauth/google/start" variant={gmail.length ? "secondary" : "primary"} prefetch={false}>{gmail.some((a) => a.status === "reauth_required") ? "Reconnect Gmail" : gmail.length ? "Connect another Gmail account" : "Connect Gmail"}</ButtonLink>
            ) : (
              <Notice tone="warn" title="Google OAuth client not configured">
                Create an OAuth client (type “Web application”) in Google Cloud Console, enable the Gmail API, add <code className="font-mono">{core.config.appUrl}/api/oauth/google/callback</code> as a redirect URI, then set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in <code className="font-mono">.env</code>. Step-by-step instructions are in SETUP.md.
              </Notice>
            )}
            <p className="text-muted">While your Google app is in “Testing” mode, Google expires refresh tokens after 7 days; Atlas will show “reconnect required” when that happens.</p>
          </div>
        </Card>

        <Card>
          <CardHeader title="Codex (local worker)" sub="Uses the official Codex SDK/CLI on the worker machine with your own ChatGPT sign-in. Atlas never reads or copies Codex credentials." action={<Badge tone={statusTone(codex?.status ?? "unverified")}>{label(codex?.status ?? "unverified")}</Badge>} />
          <div className="space-y-3 p-4 text-xs">
            {codex?.last_verified_at && <p>Verified {ago(codex.last_verified_at)} by {String((codex.config as { checkedBy?: string }).checkedBy ?? "worker")}{(codex.config as { version?: string }).version ? ` · ${(codex.config as { version?: string }).version}` : ""}{(codex.config as { authMode?: string }).authMode ? ` · ${(codex.config as { authMode?: string }).authMode} login` : ""}</p>}
            {codex?.last_error && <Notice tone="err">{codex.last_error}</Notice>}
            {!worker.online && <Notice tone="warn">No worker is online, so Codex can’t be checked. Start the worker on your Mac: <code className="font-mono">pnpm worker:dev</code></Notice>}
            <ol className="list-decimal space-y-1 pl-4 text-muted">
              <li>On the worker machine: <code className="font-mono">npm i -g @openai/codex</code> (or use the bundled copy).</li>
              <li>Run <code className="font-mono">codex login</code> and complete the ChatGPT sign-in in your browser (use <code className="font-mono">codex login --device-auth</code> on a headless machine).</li>
              <li>Click “Check now”.</li>
            </ol>
            <ActionButton action={checkCodexAction} variant="secondary">Check now</ActionButton>
            <p className="text-muted">Usage counts against your ChatGPT plan’s Codex limits. Those limits are not exposed to third-party apps, so Atlas does not display them; when Codex reports a limit, the project pauses.</p>
          </div>
        </Card>

        <Card>
          <CardHeader title="OpenAI API" sub="Optional, paid per token. Only used by projects you explicitly set to “OpenAI API”, and only within the budget you set." action={<Badge tone={statusTone(openai?.status ?? "disconnected")}>{label(openai?.status ?? "not connected")}</Badge>} />
          <div className="space-y-3 p-4 text-xs">
            {openai?.last_error && <Notice tone="err">{openai.last_error}</Notice>}
            {openai?.has_secret && <p>Key stored encrypted (AES-256-GCM). Verified {ago(openai.last_verified_at)} · {((openai.config as { models?: string[] }).models ?? []).length} models available.</p>}
            <ActionForm action={openAIKeyAction} resetOnSuccess className="flex gap-2">
              <Input name="apiKey" type="password" autoComplete="off" placeholder={openai?.has_secret ? "Replace key (sk-…)" : "sk-…"} required />
              <Submit>Verify & save</Submit>
            </ActionForm>
            {openai?.has_secret && <ActionButton action={openAIKeyAction} hidden={{ op: "remove" }} variant="ghost" confirm="Remove the stored OpenAI API key?">Remove key</ActionButton>}
          </div>
        </Card>

        <Card>
          <CardHeader title="Sign in with ChatGPT (for third-party apps)" action={<Badge>Unavailable</Badge>} />
          <p className="p-4 text-xs text-muted">OpenAI does not offer a public “Sign in with ChatGPT” for third-party apps to use a ChatGPT subscription. Atlas therefore uses your ChatGPT subscription only through the official Codex CLI login on your own machine, and never scrapes ChatGPT or reuses its tokens.</p>
        </Card>

        <Card>
          <CardHeader title="Outlook / Microsoft 365" action={<Badge>Not implemented</Badge>} />
          <p className="p-4 text-xs text-muted">Microsoft Graph support is planned but not built in this version. Institutional accounts (for example university Outlook) often require administrator consent for third-party mail access; Atlas will not attempt to work around that.</p>
        </Card>

        <Card>
          <CardHeader title="File storage" action={<Badge tone="ok">{core.config.storageDriver === "supabase" ? "Supabase (private bucket)" : "Local disk"}</Badge>} />
          <p className="p-4 text-xs text-muted">{core.config.storageDriver === "supabase" ? `Files are stored in the private bucket “${core.config.storageBucket}” and served only through authenticated routes.` : "Files are stored on this machine under .atlas/storage with owner-only permissions and checksum verification."}</p>
        </Card>

        <Card>
          <CardHeader title="Spreadsheet export" action={<Badge tone="ok">Built in</Badge>} />
          <p className="p-4 text-xs text-muted">Each project’s Tracker tab exports to Excel (.xlsx) and CSV. Google Sheets sync is not implemented; import the .xlsx into Google Sheets if needed.</p>
        </Card>

        {core.config.simulatedProviders && (
          <Card>
            <CardHeader title="Simulated mailbox (testing)" sub="Fictional in-memory mailbox for demos and tests. Never sends real email." action={<Badge tone={mock.length ? "ok" : "neutral"}>{mock.length ? "Connected" : "Off"}</Badge>} />
            <div className="space-y-3 p-4 text-xs">
              {mock.map((a) => <Account key={a.id} a={a} />)}
              {!mock.length && <ActionButton action={emailAccountAction} hidden={{ op: "simulated" }} variant="secondary">Connect simulated mailbox</ActionButton>}
            </div>
          </Card>
        )}
      </div>
    </>
  );
}

function Account({ a }: { a: Awaited<ReturnType<typeof core.listEmailAccounts>>[number] }) {
  return (
    <div className="rounded-md border border-line p-3">
      <div className="flex items-center justify-between"><span className="text-[13px] font-medium">{a.email}</span><Badge tone={statusTone(a.status)}>{label(a.status)}</Badge></div>
      <div className="mt-1 text-muted">Verified {ago(a.last_verified_at)} · last sync {ago(a.last_incremental_at ?? a.last_full_sync_at)}{a.sync_status ? ` (${a.sync_status})` : ""}</div>
      {(a.last_error || a.sync_error) && <div className="mt-1 text-err">{a.last_error ?? a.sync_error}</div>}
      <div className="mt-2 flex flex-wrap gap-2">
        <ActionButton action={emailAccountAction} hidden={{ accountId: a.id, op: "test" }} variant="secondary">Test connection</ActionButton>
        <ActionButton action={emailAccountAction} hidden={{ accountId: a.id, op: "sync" }} variant="secondary">Sync now</ActionButton>
        <ActionButton action={emailAccountAction} hidden={{ accountId: a.id, op: "disconnect" }} variant="ghost" confirm={`Disconnect ${a.email}? The OAuth token is revoked; synced records are kept.`}>Disconnect</ActionButton>
      </div>
    </div>
  );
}
