"use client";

import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { Check, Paperclip, Sparkles, X } from "lucide-react";
import type { ActionState } from "@/app/actions";
import { approveDraftAction, editDraftAction, regenerateDraftAction, rejectDraftAction, saveProviderDraftAction, sendDraftAction, setAttachmentsAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "./action-form";
import { Button, cn, Input, Notice } from "./ui";

export type EditorCheck = { name: string; status: "pass" | "warn" | "fail"; detail?: string };
export type EditorProps = {
  draftId: string;
  version: number;
  from: string | null;
  /** Why there is no mailbox, when there isn't one. */
  fromHint?: string;
  accountId: string;
  to: string;
  subject: string;
  body: string;
  attachments: { id: string; filename: string; documentId?: string | null }[];
  /** Library files that can be attached instead (the newest version of each). */
  library?: { id: string; title: string; filename: string }[];
  /** The email can still change (not sent, sending, rejected or replaced). */
  editable: boolean;
  approved: boolean;
  /** Its state lets it be sent now (waiting for an OK, or approved). */
  sendable: boolean;
  checks: { checked: boolean; passed: boolean; list: EditorCheck[] };
  inMailbox: boolean;
  /** Where to go after Send, Approve for later or Skip: the next email to review. */
  next?: string;
  /** Atlas is rewriting this email right now. */
  rewriting: boolean;
  /** A rewrite that arrived after the person changed the email: kept as a suggestion. */
  suggestion?: { subject: string; body: string; instructions?: string } | null;
};

function StatusLine({ state }: { state: ActionState }) {
  if (!state) return null;
  return <p key={state.at} role="status" className={cn("fade-in text-xs", state.error ? "text-err" : "text-ok")}>{state.error ?? state.ok}</p>;
}

/**
 * One email, the same everywhere it is reviewed: who it's from and to, a subject and body you edit in place, the real
 * attachments, the checks, a box to ask Atlas for changes, and one Send. What is sent is always the saved version on
 * screen: while there are unsaved changes, Send is replaced by Save.
 */
export function EmailEditor(p: EditorProps) {
  const [subject, setSubject] = useState(p.subject);
  const [body, setBody] = useState(p.body);
  const same = (a: string, b: string) => a.replace(/\r\n?/g, "\n").trim() === b.replace(/\r\n?/g, "\n").trim();
  const [saveState, save, saving] = useActionState(editDraftAction, null);
  // The version an edit started from, and its text. Edited means different from that text, not from whatever arrived
  // since: a version made elsewhere (a rewrite, going back to an earlier one) is not the person's edit. A save is
  // checked against this version, so an edit never silently replaces a newer one.
  const [base, setBase] = useState({ version: p.version, subject: p.subject, body: p.body });
  const dirty = !same(subject, base.subject) || !same(body, base.body);
  // A new version arrived (saved, or rewritten by Atlas): show it, unless the person is in the middle of their own edit.
  if (base.version !== p.version && (!dirty || (same(subject, p.subject) && same(body, p.body)))) {
    setBase({ version: p.version, subject: p.subject, body: p.body });
    setSubject(p.subject);
    setBody(p.body);
  }
  const movedOn = dirty && base.version !== p.version;

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const problems = p.checks.list.filter((c) => c.status !== "pass");
  const blocked = p.checks.checked && !p.checks.passed;
  const canSend = p.editable && p.sendable && !dirty && !!p.from && p.checks.checked && p.checks.passed;
  const attached = p.attachments.map((a) => a.filename).join(", ");
  const confirmText = `Send this email now?\n\nFrom: ${p.from}\nTo: ${p.to}\nSubject: ${p.subject}${attached ? `\nAttached: ${attached}` : ""}`;
  const formId = `edit-${p.draftId}`;

  return (
    <div>
      <form id={formId} action={save} className="px-4 pt-2 md:px-5">
        <input type="hidden" name="draftId" value={p.draftId} />
        <input type="hidden" name="version" value={base.version} />
        <dl className="divide-y divide-line border-b border-line text-[13px]">
          <div className="flex items-baseline gap-3 py-2">
            <dt className="w-16 shrink-0 text-xs text-muted">From</dt>
            <dd className="min-w-0 truncate">{p.from ?? <span className="text-warn">{p.fromHint ?? "No mailbox chosen yet"}</span>}</dd>
          </div>
          <div className="flex items-baseline gap-3 py-2">
            <dt className="w-16 shrink-0 text-xs text-muted">To</dt>
            <dd className="min-w-0 truncate">{p.to}</dd>
          </div>
          <div className="flex items-start gap-3 py-1.5">
            <dt className="w-16 shrink-0 pt-1.5 text-xs text-muted"><label htmlFor={`${formId}-subject`}>Subject</label></dt>
            <dd className="min-w-0 flex-1">
              {p.editable
                ? <textarea id={`${formId}-subject`} name="subject" rows={1} required value={subject}
                    onChange={(e) => setSubject(e.target.value.replace(/\s*\n\s*/g, " "))}
                    onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
                    className="-mx-2.5 block w-[calc(100%+1.25rem)] resize-none rounded-md border border-transparent bg-transparent px-2.5 py-1 text-base font-medium outline-none [field-sizing:content] hover:border-line focus:border-accent md:text-[15px]" />
                : <span className="font-medium">{p.subject}</span>}
            </dd>
          </div>
        </dl>
        {p.editable ? (
          <textarea
            name="body"
            aria-label="Email body"
            data-shortcut="edit"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            spellCheck
            className="-mx-2.5 mt-3 block min-h-72 w-[calc(100%+1.25rem)] max-w-[48rem] resize-y rounded-md border border-transparent bg-transparent px-2.5 py-1 text-base leading-relaxed outline-none [field-sizing:content] hover:border-line focus:border-accent md:text-[15px] md:leading-7"
          />
        ) : (
          <div className="mt-3 max-w-[46rem] py-1 text-base leading-relaxed whitespace-pre-wrap md:text-[15px] md:leading-7">{p.body}</div>
        )}
      </form>

      <div className="space-y-3 px-4 pt-2 pb-4 md:px-5">
        {(p.attachments.length > 0 || (p.editable && !dirty && !!p.library?.length)) && (
          <div className="flex flex-wrap items-center gap-2">
            {p.attachments.map((a) => (
              <a key={a.id} href={`/api/files/${a.id}?inline=1`} target="_blank" className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs hover:border-accent">
                <Paperclip size={12} /> {a.filename}
              </a>
            ))}
            {p.editable && !dirty && !!p.library?.length && (
              <details className="w-full text-xs">
                <summary className="cursor-pointer text-muted hover:text-fg">{p.attachments.length ? "Change attachments" : "Attach a file"}</summary>
                <ActionForm action={setAttachmentsAction} hidden={{ draftId: p.draftId, version: base.version }} className="mt-2 space-y-2">
                  <fieldset className="space-y-1">
                    <legend className="sr-only">Files to attach</legend>
                    {p.library.map((f) => (
                      <label key={f.id} className="flex items-center gap-2">
                        <input type="checkbox" name="doc" value={f.id} defaultChecked={p.attachments.some((a) => a.documentId === f.id)} className="size-4 accent-[var(--accent)]" />
                        <span>{f.title}{f.filename !== f.title && <span className="text-muted"> · {f.filename}</span>}</span>
                      </label>
                    ))}
                  </fieldset>
                  <p className="text-muted">The newest version of each file is attached. It counts as a change: checked again and needs your OK.</p>
                  <Submit variant="secondary">Use these files</Submit>
                </ActionForm>
              </details>
            )}
          </div>
        )}

        {!p.checks.checked ? (
          <p className="text-xs text-muted">Not checked yet. Atlas checks the email before it can be sent.</p>
        ) : problems.length > 0 ? (
          <ul className="space-y-1 text-xs" aria-label="Checks">
            {problems.map((c) => (
              <li key={c.name} className={cn("flex items-start gap-2", c.status === "warn" ? "text-warn" : "text-err")}>
                <X size={13} className="mt-px shrink-0" /><span><span className="text-fg">{c.name}</span>{c.detail ? ` — ${c.detail}` : ""}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="inline-flex items-center gap-1 text-xs text-muted"><Check size={12} className="text-ok" /> {p.checks.list.length} checks passed</p>
        )}

        {p.suggestion && p.editable && (
          <Notice tone="warn" title="Atlas's rewrite arrived after you changed this email">
            Your version was kept.{p.suggestion.instructions ? ` You had asked: “${p.suggestion.instructions}”.` : ""}
            <details className="mt-1"><summary className="cursor-pointer text-muted">See the rewrite</summary><div className="mt-1 whitespace-pre-wrap">{p.suggestion.body}</div></details>
            <ActionForm action={editDraftAction} hidden={{ draftId: p.draftId, version: p.version, subject: p.suggestion.subject, body: p.suggestion.body }} className="mt-2">
              <Submit variant="secondary">Use the rewrite instead</Submit>
            </ActionForm>
          </Notice>
        )}

        {p.editable && (
          p.rewriting
            ? <p className="inline-flex items-center gap-1.5 text-xs text-muted"><Sparkles size={12} className="animate-pulse text-accent" /> Atlas is rewriting this email. The new version appears here.</p>
            : (
              <ActionForm action={regenerateDraftAction} hidden={{ draftId: p.draftId, version: p.version }} resetOnSuccess className="flex gap-2">
                <Input name="instructions" aria-label="Ask for changes" placeholder="Ask for changes, e.g. “shorter, keep the question about their paper”" disabled={dirty} required />
                <Submit variant="secondary" disabled={dirty}>Ask</Submit>
              </ActionForm>
            )
        )}
        {p.editable && dirty && <p className="text-xs text-muted">Save your edit first, then ask Atlas for more changes.</p>}
      </div>

      {p.editable && (
        <div className="sticky bottom-14 z-10 flex flex-wrap items-center gap-2 border-t border-line bg-panel px-4 py-3 md:bottom-0 md:px-5">
          {dirty ? (
            <>
              <Button type="submit" form={formId} variant="primary" disabled={saving}>{saving ? "Saving…" : "Save changes"}</Button>
              <Button type="button" variant="ghost" onClick={() => { setSubject(p.subject); setBody(p.body); }}>Discard</Button>
              <span className={cn("text-xs", movedOn ? "text-warn" : "text-muted")}>{movedOn ? "A newer version arrived while you were editing. Discard to see it; saving is refused so nothing is lost by accident." : "Edited. Save to check it again before sending."}</span>
            </>
          ) : (
            <>
              {canSend && (
                <ActionForm action={sendDraftAction} hidden={{ draftId: p.draftId, version: p.version, accountId: p.accountId, confirm: "yes" }} confirm={confirmText} next={p.next} className="inline-block">
                  <Submit variant="primary">Send…</Submit>
                </ActionForm>
              )}
              {p.sendable && !p.approved && !blocked && p.checks.checked && (
                <span data-shortcut="approve" className="contents">
                  <ActionButton action={approveDraftAction} hidden={{ draftId: p.draftId, version: p.version }} variant={canSend ? "secondary" : "primary"} next={p.next} title="Marks this exact version as OK. You still press Send yourself.">
                    {canSend ? "Approve for later" : "Approve"}
                  </ActionButton>
                </span>
              )}
              {!!p.accountId && !p.inMailbox && (
                <ActionButton action={saveProviderDraftAction} hidden={{ draftId: p.draftId, accountId: p.accountId }} variant="ghost" title="Puts it in your Gmail drafts. Doesn't send.">Save to Gmail drafts</ActionButton>
              )}
              <details className="relative ml-auto">
                <summary className="flex h-9 cursor-pointer list-none items-center rounded-md px-3 text-[13px] text-muted hover:bg-panel-2 hover:text-fg md:h-8">Skip…</summary>
                <div className="absolute right-0 bottom-full z-20 mb-2 w-72 rounded-md border border-line bg-panel p-3 shadow-lg">
                  <ActionForm action={rejectDraftAction} hidden={{ draftId: p.draftId }} next={p.next} className="space-y-2">
                    <Input name="reason" placeholder="Why? (optional, Atlas can learn from it)" />
                    <Submit variant="danger">Skip this email</Submit>
                  </ActionForm>
                </div>
              </details>
              {blocked && <span className="w-full text-xs text-err">Fix what the checks found (edit it, or ask Atlas) before it can be sent.</span>}
              {!p.from && !blocked && <span className="w-full text-xs text-muted">{p.fromHint ?? "Choose the mailbox it sends from"} <Link href="/integrations" className="underline">Mailboxes</Link></span>}
              {p.inMailbox && <span className="text-xs text-muted">Also in your Gmail drafts</span>}
            </>
          )}
          <div className="w-full empty:hidden"><StatusLine state={saveState} /></div>
        </div>
      )}
    </div>
  );
}
