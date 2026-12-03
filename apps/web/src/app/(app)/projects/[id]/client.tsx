"use client";

import { useState } from "react";
import { Download, Upload } from "lucide-react";
import { savePromptAction, savePromptTemplateAction, setProjectDocumentsAction, updateProjectAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";

export function PromptEditor({ projectId, content, version }: { projectId: string; content: string; version: number }) {
  const [text, setText] = useState(content);
  const dirty = text !== content;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-line px-3 text-[13px] text-muted hover:text-fg">
          <Upload size={13} /> Import<input type="file" accept=".txt,.md" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); }} />
        </label>
        <Button type="button" variant="ghost" onClick={() => {
          const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
          Object.assign(document.createElement("a"), { href: url, download: `master-prompt-v${version}.md` }).click();
          URL.revokeObjectURL(url);
        }}><Download size={13} /> Export</Button>
        <span className="ml-auto text-[11px] text-muted">{text.length.toLocaleString()} chars · current v{version}{dirty ? " · unsaved changes" : ""}</span>
      </div>
      <ActionForm action={savePromptAction} hidden={{ projectId }} className="space-y-2">
        <Textarea name="content" rows={24} value={text} onChange={(e) => setText(e.target.value)} className="font-mono text-[12px]" />
        <div className="flex items-center gap-2">
          <Input name="note" placeholder="Change note (optional)" className="max-w-sm" />
          <Submit>Save as new version</Submit>
        </div>
      </ActionForm>
      <ActionForm action={savePromptTemplateAction} className="flex items-center gap-2" resetOnSuccess>
        <input type="hidden" name="content" value={text} />
        <Input name="name" placeholder="Template name" className="max-w-sm" required />
        <Submit variant="secondary">Save as reusable template</Submit>
      </ActionForm>
    </div>
  );
}

type Doc = { id: string; title: string; filename: string; category: string };
export function ProjectFiles({ projectId, docs, assigned }: { projectId: string; docs: Doc[]; assigned: Record<string, string> }) {
  const [usage, setUsage] = useState(assigned);
  const payload = JSON.stringify(Object.entries(usage).filter(([, u]) => u).map(([documentId, u]) => ({ documentId, usage: u })));
  return (
    <ActionForm action={setProjectDocumentsAction} hidden={{ projectId, docs: payload }} className="space-y-2">
      {docs.map((d) => (
        <div key={d.id} className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2">
          <div className="min-w-0"><div className="truncate text-[13px]">{d.title}</div><div className="text-[11px] text-muted">{d.filename} · {d.category}</div></div>
          <Select className="w-56" value={usage[d.id] ?? ""} onChange={(e) => setUsage({ ...usage, [d.id]: e.target.value })}>
            <option value="">Not used</option><option value="context">Context only</option><option value="required_attachment">Required attachment</option>
            <option value="optional_attachment">Optional attachment</option><option value="internal">Internal reference (never sent to AI)</option>
          </Select>
        </div>
      ))}
      {!docs.length && <p className="text-xs text-muted">Your file library is empty. Upload files in the File Library.</p>}
      <Submit>Save file assignments</Submit>
    </ActionForm>
  );
}

type Cfg = Record<string, string | number>;
export function ProjectSettings({ projectId, project, accounts, providers }: {
  projectId: string; project: { title: string; description: string; objective: string; success_criteria: string; priority: string; targets: Record<string, string>; email: Cfg; exec: Cfg };
  accounts: { id: string; email: string; provider: string }[]; providers: { id: string; label: string }[];
}) {
  const [p, setP] = useState(project);
  const [targets, setTargets] = useState(Object.entries(project.targets).map(([k, v]) => `${k}: ${v}`).join("\n"));
  const e = (k: string, v: string | number) => setP({ ...p, email: { ...p.email, [k]: v } });
  const x = (k: string, v: string | number) => setP({ ...p, exec: { ...p.exec, [k]: v } });
  const patch = JSON.stringify({
    title: p.title, description: p.description, objective: p.objective, success_criteria: p.success_criteria, priority: p.priority,
    targets: Object.fromEntries(targets.split("\n").map((l) => l.split(/:(.*)/s)).filter((a) => a[0]?.trim() && a[1]?.trim()).map((a) => [a[0].trim().toLowerCase().replace(/\W+/g, "_"), a[1].trim()])),
    email_config: p.email, execution_config: p.exec,
  });
  const num = (v: string) => (v === "" ? 0 : Number(v));
  return (
    <ActionForm action={updateProjectAction} hidden={{ projectId, patch }} className="space-y-6">
      <section className="grid gap-4 md:grid-cols-2">
        <Field label="Title"><Input value={p.title} onChange={(ev) => setP({ ...p, title: ev.target.value })} /></Field>
        <Field label="Priority"><Select value={p.priority} onChange={(ev) => setP({ ...p, priority: ev.target.value })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></Select></Field>
        <Field label="Objective" className="md:col-span-2"><Textarea rows={2} value={p.objective} onChange={(ev) => setP({ ...p, objective: ev.target.value })} /></Field>
        <Field label="Description" className="md:col-span-2"><Textarea rows={2} value={p.description} onChange={(ev) => setP({ ...p, description: ev.target.value })} /></Field>
        <Field label="Success criteria" className="md:col-span-2"><Input value={p.success_criteria} onChange={(ev) => setP({ ...p, success_criteria: ev.target.value })} /></Field>
        <Field label="Target criteria (one “field: value” per line)" className="md:col-span-2"><Textarea rows={6} value={targets} onChange={(ev) => setTargets(ev.target.value)} className="font-mono text-[12px]" /></Field>
      </section>
      <section>
        <h3 className="mb-3 text-[13px] font-semibold">Email</h3>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Account"><Select value={String(p.email.account_id ?? "")} onChange={(ev) => e("account_id", ev.target.value)}><option value="">None</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}</Select></Field>
          <Field label="Sender name"><Input value={String(p.email.sender_name ?? "")} onChange={(ev) => e("sender_name", ev.target.value)} /></Field>
          <Field label="Tone"><Input value={String(p.email.tone ?? "")} onChange={(ev) => e("tone", ev.target.value)} /></Field>
          <Field label="Target length"><Input value={String(p.email.target_length ?? "")} onChange={(ev) => e("target_length", ev.target.value)} /></Field>
          <Field label="Follow-up after (days)"><Input type="number" value={p.email.follow_up_days} onChange={(ev) => e("follow_up_days", num(ev.target.value))} /></Field>
          <Field label="Daily send limit"><Input type="number" max={50} value={p.email.daily_send_limit} onChange={(ev) => e("daily_send_limit", num(ev.target.value))} /></Field>
          <Field label="Historical search query" className="md:col-span-3"><Input value={String(p.email.historical_search_query ?? "")} onChange={(ev) => e("historical_search_query", ev.target.value)} /></Field>
          <Field label="Signature" className="md:col-span-3"><Textarea rows={3} value={String(p.email.signature ?? "")} onChange={(ev) => e("signature", ev.target.value)} /></Field>
        </div>
      </section>
      <section>
        <h3 className="mb-3 text-[13px] font-semibold">AI execution</h3>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Provider" hint="Changes apply to the next step; Atlas never switches providers automatically."><Select value={String(p.exec.provider)} onChange={(ev) => x("provider", ev.target.value)}>{providers.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</Select></Field>
          <Field label="Model"><Input value={String(p.exec.model ?? "")} placeholder="default" onChange={(ev) => x("model", ev.target.value)} /></Field>
          <Field label="Reasoning effort"><Select value={String(p.exec.reasoning_effort)} onChange={(ev) => x("reasoning_effort", ev.target.value)}><option>minimal</option><option>low</option><option>medium</option><option>high</option></Select></Field>
          <Field label="Mode"><Select value={String(p.exec.mode)} onChange={(ev) => x("mode", ev.target.value)}><option value="research_only">Research only</option><option value="research_and_drafts">Research and drafts</option><option value="research_with_approved_outreach">Research with approved outreach</option></Select></Field>
          <Field label="Max runtime (min)"><Input type="number" value={p.exec.max_runtime_minutes} onChange={(ev) => x("max_runtime_minutes", num(ev.target.value))} /></Field>
          <Field label="Candidates per step"><Input type="number" value={p.exec.max_candidates_per_step} onChange={(ev) => x("max_candidates_per_step", num(ev.target.value))} /></Field>
          <Field label="Max steps per run"><Input type="number" value={p.exec.max_steps_per_run} onChange={(ev) => x("max_steps_per_run", num(ev.target.value))} /></Field>
          <Field label="Stop after N qualified"><Input type="number" value={p.exec.max_qualified_total} onChange={(ev) => x("max_qualified_total", num(ev.target.value))} /></Field>
          <Field label="Token budget (0 = none)"><Input type="number" value={p.exec.token_budget} onChange={(ev) => x("token_budget", num(ev.target.value))} /></Field>
          <Field label="Spending budget (USD, API only)"><Input type="number" step="0.5" value={p.exec.budget_usd} onChange={(ev) => x("budget_usd", num(ev.target.value))} /></Field>
          <Field label="Retry limit"><Input type="number" value={p.exec.retry_limit} onChange={(ev) => x("retry_limit", num(ev.target.value))} /></Field>
        </div>
      </section>
      <Submit>Save settings</Submit>
    </ActionForm>
  );
}
