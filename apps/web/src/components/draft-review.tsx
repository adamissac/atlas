import Link from "next/link";
import type { ReactNode } from "react";
import { Check, ExternalLink, Paperclip, X } from "lucide-react";
import { db, getDraft, listEmailAccounts, wordDiff } from "@atlas/core";
import { approveDraftAction, saveExampleAction, editDraftAction, regenerateDraftAction, rejectDraftAction, resolveSendAction, saveProviderDraftAction, sendDraftAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "./action-form";
import { Badge, Card, cn, Input, Notice, Textarea } from "./ui";
import { dateTime, label, statusTone } from "@/lib/format";

type Check_ = { name: string; status: "pass" | "warn" | "fail"; detail?: string };

function Fold({ title, children, open, shortcut }: { title: ReactNode; children: ReactNode; open?: boolean; shortcut?: string }) {
  return (
    <details open={open} data-shortcut={shortcut} className="border-t border-line">
      <summary className="cursor-pointer px-4 py-2.5 text-xs text-muted hover:text-fg">{title}</summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
}

/** One email: what it says, what to do with it, and (folded away) why and how it was checked. */
export async function DraftReview({ workspaceId, draftId }: { workspaceId: string; draftId: string }) {
  const sql = db();
  const d = await getDraft(sql, workspaceId, draftId).catch(() => null);
  if (!d) return <Notice tone="err">Email not found.</Notice>;
  const accounts = (await listEmailAccounts(sql, workspaceId)).filter((a) => a.status === "connected");
  const v = (d.current.validation ?? {}) as { passed?: boolean; checks?: Check_[] };
  const checks = v.checks ?? [];
  const problems = checks.filter((c) => c.status !== "pass");
  const approved = d.approvals.find((a) => a.draft_version_id === d.current.id && !a.revoked_at);
  const configured = (d.draft.email_config as { account_id?: string })?.account_id;
  const [replyThread] = d.draft.reply_to_thread_id ? await sql`select account_id from email_threads where id = ${d.draft.reply_to_thread_id} and workspace_id = ${workspaceId}` : [];
  const requiredAccount = d.draft.reply_to_thread_id ? replyThread?.account_id : configured;
  const selected = requiredAccount ? accounts.find((a) => a.id === requiredAccount) : (!d.draft.reply_to_thread_id && accounts.length === 1 ? accounts[0] : undefined);
  const account = selected?.id ?? "";
  const live = ["queued", "sending", "sent", "uncertain"].includes(d.draft.status);
  const editable = !live && !["superseded", "rejected"].includes(d.draft.status);
  const lastSend = d.outbox.find((o) => o.action === "send");
  const inMailbox = d.outbox.some((o) => o.action === "provider_draft" && o.status === "succeeded" && o.draft_version_id === d.current.id);

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium">{d.draft.contact_name ?? d.current.to_email}{d.draft.organization && <span className="font-normal text-muted"> · {d.draft.organization}</span>}</div>
          <div className="text-xs text-muted">{d.current.to_email}</div>
        </div>
        <Badge tone={d.draft.status === "pending_approval" ? "accent" : statusTone(d.draft.status)}>{d.draft.status === "pending_approval" ? "Needs your OK" : label(d.draft.status)}</Badge>
      </div>

      {d.draft.status === "rejected" && <p className="border-b border-line px-4 py-3 text-xs text-muted">You rejected this email. If you gave a reason, Atlas asks in Ask Atlas whether to follow it for the rest of the project.</p>}
      <div className="space-y-3 px-4 py-4">
        <div className="text-[13px] font-medium">{d.current.subject}</div>
        <pre className="font-sans text-[13px] leading-relaxed whitespace-pre-wrap">{d.current.body_text}</pre>
        {d.attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {d.attachments.map((a) => (
              <a key={a.document_version_id} href={`/api/files/${a.document_version_id}?inline=1`} target="_blank" className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs hover:border-accent">
                <Paperclip size={12} /> {a.filename}
              </a>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
        {editable && !approved && v.passed !== false && (
          <span data-shortcut="approve" className="contents"><ActionButton action={approveDraftAction} hidden={{ draftId: d.draft.id, version: d.current.version }} variant="primary">Approve</ActionButton></span>
        )}
        {editable && !approved && v.passed === false && <span className="text-xs text-err">Fix the problems below before approving.</span>}
        {approved && !live && !!account && (
          <ActionForm action={sendDraftAction} hidden={{ draftId: d.draft.id, confirm: "yes", accountId: account }} confirm={`Send this email from ${selected?.email} to ${d.current.to_email} now?`} className="inline-block">
            <Submit variant="primary">Send</Submit>
          </ActionForm>
        )}
        {approved && !live && !account && <span className="text-xs text-muted"><Link href="/integrations" className="underline">Reconnect the selected Gmail account</Link> or choose an account in the project settings.</span>}
        {editable && !!account && !inMailbox && (
          <ActionForm action={saveProviderDraftAction} hidden={{ draftId: d.draft.id, accountId: account }} className="inline-block">
            <Submit variant="secondary" title="Puts it in your Gmail drafts. Doesn't send.">Save to Gmail drafts</Submit>
          </ActionForm>
        )}
        {account && <span className="text-xs text-muted">From: {selected?.email}</span>}
        {inMailbox && !live && <span className="text-xs text-muted">Also in your mailbox drafts</span>}
        {lastSend && (
          <span className="text-xs text-muted">
            {lastSend.status === "succeeded" ? `Sent ${dateTime(lastSend.updated_at)}` : lastSend.status === "uncertain" ? "Checking whether it went out…" : lastSend.status === "failed" ? `Couldn't send: ${lastSend.last_error ?? "unknown error"}` : "Sending…"}
          </span>
        )}
      </div>
      {lastSend?.status === "uncertain" && (
        <div className="border-t border-line px-4 py-3">
          <Notice tone="warn">
            Gmail didn't confirm this send, and Atlas hasn't found it in your Sent folder yet. It won't resend on its own.
            Check Gmail's Sent folder, then tell Atlas what happened.
          </Notice>
          <div className="mt-2 flex gap-2">
            <ActionButton action={resolveSendAction} hidden={{ outboxId: lastSend.id, resolution: "confirmed_sent" }} variant="secondary">It was sent</ActionButton>
            <ActionButton action={resolveSendAction} hidden={{ outboxId: lastSend.id, resolution: "confirmed_not_sent" }} variant="ghost" confirm="Only choose this if the email is NOT in your Gmail Sent folder. It will be ready to send again.">It wasn't sent</ActionButton>
          </div>
        </div>
      )}

      {editable && (
        <>
          <Fold title="Edit" shortcut="edit">
            <ActionForm action={editDraftAction} hidden={{ draftId: d.draft.id }} className="space-y-2">
              <Input name="subject" defaultValue={d.current.subject} />
              <Textarea name="body" rows={12} defaultValue={d.current.body_text} />
              <Submit>Save changes</Submit>
            </ActionForm>
          </Fold>
          <Fold title="Ask the AI to rewrite it">
            <ActionForm action={regenerateDraftAction} hidden={{ draftId: d.draft.id }} className="flex gap-2">
              <Input name="instructions" placeholder="e.g. shorter, more casual" />
              <Submit variant="secondary">Rewrite</Submit>
            </ActionForm>
          </Fold>
        </>
      )}

      <Fold
        open={problems.some((p) => p.status === "fail")}
        title={problems.length
          ? <span className={problems.some((p) => p.status === "fail") ? "text-err" : "text-warn"}>{problems.length} thing{problems.length > 1 ? "s" : ""} to check</span>
          : <span className="inline-flex items-center gap-1"><Check size={12} className="text-ok" /> All checks passed</span>}
      >
        <ul className="space-y-1 text-xs">
          {checks.map((c) => (
            <li key={c.name} className={cn("flex items-start gap-2", c.status === "pass" ? "text-muted" : c.status === "warn" ? "text-warn" : "text-err")}>
              {c.status === "pass" ? <Check size={13} className="mt-px shrink-0 text-ok" /> : <X size={13} className="mt-px shrink-0" />}
              <span><span className="text-fg">{c.name}</span>{c.detail ? ` — ${c.detail}` : ""}</span>
            </li>
          ))}
        </ul>
      </Fold>

      {(d.claims.length > 0 || d.current.rationale) && (
        <Fold title={`Why this person, and what Atlas used about you${d.claims.length ? ` · ${d.claims.length} sources` : ""}`}>
          {d.current.rationale && <p className="mb-2 text-xs whitespace-pre-wrap text-muted">{d.current.rationale}</p>}
          <ul className="space-y-1.5 text-xs">
            {d.claims.map((c) => (
              <li key={c.id} className="flex items-start gap-2">
                {c.verification_status === "verified" ? <Check size={13} className="mt-px shrink-0 text-ok" /> : <X size={13} className="mt-px shrink-0 text-warn" />}
                <span>{c.claim} <a href={c.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-muted hover:text-accent">source<ExternalLink size={10} /></a></span>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {d.versions.length > 1 && (
        <Fold title={`What changed from version ${d.versions[1].version} (${d.current.generated_by === "ai" ? "Atlas rewrote it" : "you edited it"})`}>
          <p className="text-[13px] leading-relaxed whitespace-pre-wrap">
            {wordDiff(d.versions[1].body_text, d.current.body_text).map((part, i) =>
              part.kind === "same" ? <span key={i}>{part.text}</span>
                : part.kind === "added" ? <ins key={i} className="rounded-sm bg-ok/15 no-underline">{part.text}</ins>
                : <del key={i} className="text-muted">{part.text}</del>)}
          </p>
        </Fold>
      )}

      {d.versions.length > 1 && (
        <Fold title={`Earlier versions (${d.versions.length - 1})`}>
          <ul className="space-y-2 text-xs">
            {d.versions.slice(1).map((ver) => (
              <li key={ver.id}>
                <details>
                  <summary className="cursor-pointer text-muted">v{ver.version} · {ver.generated_by === "ai" ? "AI" : "You"} · {dateTime(ver.created_at)}</summary>
                  <pre className="mt-1 font-sans whitespace-pre-wrap text-muted">{ver.body_text}</pre>
                </details>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {(approved || live) && (
        <div className="border-t border-line px-4 py-3">
          <ActionButton action={saveExampleAction} hidden={{ draftId: d.draft.id }} variant="ghost" title="Later emails match its voice and length, never its content">Save as an example of how I write</ActionButton>
        </div>
      )}

      {editable && (
        <Fold title="Reject">
          <ActionForm action={rejectDraftAction} hidden={{ draftId: d.draft.id }} className="flex gap-2">
            <Input name="reason" placeholder="Reason (optional)" />
            <Submit variant="danger">Reject</Submit>
          </ActionForm>
        </Fold>
      )}
    </Card>
  );
}
