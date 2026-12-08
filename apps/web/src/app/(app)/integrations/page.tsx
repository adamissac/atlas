import type { ReactNode } from "react";
import * as core from "@atlas/core";
import { chatGPTAction, checkCodexAction, emailAccountAction, googleClientAction, openAIKeyAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "@/components/action-form";
import { Badge, ButtonLink, Card, Input, Notice, PageHeader, SectionTabs, Textarea } from "@/components/ui";
import { ago } from "@/lib/format";
import { requireSession } from "@/lib/session";

export const metadata = { title: "Connections" };

function Service({ name, what, status, children }: { name: string; what: string; status: [string, "ok" | "warn" | "err" | "neutral"]; children: ReactNode }) {
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div><div className="text-[14px] font-semibold">{name}</div><div className="text-xs text-muted">{what}</div></div>
        <Badge tone={status[1]}>{status[0]}</Badge>
      </div>
      <div className="space-y-3 text-[13px]">{children}</div>
    </Card>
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
  const googleClient = await core.googleClientInfo(sql, s.workspaceId);
  // On the hosted site (Vercel), sign-ins that redirect to 127.0.0.1 only work from Atlas on the Mac.
  const hosted = core.config.isHosted;
  const gmailOnMac = hosted && googleClient?.kind === "installed";
  const gmail = accounts.filter((a) => a.provider === "gmail");
  const coverage = gmail.length
    ? await sql<{ account_id: string; total: number; done: number; scanned: number; errors: number }[]>`
        select account_id, count(*)::int as total, count(*) filter (where status = 'done')::int as done, coalesce(sum(scanned), 0)::int as scanned,
          count(*) filter (where status = 'error')::int as errors
        from mail_backfill where account_id in ${sql(gmail.map((a) => a.id))} group by account_id`
    : [];
  const mock = accounts.filter((a) => a.provider === "mock");
  const gmailStatus: [string, "ok" | "warn" | "neutral"] = gmail.some((a) => a.status === "connected") ? ["Connected", "ok"] : gmail.some((a) => a.status === "reauth_required") ? ["Reconnect needed", "warn"] : ["Not connected", "neutral"];
  const own = conns.find((c) => c.provider === "chatgpt");
  const cfg = (own?.config ?? {}) as { email?: string; welcomed?: boolean; plan_enabled?: boolean };
  const signedIn = !!own && own.status !== "disconnected";
  const chatgpt = core.chatGPTStatus(conns);
  const chatgptBadge: [string, "ok" | "warn" | "neutral"] = chatgpt.status === "connected" ? [chatgpt.via === "codex_cli" ? "Ready via Codex CLI" : "Using ChatGPT plan", "ok"] : signedIn ? ["Sign in again", "warn"] : ["Not connected", "neutral"];
  const cliChatGPT = codex?.status === "connected" && (codex.config as { authMode?: string }).authMode === "ChatGPT";

  return (
    <>
      <PageHeader title="Settings" />
      <SectionTabs section="settings" active="/integrations" />
      {sp.ok && <div className="mb-4"><Notice tone="ok">{sp.ok}</Notice></div>}
      {sp.error && <div className="mb-4"><Notice tone="err">{sp.error}</Notice></div>}
      <div className="mx-auto max-w-3xl space-y-4">
        <Service name="Gmail" what="Read replies, save drafts, send what you approve." status={gmailStatus}>
          {gmail.map((a) => <Account key={a.id} a={a} coverage={coverage.find((c) => c.account_id === a.id)} />)}
          {!googleClient && hosted ? (
            <p className="text-muted">Set up Gmail from Atlas on your Mac (localhost:3000).</p>
          ) : googleClient ? (
            <>
              {gmailOnMac ? (
                <p className="text-muted">To connect or reconnect Gmail, open Atlas on your Mac (localhost:3000). It shows up here right away.</p>
              ) : (
                <ButtonLink href="/api/oauth/google/start" variant={gmail.length ? "secondary" : "primary"} prefetch={false}>{gmail.length ? "Add another Gmail" : "Connect Gmail"}</ButtonLink>
              )}
              <details>
                <summary className="cursor-pointer text-muted hover:text-fg">
                  Google OAuth client: {googleClient.kind === "installed" ? "Desktop app" : "Web application"}{googleClient.projectId ? ` in ${googleClient.projectId}` : ""}{googleClient.source === "env" ? " (from .env)" : ""}
                </summary>
                <div className="mt-2 space-y-2 text-muted">
                  <p>While your Google app is in <b>Testing</b>, Google ends each Gmail sign-in after 7 days. To stop that, open <a className="text-accent underline underline-offset-2" href="https://console.cloud.google.com/auth/audience" target="_blank" rel="noreferrer">Audience</a>, click <b>Publish app</b>, then reconnect Gmail once.</p>
                  <GoogleClientForm label="Replace client" />
                  {googleClient.source === "imported" && <ActionButton action={googleClientAction} hidden={{ op: "remove" }} variant="ghost" confirm="Remove the Google OAuth client? Connected mailboxes will need to reconnect after you add a new one.">Remove client</ActionButton>}
                </div>
              </details>
            </>
          ) : (
            <>
              <p className="text-fg">One-time setup (about 5 minutes). You create your own Google app, so your mail never goes through anyone else&apos;s.</p>
              <ol className="list-decimal space-y-1 pl-4 text-muted">
                <li>Open <a className="text-accent underline underline-offset-2" href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud</a> and create a project (any name).</li>
                <li>Turn on the <a className="text-accent underline underline-offset-2" href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noreferrer">Gmail API</a>.</li>
                <li>In <a className="text-accent underline underline-offset-2" href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform</a>, click Get started: app name <b>Atlas</b>, your email, audience <b>External</b>.</li>
                <li>Under <a className="text-accent underline underline-offset-2" href="https://console.cloud.google.com/auth/audience" target="_blank" rel="noreferrer">Audience</a>, add your Gmail address as a <b>test user</b>.</li>
                <li>Under <a className="text-accent underline underline-offset-2" href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">Clients</a>, create a client of type <b>Desktop app</b> and click <b>Download JSON</b>.</li>
                <li>Upload that file here, then click Connect Gmail.</li>
              </ol>
              <GoogleClientForm label="Save client" />
            </>
          )}
        </Service>

        <Service name="ChatGPT" what="The default AI. Uses your own ChatGPT plan (Plus or Pro)." status={chatgptBadge}>
          {signedIn && own.status === "connected" && !cfg.welcomed && (
            <Notice tone="ok" title="You're using your ChatGPT plan">
              Eligible usage in Atlas uses your ChatGPT plan. Manage usage in your ChatGPT settings.{" "}
              <ActionButton action={chatGPTAction} hidden={{ op: "welcomed" }} variant="ghost">Got it</ActionButton>
            </Notice>
          )}
          {signedIn ? (
            <div className="rounded-md border border-line px-3 py-2">
              <div className="text-[13px] font-medium">{cfg.email ?? "ChatGPT account"}</div>
              <div className={own.last_error ? "text-err" : "text-muted"}>{own.last_error ?? `Signed in ${ago(own.last_verified_at)} · Atlas refreshes the sign-in on its own`}</div>
            </div>
          ) : chatgpt.via === "codex_cli" && chatgpt.status === "connected" ? (
            <p className="text-muted">Atlas is using the Codex CLI&apos;s ChatGPT sign-in on this computer. Click Continue with ChatGPT to connect your account to Atlas directly.</p>
          ) : null}
          {hosted && <p className="text-muted">ChatGPT runs on your Mac. To sign in or switch accounts, open Atlas on your Mac (localhost:3000).</p>}
          <div className="flex flex-wrap gap-2">
            {!hosted && (!signedIn || own.status !== "connected") && (
              <ButtonLink href="/api/chatgpt/start" variant={chatgpt.status === "connected" ? "secondary" : "primary"} prefetch={false}>Continue with ChatGPT</ButtonLink>
            )}
            {signedIn && <a className="inline-flex items-center rounded-md px-2.5 py-1.5 text-[13px] text-accent hover:underline" href={core.CHATGPT_USAGE_URL} target="_blank" rel="noreferrer">Manage usage</a>}
            {signedIn && <ActionButton action={chatGPTAction} hidden={{ op: "signout" }} variant="ghost" confirm={`Sign out of ChatGPT${cfg.email ? ` (${cfg.email})` : ""}? Running projects that use ChatGPT will pause.`}>Sign out</ActionButton>}
            {!hosted && own?.config && <ButtonLink href="/api/chatgpt/start?fresh=1" variant="ghost" prefetch={false}>Use a different ChatGPT account</ButtonLink>}
          </div>
          {!worker.macOnline && <p className="text-warn">Atlas isn&apos;t running on your Mac, so research waits. On the Mac: {code("./atlas start")}.</p>}
          <p className="text-muted">Atlas never switches to paid API billing on its own. If you reach a ChatGPT limit, the project pauses.</p>
          {!signedIn && !hosted && (
            <details>
              <summary className="cursor-pointer text-muted hover:text-fg">Already signed in to the Codex CLI on this computer?</summary>
              <div className="mt-2 space-y-2 text-muted">
                <p>
                  {cliChatGPT ? "Codex on this computer is signed in with ChatGPT. Atlas uses it until you click Continue with ChatGPT."
                    : codex?.status === "connected" ? "Codex on this computer isn't signed in with ChatGPT, so Atlas won't use it."
                    : "Codex on this computer isn't signed in."}
                  {codex?.last_verified_at && ` Checked ${ago(codex.last_verified_at)}.`}
                </p>
                <ActionButton action={checkCodexAction} variant="ghost">Check now</ActionButton>
              </div>
            </details>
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
      <details className="mx-auto mt-4 max-w-3xl text-[13px] text-muted">
        <summary className="flex h-9 cursor-pointer items-center hover:text-fg">Not available: Outlook, Google Sheets</summary>
        <div className="space-y-2">
        <p><b className="font-medium text-fg">Outlook: not implemented.</b> School and work Outlook accounts usually need the university&apos;s IT to approve a Microsoft Graph app before any outside tool can read or draft mail, and Atlas doesn&apos;t include an Outlook connector. Outlook mail is not checked for duplicates.</p>
        <p><b className="font-medium text-fg">Google Sheets sync: not implemented.</b> Use the Excel or CSV export on each project.</p>
        </div>
      </details>
    </>
  );
}

function GoogleClientForm({ label }: { label: string }) {
  return (
    <ActionForm action={googleClientAction} resetOnSuccess className="space-y-2">
      <input name="file" type="file" accept="application/json,.json" aria-label="Google client file (JSON)" className="block w-full text-xs text-muted file:mr-2 file:rounded-md file:border file:border-line file:bg-panel-2 file:px-2 file:py-1 file:text-fg" />
      <details>
        <summary className="cursor-pointer text-muted hover:text-fg">Or paste the JSON</summary>
        <Textarea name="json" rows={3} placeholder='{"installed":{"client_id":"…","client_secret":"…"}}' className="mt-1 font-mono text-[11px]" />
      </details>
      <Submit variant="secondary">{label}</Submit>
    </ActionForm>
  );
}

function Account({ a, coverage }: { a: Awaited<ReturnType<typeof core.listEmailAccounts>>[number]; coverage?: { total: number; done: number; scanned: number; errors: number } }) {
  const missing = a.provider === "gmail" ? core.GMAIL_SCOPES.filter((sc) => sc.startsWith("https://") && !a.scopes.includes(sc)).map((sc) => sc.split("/").pop()) : [];
  const state: [string, "ok" | "warn" | "err"] = a.status === "connected" ? ["Connected", "ok"] : a.status === "reauth_required" ? ["Reconnect needed", "warn"] : ["Error", "err"];
  if (a.provider === "gmail") return (
    <div className="space-y-1 rounded-md border border-line px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><span className="text-[13px] font-medium">{a.email}</span><Badge tone={state[1]}>{state[0]}</Badge></div>
        <div className="flex flex-wrap gap-1">
          {a.status !== "connected" && <ButtonLink href={`/api/oauth/google/start?reconnect=${encodeURIComponent(a.email)}`} variant="primary" prefetch={false}>Reconnect</ButtonLink>}
          <ActionButton action={emailAccountAction} hidden={{ accountId: a.id, op: "sync" }} variant="ghost">Sync</ActionButton>
          <ActionButton action={emailAccountAction} hidden={{ accountId: a.id, op: "test" }} variant="ghost">Test</ActionButton>
          <ActionButton action={emailAccountAction} hidden={{ accountId: a.id, op: "disconnect" }} variant="ghost" confirm={`Disconnect ${a.email}? Queued sends from it are cancelled and go back to Approvals.`}>Disconnect</ActionButton>
        </div>
      </div>
      {(a.last_error || a.sync_error) && <p className="text-err">{a.last_error ?? a.sync_error}</p>}
      {a.status === "reauth_required" && <p className="text-muted">Google ended this sign-in. Projects using this mailbox are paused until you reconnect. If this happens every 7 days, your Google app is in Testing: open <a className="text-accent underline underline-offset-2" href="https://console.cloud.google.com/auth/audience" target="_blank" rel="noreferrer">Audience</a> and click <b>Publish app</b>.</p>}
      {missing.length > 0 && <p className="text-warn">Missing permission: {missing.join(", ")}. Click Reconnect and tick every box.</p>}
      <p className="text-muted">
        Connected {ago(a.created_at)} · last sync {a.last_incremental_at || a.last_full_sync_at ? ago(a.last_incremental_at ?? a.last_full_sync_at) : "not yet"}
        {coverage ? ` · past-mail search: ${coverage.done} of ${coverage.total} project${coverage.total === 1 ? "" : "s"} done, ${coverage.scanned.toLocaleString()} messages checked${coverage.errors ? `, ${coverage.errors} failed` : ""}` : ""}
      </p>
    </div>
  );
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
