"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Download, Upload } from "lucide-react";
import { savePromptAction, savePromptTemplateAction, setProjectDocumentsAction, updateProjectAction } from "@/app/actions";
import { ActionForm, Submit } from "@/components/action-form";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";

function More({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="rounded-md border border-line">
      <summary className="cursor-pointer px-3 py-2 text-[13px] text-muted hover:text-fg">{title}</summary>
      <div className="border-t border-line p-3">{children}</div>
    </details>
  );
}

export function PromptEditor({ projectId, content, version }: { projectId: string; content: string; version: number }) {
  const [text, setText] = useState(content);
  const dirty = text !== content;
  return (
    <div className="space-y-3">
      <ActionForm action={savePromptAction} hidden={{ projectId }} className="space-y-2">
        <Textarea name="content" aria-label="Instructions for the AI" rows={18} value={text} onChange={(e) => setText(e.target.value)} className="font-mono text-[12px]" />
        <div className="flex flex-wrap items-center gap-2">
          <Submit disabled={!dirty}>Save</Submit>
          {dirty && <span className="text-xs text-warn">Unsaved changes</span>}
          <label className="ml-auto inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-muted hover:text-fg">
            <Upload size={12} /> Import<input type="file" accept=".txt,.md" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); }} />
          </label>
          <Button type="button" variant="ghost" onClick={() => {
            const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
            Object.assign(document.createElement("a"), { href: url, download: `instructions-v${version}.md` }).click();
            URL.revokeObjectURL(url);
          }}><Download size={12} /> Export</Button>
        </div>
      </ActionForm>
      <More title="Save as a template for new projects">
        <ActionForm action={savePromptTemplateAction} className="flex items-center gap-2" resetOnSuccess>
          <input type="hidden" name="content" value={text} />
          <Input name="name" placeholder="Template name" className="max-w-sm" required />
          <Submit variant="secondary">Save template</Submit>
        </ActionForm>
      </More>
    </div>
  );
}

type Doc = { id: string; title: string; filename: string; category: string };
export function ProjectFiles({ projectId, docs, assigned }: { projectId: string; docs: Doc[]; assigned: Record<string, string> }) {
  const [usage, setUsage] = useState(assigned);
  const payload = JSON.stringify(Object.entries(usage).filter(([, u]) => u).map(([documentId, u]) => ({ documentId, usage: u })));
  if (!docs.length) return <p className="text-xs text-muted">No files yet. Add them in <Link href="/files" className="underline">Files</Link>.</p>;
  return (
    <ActionForm action={setProjectDocumentsAction} hidden={{ projectId, docs: payload }} className="space-y-2">
      {docs.map((d) => (
        <div key={d.id} className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2">
          <div className="min-w-0 flex-1 truncate text-[13px]">{d.title}</div>
          <Select aria-label={`How this project uses ${d.title}`} className="w-52 shrink-0 grow-0 basis-52" value={usage[d.id] ?? ""} onChange={(e) => setUsage({ ...usage, [d.id]: e.target.value })}>
            <option value="">Don't use</option><option value="required_attachment">Attach to every email</option>
            <option value="context">AI can read it</option><option value="internal">Keep private</option>
          </Select>
        </div>
      ))}
      <Submit>Save</Submit>
    </ActionForm>
  );
}

type Cfg = Record<string, string | number>;
export function ProjectSettings({ projectId, project, accounts, providers, atlasWebSearch }: {
  projectId: string; project: { workflow: string; title: string; description: string; objective: string; success_criteria: string; priority: string; targets: Record<string, string>; email: Cfg; exec: Cfg };
  accounts: { id: string; email: string; provider: string }[]; providers: { id: string; label: string }[]; atlasWebSearch: boolean;
}) {
  const [p, setP] = useState(project);
  const [autoSend] = useState((project.email as Record<string, unknown>).auto_send === true);
  const [targets, setTargets] = useState(Object.entries(project.targets).map(([k, v]) => `${k}: ${v}`).join("\n"));
  const e = (k: string, v: string | number) => setP({ ...p, email: { ...p.email, [k]: v } });
  const outreach = project.workflow === "outreach";
  const x = (k: string, v: string | number) => setP({ ...p, exec: { ...p.exec, [k]: v } });
  const patch = JSON.stringify({
    title: p.title, description: p.description, objective: p.objective, success_criteria: p.success_criteria, priority: p.priority,
    targets: Object.fromEntries(targets.split("\n").map((l) => l.split(/:(.*)/s)).filter((a) => a[0]?.trim() && a[1]?.trim()).map((a) => [a[0].trim().toLowerCase().replace(/\W+/g, "_"), a[1].trim()])),
    email_config: { ...p.email, auto_send: autoSend }, execution_config: p.exec,
  });
  const num = (v: string) => (v === "" ? 0 : Number(v));
  return (
    <ActionForm action={updateProjectAction} hidden={{ projectId, patch }} className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Project name"><Input value={p.title} onChange={(ev) => setP({ ...p, title: ev.target.value })} /></Field>
        <Field label="AI" hint={p.exec.provider === "atlas" && !atlasWebSearch ? "Atlas's own models can't search the web yet, so this project's research will stop with a message. Writing works. Nothing switches to another AI by itself." : undefined}>
          {/* A model name belongs to one AI, so switching clears it (the new AI's default runs, and the run shows which). */}
          <Select value={String(p.exec.provider)} onChange={(ev) => setP({ ...p, exec: { ...p.exec, provider: ev.target.value, model: "" } })}>{providers.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</Select>
        </Field>
        <Field label="Goal" className="md:col-span-2"><Textarea rows={2} value={p.objective} onChange={(ev) => setP({ ...p, objective: ev.target.value })} /></Field>
        <Field label={`${outreach ? "Who to find" : "What to look for"} (one “field: value” per line)`} className="md:col-span-2"><Textarea rows={4} value={targets} onChange={(ev) => setTargets(ev.target.value)} className="font-mono text-[12px]" /></Field>
        {outreach && <><Field label="Send from">
          <Select value={String(p.email.account_id ?? "")} onChange={(ev) => e("account_id", ev.target.value)}><option value="">Not set</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}</Select>
        </Field>
        <Field label="What should it do?">
          <Select value={String(p.exec.mode)} onChange={(ev) => x("mode", ev.target.value)}>
            <option value="research_and_drafts">Find people and write emails</option><option value="research_only">Just find people</option>
            <option value="research_with_approved_outreach">Find, write, and send after I approve</option>
          </Select>
        </Field>
        {autoSend && <p className="rounded-md border border-line p-3 text-[13px] text-muted md:col-span-2">
          <span className="font-medium text-fg">“Send without asking” is paused.</span> Every email waits for you to read it and press Send.
        </p>}</>}
      </div>

      {outreach && <More title="Email details">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="What the emails are for">
            <Select value={String(p.email.purpose ?? "")} onChange={(ev) => e("purpose", ev.target.value)}>
              <option value="">As my request says</option><option value="research_position">Getting involved in their research</option><option value="discussion">Discussing their work</option>
              <option value="job">A job or internship</option><option value="networking">Advice or a short chat</option><option value="other">Something else (as I asked)</option>
            </Select>
          </Field>
          <Field label="Writing to"><Input value={String(p.email.audience ?? "")} placeholder="e.g. robotics professors" onChange={(ev) => e("audience", ev.target.value)} /></Field>
          <Field label="You and them">
            <Select value={String(p.email.relationship ?? "")} onChange={(ev) => e("relationship", ev.target.value)}>
              <option value="">Not said (first contact)</option><option value="first_contact">First contact</option><option value="met_before">We've met</option>
              <option value="referred">Someone referred me</option><option value="existing">We already know each other</option>
            </Select>
          </Field>
          <Field label="Hoping for" className="md:col-span-2"><Input value={String(p.email.desired_result ?? "")} placeholder="e.g. a spot in the lab this summer" onChange={(ev) => e("desired_result", ev.target.value)} /></Field>
          <Field label="If not, ask for" hint="A softer ask the email offers if the main one isn't possible. Leave empty for none."><Input value={String(p.email.soft_ask ?? "")} placeholder="e.g. advice on how to prepare" onChange={(ev) => e("soft_ask", ev.target.value)} /></Field>
          <Field label="Your name"><Input value={String(p.email.sender_name ?? "")} onChange={(ev) => e("sender_name", ev.target.value)} /></Field>
          <Field label="Tone"><Input value={String(p.email.tone ?? "")} onChange={(ev) => e("tone", ev.target.value)} /></Field>
          <Field label="Length"><Input value={String(p.email.target_length ?? "")} onChange={(ev) => e("target_length", ev.target.value)} /></Field>
          <Field label="Follow up after (days, 0 = never)" hint="One short note in the same thread, only if they haven't answered. Never after a bounce, a no or an opt-out; it waits while they're away. You approve it like any email."><Input type="number" min={0} value={p.email.follow_up_days} onChange={(ev) => e("follow_up_days", num(ev.target.value))} /></Field>
          <Field label="Max emails per day"><Input type="number" max={50} value={p.email.daily_send_limit} onChange={(ev) => e("daily_send_limit", num(ev.target.value))} /></Field>
          <Field label="Gmail search for past emails"><Input value={String(p.email.historical_search_query ?? "")} onChange={(ev) => e("historical_search_query", ev.target.value)} /></Field>
          <Field label="Signature" className="md:col-span-3"><Textarea rows={3} value={String(p.email.signature ?? "")} onChange={(ev) => e("signature", ev.target.value)} /></Field>
        </div>
      </More>}

      <More title="Advanced">
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Description" className="md:col-span-3"><Textarea rows={2} value={p.description} onChange={(ev) => setP({ ...p, description: ev.target.value })} /></Field>
          <Field label="Done when" className="md:col-span-2"><Input value={p.success_criteria} onChange={(ev) => setP({ ...p, success_criteria: ev.target.value })} /></Field>
          <Field label="Priority"><Select value={p.priority} onChange={(ev) => setP({ ...p, priority: ev.target.value })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></Select></Field>
          <Field label="Model"><Input value={String(p.exec.model ?? "")} placeholder="default" onChange={(ev) => x("model", ev.target.value)} /></Field>
          <Field label="Effort"><Select value={String(p.exec.reasoning_effort)} onChange={(ev) => x("reasoning_effort", ev.target.value)}><option>minimal</option><option>low</option><option>medium</option><option>high</option></Select></Field>
          <Field label={outreach ? (p.exec.mode === "research_only" ? "Stop after N people" : "How many emails to write") : "Stop after N verified results"}><Input type="number" value={p.exec.max_qualified_total} onChange={(ev) => x("max_qualified_total", num(ev.target.value))} /></Field>
          <Field label="Max minutes per run"><Input type="number" value={p.exec.max_runtime_minutes} onChange={(ev) => x("max_runtime_minutes", num(ev.target.value))} /></Field>
          <Field label={outreach ? "People checked per step" : "Results per step"}><Input type="number" value={p.exec.max_candidates_per_step} onChange={(ev) => x("max_candidates_per_step", num(ev.target.value))} /></Field>
          <Field label="Max steps per run"><Input type="number" value={p.exec.max_steps_per_run} onChange={(ev) => x("max_steps_per_run", num(ev.target.value))} /></Field>
          <Field label="Token limit (0 = none)"><Input type="number" value={p.exec.token_budget} onChange={(ev) => x("token_budget", num(ev.target.value))} /></Field>
          {p.exec.provider === "openai_api" && <Field label="Max spend, USD (OpenAI API)"><Input type="number" step="0.5" value={p.exec.budget_usd} onChange={(ev) => x("budget_usd", num(ev.target.value))} /></Field>}
          <Field label="Retries"><Input type="number" value={p.exec.retry_limit} onChange={(ev) => x("retry_limit", num(ev.target.value))} /></Field>
        </div>
      </More>
      <Submit>Save</Submit>
    </ActionForm>
  );
}
