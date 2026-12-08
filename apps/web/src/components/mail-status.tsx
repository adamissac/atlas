import Link from "next/link";
import * as core from "@atlas/core";
import { emailAccountAction } from "@/app/actions";
import { ActionButton } from "./action-form";
import { AutoRefresh } from "./auto-refresh";
import { cn, Dot } from "./ui";
import { Steps, type Step } from "./working";
import { ago } from "@/lib/format";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function checkText(c: core.MailCheck) {
  if (c.error) return `Couldn't check mail: ${c.error}`;
  const what = c.full ? `Full check: looked through ${plural(c.looked, "message")} with people in your projects` : c.looked ? `Looked at ${plural(c.looked, "new message")}` : "Checked: nothing new";
  const kept = c.stored ? `, kept ${c.stored} about your projects` : c.looked ? ", none about your projects (left alone)" : "";
  return `${what}${kept}`;
}

/**
 * One line that says whether mail is really working: "● Gmail connected · checked 3 min ago ▸". Opened, it lists what the
 * last checks did (from the sync itself, not guessed) and what is on its way out. It refreshes itself while a check runs.
 */
export async function MailStatus({ workspaceId }: { workspaceId: string }) {
  const { accounts, outbox } = await core.mailStatus(core.db(), workspaceId);
  if (!accounts.length) return null;
  const busy = accounts.some((a) => a.queued || a.sync_status === "syncing") || outbox.sending > 0;
  return (
    <div className="mb-3 space-y-1.5 rounded-lg border border-line bg-panel px-3 py-2">
      {busy && <AutoRefresh every={4000} />}
      {accounts.map((a) => {
        const name = a.provider === "mock" ? "Simulated mailbox" : "Gmail";
        const signIn = a.status === "reauth_required" || a.status === "error";
        const failed = !signIn && (a.sync_status === "error" || !!a.checks[0]?.error);
        const running = a.queued || a.sync_status === "syncing";
        const stale = !running && (!a.checked || Date.now() - new Date(a.checked).getTime() > 45 * 60_000);
        const tone = signIn || failed ? "err" : stale ? "warn" : "ok";
        const steps: Step[] = [...a.checks].reverse().map((c) => ({ text: checkText(c), at: c.at, tone: c.error ? "err" : undefined }));
        if (running) steps.push({ text: "Checking your mailbox now", at: new Date().toISOString() });
        if (outbox.sending) steps.push({ text: `${plural(outbox.sending, "email")} going out now`, at: new Date().toISOString() });
        const title = (
          <span className="flex flex-wrap items-center gap-x-1.5">
            <Dot tone={tone} />
            <span className={cn("text-fg", tone === "err" && "text-err")}>{name} {signIn ? "needs you to sign in again" : failed ? "couldn't be checked" : "connected"}</span>
            <span className="text-muted">
              · {running ? "checking now…" : a.checked ? `checked ${ago(a.checked)}` : "not checked yet"}
              {outbox.sent_today > 0 && ` · ${plural(outbox.sent_today, "email")} sent today`}
              {outbox.sending > 0 && ` · ${outbox.sending} going out`}
            </span>
          </span>
        );
        return (
          <div key={a.id} className="flex items-start gap-2">
            <Steps live={running} steps={steps} title={title} className="min-w-0 flex-1" />
            {signIn ? <Link href="/integrations" className="shrink-0 text-xs text-accent underline">Sign in</Link>
              : !running && <ActionButton action={emailAccountAction} hidden={{ accountId: a.id, op: "sync" }} variant="ghost" className="-my-2 shrink-0 md:-my-1.5">Check now</ActionButton>}
          </div>
        );
      })}
      {(outbox.failed > 0 || outbox.uncertain > 0) && (
        <p className="text-xs text-err">
          {outbox.failed > 0 && <>{plural(outbox.failed, "email")} didn&apos;t send this week. <Link href="/approvals" className="underline">See why</Link>. </>}
          {outbox.uncertain > 0 && <>{plural(outbox.uncertain, "email")} may or may not have gone out; Atlas checks your Sent folder before trying again.</>}
        </p>
      )}
      {!accounts.some((a) => a.checks.length) && <p className="text-xs text-muted">Atlas checks your mail every 15 minutes and keeps only mail about your projects.</p>}
    </div>
  );
}
