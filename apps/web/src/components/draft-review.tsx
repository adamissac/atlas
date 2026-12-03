import Link from "next/link";
import { Check, ExternalLink, Paperclip, X } from "lucide-react";
import { db, getDraft, listEmailAccounts } from "@atlas/core";
import { approveDraftAction, editDraftAction, regenerateDraftAction, rejectDraftAction, saveProviderDraftAction, sendDraftAction } from "@/app/actions";
import { ActionButton, ActionForm, Submit } from "./action-form";
import { Badge, Card, CardHeader, cn, Field, Input, Notice, Select, Textarea } from "./ui";
import { dateTime, label, statusTone } from "@/lib/format";

type Check_ = { name: string; status: "pass" | "warn" | "fail"; detail?: string };

/** Full review surface for one draft: content, sources, validation, versions, approval and sending. */
export async function DraftReview({ workspaceId, draftId }: { workspaceId: string; draftId: string }) {
  const sql = db();
  const d = await getDraft(sql, workspaceId, draftId).catch(() => null);
  if (!d) return <Notice tone="err">Draft not found.</Notice>;
  const accounts = (await listEmailAccounts(sql, workspaceId)).filter((a) => a.status === "connected");
  const validation = (d.current.validation ?? {}) as { passed?: boolean; checks?: Check_[] };
  const approved = d.approvals.find((a) => a.draft_version_id === d.current.id && !a.revoked_at);
  const configured = (d.draft.email_config as { account_id?: string })?.account_id;
  const defaultAccount = accounts.find((a) => a.id === configured)?.id ?? accounts[0]?.id ?? "";
  const live = ["queued", "sending", "sent", "uncertain"].includes(d.draft.status);
  const editable = !live && d.draft.status !== "superseded";

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title={<span className="flex items-center gap-2">{d.current.subject}<Badge tone={statusTone(d.draft.status)}>{label(d.draft.status)}</Badge></span>}
          sub={<>{label(d.draft.kind)} · {d.draft.project_title} · version {d.current.version} ({d.current.generated_by === "ai" ? "AI-generated" : "edited by you"}) · {dateTime(d.current.created_at)}</>}
        />
        <div className="space-y-3 p-4">
          <div className="grid gap-1 text-[13px]">
            <div><span className="inline-block w-16 text-muted">To</span>{d.current.to_email}{d.draft.contact_name && <span className="text-muted"> — {d.draft.contact_name}{d.draft.organization ? `, ${d.draft.organization}` : ""}</span>}</div>
            <div><span className="inline-block w-16 text-muted">Subject</span>{d.current.subject}</div>
          </div>
          <pre className="max-h-[420px] overflow-auto rounded-md border border-line bg-panel-2/50 p-3 font-sans text-[13px] leading-relaxed whitespace-pre-wrap">{d.current.body_text}</pre>
          <div className="flex flex-wrap gap-2">
            {d.attachments.length ? d.attachments.map((a) => (
              <a key={a.document_version_id} href={`/api/files/${a.document_version_id}?inline=1`} target="_blank" className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs hover:border-accent">
                <Paperclip size={12} /> {a.filename} <span className="text-muted">sha256 {String(a.sha256).slice(0, 8)}</span>
              </a>
            )) : <span className="text-xs text-muted">No attachments</span>}
          </div>
          {d.current.rationale && <p className="text-xs text-muted"><span className="font-medium text-fg">Why this person: </span>{d.current.rationale}</p>}
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Validation" sub={validation.passed ? "All blocking checks passed" : "Blocking issues must be fixed before approval"} />
          <ul className="space-y-1.5 p-4 text-xs">
            {(validation.checks ?? []).map((c) => (
              <li key={c.name} className={cn("flex items-start gap-2", c.status === "pass" ? "text-muted" : c.status === "warn" ? "text-warn" : "text-err")}>
                {c.status === "pass" ? <Check size={13} className="mt-px text-ok" /> : <X size={13} className="mt-px" />}
                <span><span className="text-fg">{c.name}</span>{c.detail ? ` — ${c.detail}` : ""}</span>
              </li>
            ))}
            {!validation.checks?.length && <li className="text-muted">No validation recorded.</li>}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Sources used" sub="Claims the agent relied on, with their verification status" />
          <ul className="max-h-72 space-y-2 overflow-y-auto p-4 text-xs">
            {d.claims.map((c) => (
              <li key={c.id}>
                <div className="flex items-start gap-2"><Badge tone={c.verification_status === "verified" ? "ok" : c.verification_status === "rejected" ? "err" : "warn"}>{label(c.verification_status)}</Badge><span>{c.claim}</span></div>
                <a href={c.source_url} target="_blank" rel="noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-muted hover:text-accent">{c.source_title || c.source_url}<ExternalLink size={10} /></a>
              </li>
            ))}
            {!d.claims.length && <li className="text-muted">No research claims are attached to this draft.</li>}
          </ul>
        </Card>
      </div>

      <Card>
        <CardHeader title="Decision" sub={approved ? `Version ${d.current.version} approved ${dateTime(approved.created_at)} — bound to its content hash` : "Approval applies only to this exact version; any edit requires re-approval."} />
        <div className="space-y-4 p-4">
          <div className="flex flex-wrap items-start gap-2">
            {editable && !approved && validation.passed === false && <span className="self-center text-xs text-err">Fix the failing checks (edit or regenerate) before approving.</span>}
            {editable && !approved && validation.passed !== false && (
              <ActionButton action={approveDraftAction} hidden={{ draftId: d.draft.id, version: d.current.version }} variant="primary">
                Approve version {d.current.version}
              </ActionButton>
            )}
            {approved && accounts.length > 0 && !live && (
              <ActionForm action={sendDraftAction} hidden={{ draftId: d.draft.id, confirm: "yes" }} confirm={`Send this email to ${d.current.to_email} now? This sends a real email from the selected account.`} className="flex items-center gap-2">
                <Select name="accountId" defaultValue={defaultAccount} className="w-64">{accounts.map((a) => <option key={a.id} value={a.id}>{a.provider === "mock" ? "Simulated" : "Gmail"} — {a.email}</option>)}</Select>
                <Submit variant="primary">Send approved email</Submit>
              </ActionForm>
            )}
            {accounts.length > 0 && editable && (
              <ActionForm action={saveProviderDraftAction} hidden={{ draftId: d.draft.id }} className="flex items-center gap-2">
                <input type="hidden" name="accountId" value={defaultAccount} />
                <Submit variant="secondary" title="Creates a draft in your mailbox; nothing is sent">Save to mailbox drafts</Submit>
              </ActionForm>
            )}
            {!accounts.length && <span className="text-xs text-muted">Connect a mailbox in <Link href="/integrations" className="underline">Integrations</Link> to save drafts or send.</span>}
          </div>
          {d.outbox.length > 0 && (
            <div className="space-y-1 text-xs">
              {d.outbox.map((o) => (
                <div key={o.id} className="flex flex-wrap items-center gap-2">
                  <Badge tone={statusTone(o.status)}>{label(o.action)}: {label(o.status)}</Badge>
                  <span className="text-muted">{dateTime(o.updated_at)} · attempts {o.attempts}{o.provider_message_id ? ` · provider id ${o.provider_message_id}` : ""}{o.last_error ? ` · ${o.last_error}` : ""}</span>
                </div>
              ))}
            </div>
          )}
          {editable && (
            <div className="grid gap-4 lg:grid-cols-2">
              <details className="rounded-md border border-line">
                <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Edit (creates version {d.versions.length + 1})</summary>
                <ActionForm action={editDraftAction} hidden={{ draftId: d.draft.id }} className="space-y-2 p-3">
                  <Field label="Subject"><Input name="subject" defaultValue={d.current.subject} /></Field>
                  <Field label="Body"><Textarea name="body" rows={12} defaultValue={d.current.body_text} /></Field>
                  <Submit>Save new version</Submit>
                </ActionForm>
              </details>
              <div className="space-y-3">
                <details className="rounded-md border border-line">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Regenerate with instructions</summary>
                  <ActionForm action={regenerateDraftAction} hidden={{ draftId: d.draft.id }} className="space-y-2 p-3">
                    <Textarea name="instructions" rows={3} placeholder="e.g. shorter, mention the 2025 paper, less formal" />
                    <Submit variant="secondary">Queue regeneration</Submit>
                  </ActionForm>
                </details>
                <details className="rounded-md border border-line">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-medium">Reject</summary>
                  <ActionForm action={rejectDraftAction} hidden={{ draftId: d.draft.id }} className="space-y-2 p-3">
                    <Input name="reason" placeholder="Reason (kept in the record)" />
                    <Submit variant="danger">Reject draft</Submit>
                  </ActionForm>
                </details>
              </div>
            </div>
          )}
        </div>
      </Card>

      {d.versions.length > 1 && (
        <Card>
          <CardHeader title="Version history" sub="Versions are immutable" />
          <ul className="divide-y divide-line text-xs">
            {d.versions.map((v) => (
              <li key={v.id} className="px-4 py-2">
                <details>
                  <summary className="cursor-pointer">v{v.version} · {v.generated_by === "ai" ? "AI" : "You"} · {dateTime(v.created_at)} · {v.subject}{d.approvals.some((a) => a.draft_version_id === v.id && !a.revoked_at) && <Badge tone="ok" className="ml-2">approved</Badge>}</summary>
                  <pre className="mt-2 font-sans whitespace-pre-wrap text-muted">{v.body_text}</pre>
                </details>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
