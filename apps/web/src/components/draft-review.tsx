import Link from "next/link";
import type { ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, ExternalLink, X } from "lucide-react";
import { checkState, db, getDraft, listEmailAccounts, wordDiff } from "@atlas/core";
import { resolveSendAction, restoreVersionAction, saveExampleAction } from "@/app/actions";
import { ActionButton } from "./action-form";
import { AutoRefresh } from "./auto-refresh";
import { EmailEditor, type EditorCheck } from "./email-editor";
import { Badge, Card, Notice } from "./ui";
import { dateTime, label, statusTone } from "@/lib/format";

function Fold({ title, children, open }: { title: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details open={open} className="border-t border-line">
      <summary className="cursor-pointer px-4 py-2.5 text-xs text-muted hover:text-fg md:px-5">{title}</summary>
      <div className="px-4 pb-4 md:px-5">{children}</div>
    </details>
  );
}

/** Previous / next in a review queue. */
export type ReviewNav = { index: number; total: number; prev?: string; next?: string; after?: string };

/**
 * One email, reviewed the same way wherever it appears (Inbox, a project, a person): the editor with From, To, Subject,
 * body, attachments, checks, ask-for-changes and one Send; below it, why this person and the sources, and the history.
 */
export async function DraftReview({ workspaceId, draftId, nav }: { workspaceId: string; draftId: string; nav?: ReviewNav }) {
  const sql = db();
  const d = await getDraft(sql, workspaceId, draftId).catch(() => null);
  if (!d) return <Notice tone="err">Email not found.</Notice>;
  const accounts = (await listEmailAccounts(sql, workspaceId)).filter((a) => a.status === "connected");
  const v = (d.current.validation ?? {}) as { checks?: EditorCheck[] };
  const state = checkState(d.current.validation);
  const approved = d.approvals.some((a) => a.draft_version_id === d.current.id && !a.revoked_at);
  const configured = (d.draft.email_config as { account_id?: string })?.account_id;
  const [replyThread] = d.draft.reply_to_thread_id ? await sql`select account_id from email_threads where id = ${d.draft.reply_to_thread_id} and workspace_id = ${workspaceId}` : [];
  const requiredAccount = d.draft.reply_to_thread_id ? replyThread?.account_id : configured;
  // An email outside any project that has no mailbox yet (written before Gmail was connected) goes from the first connected
  // one. It is shown here, and Send binds that mailbox to the email.
  const standalone = !d.draft.project_id;
  const selected = requiredAccount ? accounts.find((a) => a.id === requiredAccount) : standalone && !d.draft.reply_to_thread_id ? accounts[0] : undefined;
  const fromHint = !accounts.length ? "No Gmail connected yet" : requiredAccount && !selected ? "The chosen mailbox needs reconnecting" : "No mailbox chosen for this project yet";
  const kindLabel = d.draft.kind === "reply" ? "Reply" : d.draft.kind === "follow_up" ? "Follow-up" : d.draft.kind === "direct" ? "Email" : d.draft.kind === "intro" ? "Intro request" : "First email";
  const live = ["queued", "sending", "sent", "uncertain"].includes(d.draft.status);
  const editable = !live && ["pending_approval", "approved", "failed"].includes(d.draft.status);
  const lastSend = d.outbox.find((o) => o.action === "send");
  const copies = d.outbox.filter((o) => o.action === "provider_draft");
  const inMailbox = copies.some((o) => o.status === "succeeded" && ["active", "kept_user_edited"].includes(o.mailbox_state) && o.draft_version_id === d.current.id);
  // What Atlas knows about its Gmail copy, in one line: edited there (Atlas won't send over it), or never confirmed.
  const latestCopy = copies.find((o) => o.draft_version_id === d.current.id);
  const mailboxNote = live || d.draft.status === "sent" ? null
    : copies.some((o) => o.mailbox_state === "kept_user_edited")
      ? "Your Gmail copy of this email was changed in Gmail. Send that one from Gmail, or delete it there before sending from Atlas."
      : latestCopy && ["failed", "uncertain"].includes(latestCopy.status) && /confirm|Not in Gmail drafts/.test(latestCopy.last_error ?? "")
        ? "Gmail didn't confirm the copy was saved. Look in Gmail Drafts; saving again won't make a second copy."
        : null;
  // The files that can go with it: Library's newest version of each, and which file each current attachment is.
  const library = editable ? await sql`select doc.id, doc.title, v.filename from documents doc join document_versions v on v.document_id = doc.id and v.version = doc.current_version
    where doc.workspace_id = ${workspaceId} order by doc.updated_at desc limit 40` : [];
  const attachedDocs = d.attachments.length ? await sql`select v.id, v.document_id from document_versions v join documents doc on doc.id = v.document_id
    where doc.workspace_id = ${workspaceId} and v.id = any(${d.attachments.map((a) => a.document_version_id)}::uuid[])` : [];
  const [rewriting] = editable ? await sql`select 1 from workflow_jobs where workspace_id = ${workspaceId} and type = 'draft.regenerate'
    and payload->>'draftId' = ${draftId} and status in ('queued','running') limit 1` : [];
  const [conflict] = editable ? await sql`select metadata from agent_events where workspace_id = ${workspaceId} and type = 'draft.rewrite_conflict'
    and metadata->>'draftId' = ${draftId} and (metadata->>'forVersion')::int = ${d.current.version} order by id desc limit 1` : [];
  const badge = d.draft.status === "pending_approval" ? ["Needs your OK", "accent"] as const : d.draft.status === "approved" ? ["Ready to send", "ok"] as const : [label(d.draft.status), statusTone(d.draft.status)] as const;

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-4 py-3 md:px-5">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium">{d.draft.contact_name ?? d.current.to_email}{d.draft.organization && <span className="font-normal text-muted"> · {d.draft.organization}</span>}</div>
          <div className="truncate text-xs text-muted">{kindLabel} · {d.draft.project_title ?? "No project"}</div>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={badge[1]}>{badge[0]}</Badge>
          {nav && nav.total > 1 && (
            <nav aria-label="Emails to review" className="flex items-center gap-1 text-xs text-muted">
              <span className="px-1 tabular-nums">{nav.index + 1} of {nav.total}</span>
              {nav.prev ? <Link href={nav.prev} aria-label="Previous email" className="flex size-8 items-center justify-center rounded-md hover:bg-panel-2 hover:text-fg"><ChevronLeft size={16} /></Link> : <span className="flex size-8 items-center justify-center opacity-40"><ChevronLeft size={16} /></span>}
              {nav.next ? <Link href={nav.next} aria-label="Next email" className="flex size-8 items-center justify-center rounded-md hover:bg-panel-2 hover:text-fg"><ChevronRight size={16} /></Link> : <span className="flex size-8 items-center justify-center opacity-40"><ChevronRight size={16} /></span>}
            </nav>
          )}
        </div>
      </div>

      {d.draft.status === "rejected" && <p className="border-b border-line px-4 py-3 text-xs text-muted md:px-5">You skipped this email. If you gave a reason, Atlas asks in Ask Atlas whether to follow it for the rest of the project.</p>}
      {d.draft.status === "superseded" && <p className="border-b border-line px-4 py-3 text-xs text-muted md:px-5">A newer email to this person replaced this one.</p>}

      <EmailEditor
        key={d.draft.id}
        draftId={d.draft.id}
        version={d.current.version}
        from={selected?.email ?? null}
        fromHint={fromHint}
        accountId={selected?.id ?? ""}
        to={d.current.to_email}
        subject={d.current.subject}
        body={d.current.body_text}
        attachments={d.attachments.map((a) => ({ id: a.document_version_id, filename: a.filename, documentId: attachedDocs.find((x) => x.id === a.document_version_id)?.document_id ?? null }))}
        library={library.map((f) => ({ id: f.id, title: f.title, filename: f.filename }))}
        editable={editable}
        approved={approved}
        sendable={["pending_approval", "approved"].includes(d.draft.status)}
        checks={{ checked: state.checked, passed: state.passed, list: v.checks ?? [] }}
        inMailbox={inMailbox}
        next={nav?.after}
        rewriting={!!rewriting}
        suggestion={conflict ? { subject: conflict.metadata.subject, body: conflict.metadata.body, instructions: conflict.metadata.instructions } : null}
      />
      {rewriting && <AutoRefresh every={2500} />}

      {mailboxNote && (
        <div className="border-t border-line px-4 py-3 md:px-5"><Notice tone="warn">{mailboxNote}</Notice></div>
      )}
      {lastSend && !(lastSend.status === "cancelled" && mailboxNote) && (
        <div className="border-t border-line px-4 py-3 text-xs text-muted md:px-5">
          {lastSend.status === "succeeded" ? `Sent ${dateTime(lastSend.updated_at)}${selected ? ` from ${selected.email}` : ""}`
            : lastSend.status === "uncertain" ? "Checking whether it went out…"
            : lastSend.status === "failed" ? <span className="text-err">Couldn&apos;t send: {lastSend.last_error ?? "unknown error"}</span>
            : lastSend.status === "cancelled" ? <span className="text-warn">Not sent yet: {lastSend.last_error ?? "it was stopped before sending"}</span>
            : "Sending…"}
        </div>
      )}
      {lastSend?.status === "uncertain" && (
        <div className="border-t border-line px-4 py-3 md:px-5">
          <Notice tone="warn">
            Gmail didn't confirm this send, and Atlas hasn't found it in your Sent folder yet. It won't resend on its own.
            Check Gmail's Sent folder, then tell Atlas what happened.
          </Notice>
          <div className="mt-2 flex gap-2">
            <ActionButton action={resolveSendAction} hidden={{ outboxId: lastSend.id, resolution: "confirmed_sent" }} variant="secondary">It was sent</ActionButton>
            <ActionButton action={resolveSendAction} hidden={{ outboxId: lastSend.id, resolution: "confirmed_not_sent" }} variant="ghost" confirm="Only choose this if the email is NOT in your Gmail Sent folder. It will be ready to send again.">It wasn&apos;t sent</ActionButton>
          </div>
        </div>
      )}

      {(d.claims.length > 0 || d.current.rationale) && (
        <Fold open title={`Why this person${d.claims.length ? ` · ${d.claims.length} source${d.claims.length > 1 ? "s" : ""}` : ""}`}>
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

      {state.checked && (v.checks?.length ?? 0) > 0 && (
        <Fold title="Every check">
          <ul className="space-y-1 text-xs">
            {(v.checks ?? []).map((c) => (
              <li key={c.name} className={c.status === "pass" ? "flex items-start gap-2 text-muted" : c.status === "warn" ? "flex items-start gap-2 text-warn" : "flex items-start gap-2 text-err"}>
                {c.status === "pass" ? <Check size={13} className="mt-px shrink-0 text-ok" /> : <X size={13} className="mt-px shrink-0" />}
                <span><span className="text-fg">{c.name}</span>{c.detail ? ` — ${c.detail}` : ""}</span>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {d.versions.length > 1 && (
        <Fold title={`Version history · ${d.versions.length} versions`}>
          <p className="mb-1 text-xs text-muted">What changed from version {d.versions[1].version} ({d.current.generated_by === "ai" ? "Atlas rewrote it" : "you edited it"}):</p>
          <p className="text-[13px] leading-relaxed whitespace-pre-wrap">
            {wordDiff(d.versions[1].body_text, d.current.body_text).map((part, i) =>
              part.kind === "same" ? <span key={i}>{part.text}</span>
                : part.kind === "added" ? <ins key={i} className="rounded-sm bg-ok/15 no-underline">{part.text}</ins>
                : <del key={i} className="text-muted">{part.text}</del>)}
          </p>
          <ul className="mt-3 space-y-2 text-xs">
            {d.versions.slice(1).map((ver) => (
              <li key={ver.id}>
                <details>
                  <summary className="cursor-pointer text-muted">Version {ver.version} · {ver.generated_by === "ai" ? "Atlas" : "You"} · {dateTime(ver.created_at)}</summary>
                  <div className="mt-1 whitespace-pre-wrap text-muted">{ver.body_text}</div>
                  {editable && (ver.subject !== d.current.subject || ver.body_text !== d.current.body_text) && (
                    <ActionButton action={restoreVersionAction} hidden={{ draftId: d.draft.id, from: String(ver.version), version: String(d.current.version) }} variant="secondary" className="mt-2">
                      Go back to this version
                    </ActionButton>
                  )}
                </details>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      {(approved || live) && (
        <div className="border-t border-line px-4 py-3 md:px-5">
          <ActionButton action={saveExampleAction} hidden={{ draftId: d.draft.id }} variant="ghost" title="Later emails match its voice and length, never its content">Save as an example of how I write</ActionButton>
        </div>
      )}
    </Card>
  );
}
