"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Upload } from "lucide-react";
import type { ProjectTemplate } from "@atlas/core/domain/templates";
import { createProjectAction } from "@/app/actions";
import { Button, Card, cn, Field, Input, Select, Textarea } from "@/components/ui";

type Doc = { id: string; title: string; filename: string; category: string; isDefaultResume: boolean };
type Usage = "context" | "required_attachment" | "optional_attachment" | "internal";
type Props = {
  templates: ProjectTemplate[]; savedPrompts: { id: string; name: string; content: string }[]; documents: Doc[];
  accounts: { id: string; email: string }[]; providers: Record<string, string>; openaiModels: string[];
  profile: { name: string; signature: string; facts: number }; workerOnline: boolean;
};

type Workflow = "outreach" | "research" | "opportunities";
const WORKFLOWS: [Workflow, string, string][] = [
  ["research", "Research", "Collect findings, each with a source Atlas checks"],
  ["opportunities", "Opportunities", "Find open postings with deadlines and links"],
  ["outreach", "Outreach", "Find people and draft emails for you to approve"],
];
const TARGETS: Record<Workflow, { title: string; fields: [string, string, string][] }> = {
  outreach: { title: "Who to find", fields: [
    ["target_roles", "Who", "e.g. professors and PhD students"],
    ["institutions", "Where", "e.g. MIT, any US university"],
    ["research_areas", "Topics", "e.g. robotics, machine learning"],
  ] },
  research: { title: "What to research", fields: [
    ["topics", "Topics or questions", "e.g. battery recycling methods"],
    ["preferred_sources", "Prefer sources like", "e.g. peer-reviewed papers, government data"],
    ["exclusion_criteria", "Leave out", "e.g. anything before 2020"],
  ] },
  opportunities: { title: "What to find", fields: [
    ["opportunity_types", "Kind of opportunity", "e.g. summer internships, fellowships"],
    ["fields", "Field", "e.g. machine learning"],
    ["locations", "Where", "e.g. US or remote"],
  ] },
};
const MORE_TARGETS: [string, string][] = [
  ["required_qualifications", "Must have"], ["preferred_qualifications", "Nice to have"], ["exclusion_criteria", "Skip anyone who…"],
  ["geographic_restrictions", "Location limits"], ["target_industries", "Industries"], ["discovery_instructions", "Other search instructions"],
];
const PERSONAL: [string, string][] = [["academic_standing", "Your year / status"], ["background", "Your background"], ["accomplishments", "Things to highlight"], ["exclude", "Never mention"]];
const USAGE: [string, string][] = [["required_attachment", "Attach to every email"], ["optional_attachment", "Attach if useful"], ["context", "AI reads it, no attachment"]];
const AIS = [["codex_local", "ChatGPT (Codex)", "Uses your ChatGPT plan"], ["openai_api", "OpenAI API", "Paid per use, needs a budget"], ["simulated", "Test mode", "Fictional data"]] as const;
const DRAFT_KEY = "atlas:new-project";

function Section({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line px-5 py-4 first:border-t-0">
      <h2 className="mb-3 flex items-center gap-2 text-[13px] font-semibold"><span className="grid size-5 place-items-center rounded-full bg-accent-soft text-[10px] text-accent">{n}</span>{title}</h2>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

/** One page, seven required things, everything else folded into "Advanced" with sensible defaults. */
export function ProjectForm(props: Props) {
  const router = useRouter();
  const [docs, setDocs] = useState<Doc[]>(props.documents);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState(() => initial(props));
  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }));

  useEffect(() => {
    const saved = localStorage.getItem(DRAFT_KEY);
    if (saved) try { const v = JSON.parse(saved); setF((x) => ({ ...x, ...v, account_id: props.accounts.some((a) => a.id === v.account_id) ? v.account_id : x.account_id })); } catch { /* ignore */ }
  }, [props.accounts]);
  useEffect(() => { localStorage.setItem(DRAFT_KEY, JSON.stringify(f)); }, [f]);

  const applyTemplate = (key: string) => {
    const t = props.templates.find((x) => x.key === key);
    if (!t) return;
    const resume = docs.find((d) => d.isDefaultResume) ?? docs.find((d) => d.category === "resume");
    const { min_relevance, ...targets } = t.targets;
    set({
      template: key, workflow: t.workflow, title: f.title || t.title, type: t.type, objective: t.objective, success_criteria: t.successCriteria,
      targets: Object.fromEntries(Object.entries(targets).map(([k, v]) => [k, String(v)])), min_relevance: Number(min_relevance ?? f.min_relevance), master_prompt: t.masterPrompt,
      mode: t.executionMode === "research_only" ? "research_only" : "research_and_drafts",
      tone: String(t.emailConfig.tone ?? f.tone), target_length: String(t.emailConfig.target_length ?? f.target_length),
      follow_up_days: Number(t.emailConfig.follow_up_days ?? f.follow_up_days), daily_send_limit: Number(t.emailConfig.daily_send_limit ?? f.daily_send_limit),
      docUsage: resume && key === "undergrad_research" ? { ...f.docUsage, [resume.id]: "required_attachment" } : f.docUsage,
    });
  };

  const outreach = f.workflow === "outreach";
  const drafts = outreach && f.mode !== "research_only";
  const issues = useMemo(() => validate(f, props, drafts), [f, props, drafts]);
  const blocking = issues.filter((i) => i.level === "error");

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const fd = new FormData();
    [...files].forEach((x) => fd.append("file", x));
    setBusy(true);
    const r = await fetch("/api/upload", { method: "POST", body: fd }).then((x) => x.json()).catch(() => ({ results: [] }));
    setBusy(false);
    const ok = (r.results ?? []).filter((x: { error?: string }) => !x.error) as { documentId: string; name: string }[];
    const errs = (r.results ?? []).filter((x: { error?: string }) => x.error).map((x: { name: string; error: string }) => `${x.name}: ${x.error}`);
    setError(errs.length ? errs.join("; ") : null);
    setDocs((d) => [...ok.map((x) => ({ id: x.documentId, title: x.name, filename: x.name, category: /resume|cv/i.test(x.name) ? "resume" : "other", isDefaultResume: false })), ...d]);
    set({ docUsage: { ...f.docUsage, ...Object.fromEntries(ok.map((x) => [x.documentId, /resume|cv/i.test(x.name) ? "required_attachment" : "context"])) } });
  }

  async function submit(start: boolean) {
    setBusy(true);
    setError(null);
    const r = await createProjectAction({
      workflow: f.workflow, title: f.title, description: f.description, type: f.type, objective: f.objective, success_criteria: f.success_criteria, priority: f.priority as "normal",
      start_date: f.start_date || null, deadline: f.deadline || null,
      targets: Object.fromEntries(Object.entries({ ...f.targets, ...(outreach ? { min_relevance: String(f.min_relevance) } : {}) })
        .filter(([k, v]) => String(v).trim() && (outreach || TARGETS[f.workflow].fields.some(([x]) => x === k)))),
      personal_context: f.personal,
      master_prompt: f.master_prompt,
      documents: Object.entries(f.docUsage).filter(([id, u]) => u && docs.some((d) => d.id === id))
        .map(([documentId, usage]) => ({ documentId, usage: (outreach ? usage : "context") as Usage })),
      email_config: {
        account_id: drafts ? f.account_id : "", sender_name: f.sender_name, signature: f.signature, tone: f.tone, target_length: f.target_length, follow_up_days: f.follow_up_days,
        daily_send_limit: f.daily_send_limit, approval_policy: "every_email", allowed_recipient_domains: f.allowed_domains, historical_search_query: f.history_query,
      },
      execution_config: {
        provider: f.provider as "codex_local", model: f.model, reasoning_effort: f.reasoning as "medium", mode: f.mode as "research_and_drafts", max_runtime_minutes: f.max_runtime,
        max_candidates_per_step: outreach ? 2 : 5, max_qualified_total: f.max_qualified, max_steps_per_run: f.max_steps, token_budget: 0, budget_usd: f.budget_usd, retry_limit: 3,
      },
      start,
    });
    setBusy(false);
    if (r.error) return setError(r.error);
    localStorage.removeItem(DRAFT_KEY);
    router.push(`/projects/${r.id}`);
  }

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-3 grid gap-2 sm:grid-cols-3">
        {WORKFLOWS.map(([k, n, d]) => (
          <button key={k} type="button" onClick={() => set({ workflow: k, template: "" })} className={cn("rounded-md border p-2.5 text-left", f.workflow === k ? "border-accent bg-accent-soft" : "border-line hover:border-muted/50")}>
            <div className="text-[13px] font-medium">{n}</div>
            <div className="text-[11px] text-muted">{d}</div>
          </button>
        ))}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted">Start from:</span>
        {props.templates.filter((t) => t.workflow === f.workflow).map((t) => (
          <button key={t.key} type="button" onClick={() => applyTemplate(t.key)} className={cn("rounded-md border px-2.5 py-1", f.template === t.key ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:text-fg")}>{t.name}</button>
        ))}
      </div>
      <Card>
        <Section n={1} title="Project">
          <Field label="Title"><Input value={f.title} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Summer research 2027" /></Field>
          <Field label="Objective"><Textarea rows={2} value={f.objective} onChange={(e) => set({ objective: e.target.value })} placeholder="e.g. Join an AI research lab as an undergrad this summer" /></Field>
        </Section>

        <Section n={2} title={TARGETS[f.workflow].title}>
          <div className="grid gap-3 sm:grid-cols-3">
            {TARGETS[f.workflow].fields.map(([k, l, ph]) => <Field key={k} label={l}><Input value={f.targets[k] ?? ""} placeholder={ph} onChange={(e) => set({ targets: { ...f.targets, [k]: e.target.value } })} /></Field>)}
          </div>
        </Section>

        <Section n={3} title="Master prompt">
          <Textarea rows={8} className="font-mono text-[12px]" value={f.master_prompt} onChange={(e) => set({ master_prompt: e.target.value })} placeholder={outreach ? "What should the AI do, and how should the emails read?" : "What should the AI look for, and what counts as a good result?"} />
          <div className="flex flex-wrap gap-2">
            {props.savedPrompts.length > 0 && (
              <Select className="w-56" defaultValue="" onChange={(e) => { const t = props.savedPrompts.find((p) => p.id === e.target.value); if (t && confirm(`Replace the prompt with “${t.name}”?`)) set({ master_prompt: t.content }); }}>
                <option value="">Use a saved prompt…</option>{props.savedPrompts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            )}
            <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-line px-3 text-xs text-muted hover:text-fg">
              Import .txt / .md<input type="file" accept=".txt,.md" className="hidden" onChange={async (e) => { const file = e.target.files?.[0]; if (file) set({ master_prompt: await file.text() }); }} />
            </label>
          </div>
        </Section>

        <Section n={4} title={outreach ? "Documents" : "Documents (optional)"}>
          <div className="space-y-2">
            {docs.map((d) => {
              const on = !!f.docUsage[d.id];
              return (
                <div key={d.id} className={cn("flex flex-wrap items-center gap-3 rounded-md border px-3 py-2", on ? "border-accent/60" : "border-line")}>
                  <label className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
                    <input type="checkbox" checked={on} onChange={(e) => set({ docUsage: { ...f.docUsage, [d.id]: e.target.checked ? (d.category === "resume" ? "required_attachment" : "context") : "" } })} />
                    <span className="truncate">{d.title}</span>
                  </label>
                  {on && outreach && (
                    <Select className="w-52 shrink-0" value={f.docUsage[d.id]} onChange={(e) => set({ docUsage: { ...f.docUsage, [d.id]: e.target.value } })}>
                      {USAGE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </Select>
                  )}
                </div>
              );
            })}
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-line px-3 py-2.5 text-xs text-muted hover:text-fg">
              <Upload size={13} /> {busy ? "Uploading…" : docs.length ? "Upload another file" : outreach ? "Upload your résumé (PDF)" : "Upload a file for the AI to read"}
              <input type="file" multiple className="hidden" onChange={(e) => upload(e.target.files)} />
            </label>
            <p className="text-xs text-muted">Files stay private. Only the ones you tick are used for this project{outreach ? "" : ", as background for the AI"}.</p>
          </div>
        </Section>

        <Section n={5} title={outreach ? "AI and email" : "AI"}>
          <div className="grid gap-2 sm:grid-cols-3">
            {AIS.filter(([k]) => k !== "simulated" || props.providers.simulated !== "disabled").map(([k, n, d]) => (
              <button key={k} type="button" onClick={() => set({ provider: k })} className={cn("rounded-md border p-2.5 text-left", f.provider === k ? "border-accent bg-accent-soft" : "border-line hover:border-muted/50")}>
                <div className="text-[13px] font-medium">{n}</div>
                <div className="text-[11px] text-muted">{d} · {props.providers[k] === "connected" ? "ready" : "not set up"}</div>
              </button>
            ))}
          </div>
          {f.provider === "openai_api" && <Field label="Max spend for this project (USD)"><Input type="number" min={0} step="0.5" value={f.budget_usd} onChange={(e) => set({ budget_usd: Number(e.target.value) })} className="w-32" /></Field>}
          {drafts && (
            <Field label="Email account">
              {props.accounts.length ? (
                <Select value={f.account_id} onChange={(e) => set({ account_id: e.target.value })}>
                  {props.accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}
                </Select>
              ) : <div className="text-xs text-muted">No mailbox connected. <Link href="/integrations" className="text-accent underline">Connect Gmail</Link>, then come back. Your entries are kept.</div>}
            </Field>
          )}
        </Section>

        <details className="border-t border-line">
          <summary className="cursor-pointer px-5 py-3 text-xs text-muted hover:text-fg">Advanced (defaults are fine)</summary>
          <div className="space-y-3 px-5 pb-5">
            {outreach && (
              <Field label="What should the AI do?">
                <Select value={f.mode} onChange={(e) => set({ mode: e.target.value })}>
                  <option value="research_and_drafts">Find people and write emails for me to approve</option>
                  <option value="research_only">Only find people (no emails)</option>
                </Select>
              </Field>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              {outreach && MORE_TARGETS.map(([k, l]) => <Field key={k} label={l}><Input value={f.targets[k] ?? ""} onChange={(e) => set({ targets: { ...f.targets, [k]: e.target.value } })} /></Field>)}
              {outreach && <Field label="Minimum match score (0-100)"><Input type="number" min={0} max={100} value={f.min_relevance} onChange={(e) => set({ min_relevance: Number(e.target.value) })} /></Field>}
              <Field label={outreach ? "Stop after finding" : "Stop after this many verified results"}><Input type="number" min={1} value={f.max_qualified} onChange={(e) => set({ max_qualified: Number(e.target.value) })} /></Field>
            </div>
            <p className="pt-1 text-xs text-muted">About you, for this project (your confirmed profile, {props.profile.facts} facts, is always used):</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {PERSONAL.map(([k, l]) => <Field key={k} label={l}><Input value={f.personal[k] ?? ""} onChange={(e) => set({ personal: { ...f.personal, [k]: e.target.value } })} /></Field>)}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {outreach && <>
                <Field label="Your name on emails"><Input value={f.sender_name} onChange={(e) => set({ sender_name: e.target.value })} /></Field>
                <Field label="Tone"><Input value={f.tone} onChange={(e) => set({ tone: e.target.value })} /></Field>
                <Field label="Email length"><Input value={f.target_length} onChange={(e) => set({ target_length: e.target.value })} /></Field>
                <Field label="Follow up after (days, 0 = never)"><Input type="number" min={0} value={f.follow_up_days} onChange={(e) => set({ follow_up_days: Number(e.target.value) })} /></Field>
                <Field label="Max emails sent per day"><Input type="number" min={0} max={50} value={f.daily_send_limit} onChange={(e) => set({ daily_send_limit: Number(e.target.value) })} /></Field>
                <Field label="Only email these domains (comma separated, blank = any)"><Input value={f.allowed_domains} placeholder="e.g. gatech.edu, mit.edu" onChange={(e) => set({ allowed_domains: e.target.value })} /></Field>
                <Field label="Find past emails with (Gmail search)"><Input value={f.history_query} placeholder="e.g. subject:research in:sent" onChange={(e) => set({ history_query: e.target.value })} /></Field>
              </>}
              <Field label="Model (blank = default)"><Input value={f.model} list="models" onChange={(e) => set({ model: e.target.value })} /><datalist id="models">{props.openaiModels.map((m) => <option key={m} value={m} />)}</datalist></Field>
              <Field label="Thinking effort"><Select value={f.reasoning} onChange={(e) => set({ reasoning: e.target.value })}><option>minimal</option><option>low</option><option>medium</option><option>high</option></Select></Field>
              <Field label="Max minutes per run"><Input type="number" min={1} value={f.max_runtime} onChange={(e) => set({ max_runtime: Number(e.target.value) })} /></Field>
              <Field label="Max steps per run"><Input type="number" min={1} value={f.max_steps} onChange={(e) => set({ max_steps: Number(e.target.value) })} /></Field>
              <Field label="Deadline"><Input type="date" value={f.deadline} onChange={(e) => set({ deadline: e.target.value })} /></Field>
            </div>
            {outreach && <Field label="Signature"><Textarea rows={3} value={f.signature} onChange={(e) => set({ signature: e.target.value })} /></Field>}
            <Field label="Notes"><Textarea rows={2} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Field>
          </div>
        </details>

        <div className="space-y-3 border-t border-line px-5 py-4">
          {issues.length > 0 && (
            <ul className="space-y-1">
              {issues.map((i) => <li key={i.text} className={cn("flex items-start gap-2 text-xs", i.level === "error" ? "text-err" : "text-warn")}><AlertTriangle size={13} className="mt-px shrink-0" />{i.text}</li>)}
            </ul>
          )}
          {error && <p className="text-xs text-err">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" disabled={busy || blocking.length > 0} onClick={() => submit(false)}>Save without starting</Button>
            <Button type="button" variant="primary" disabled={busy || blocking.length > 0} onClick={() => submit(true)}>Create and start</Button>
          </div>
        </div>
      </Card>
    </div>
  );
}

function initial(p: Props) {
  return {
    template: "", workflow: "research" as Workflow, title: "", description: "", type: "custom", objective: "", success_criteria: "", priority: "normal", start_date: new Date().toISOString().slice(0, 10), deadline: "",
    targets: {} as Record<string, string>, min_relevance: 70, personal: {} as Record<string, string>,
    docUsage: Object.fromEntries(p.documents.filter((d) => d.isDefaultResume).map((d) => [d.id, "required_attachment"])) as Record<string, string>,
    master_prompt: "", account_id: p.accounts[0]?.id ?? "", sender_name: p.profile.name, signature: p.profile.signature, tone: "warm, concise, professional", target_length: "150-220 words",
    follow_up_days: 12, daily_send_limit: 10, history_query: "", allowed_domains: "",
    provider: p.providers.codex_local === "connected" ? "codex_local" : p.providers.openai_api === "connected" ? "openai_api" : p.providers.simulated === "connected" ? "simulated" : "codex_local",
    model: "", reasoning: "medium", mode: "research_and_drafts", max_runtime: 60, max_steps: 20, max_qualified: 25, budget_usd: 0,
  };
}

type Form = ReturnType<typeof initial>;
/** Errors block creation; warnings don't (the project waits until the missing piece is set up). */
function validate(f: Form, p: Props, drafts: boolean) {
  const out: { level: "warn" | "error"; text: string }[] = [];
  if (!f.title.trim()) out.push({ level: "error", text: "Add a title." });
  if (!f.objective.trim()) out.push({ level: "error", text: "Add an objective." });
  const t = TARGETS[f.workflow];
  if (!t.fields.some(([k]) => f.targets[k]?.trim())) out.push({ level: "error", text: `${t.title}: fill in at least one of ${t.fields.map(([, l]) => l).join(", ")}.` });
  if (!f.master_prompt.trim()) out.push({ level: "error", text: "Add a master prompt." });
  if (drafts && !Object.values(f.docUsage).some(Boolean)) out.push({ level: "error", text: "Pick at least one document (usually your résumé)." });
  if (drafts && !p.accounts.some((a) => a.id === f.account_id)) out.push({ level: "error", text: "Connect and pick an email account." });
  if (f.provider === "openai_api" && !(f.budget_usd > 0)) out.push({ level: "error", text: "Set a max spend for the OpenAI API." });
  if (p.providers[f.provider] !== "connected") out.push({ level: "warn", text: "This AI isn't ready yet. The project will wait until it's connected in Integrations." });
  if (!p.workerOnline) out.push({ level: "warn", text: "The worker isn't running, so research starts when it does (./atlas start)." });
  return out;
}
