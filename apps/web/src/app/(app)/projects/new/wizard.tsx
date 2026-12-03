"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, Check, Upload } from "lucide-react";
import type { ProjectTemplate } from "@atlas/core/domain/templates";
import { createProjectAction } from "@/app/actions";
import { Button, Card, cn, Field, Input, Select, Textarea } from "@/components/ui";

type Doc = { id: string; title: string; filename: string; category: string; isDefaultResume: boolean; extraction: string | null };
type Usage = "context" | "required_attachment" | "optional_attachment" | "internal";
const STEPS = ["Basics", "Who to find", "Files & instructions", "Email & launch"];
const MAIN_TARGETS: [string, string, string][] = [
  ["target_roles", "Who are you looking for?", "e.g. professors, PhD students, startup founders"],
  ["institutions", "Where?", "e.g. Georgia Tech, MIT, any US university"],
  ["research_areas", "Topics", "e.g. robotics, machine learning"],
];
const MORE_TARGETS: [string, string][] = [
  ["target_industries", "Industries"], ["geographic_restrictions", "Location limits"], ["required_qualifications", "Must have"],
  ["preferred_qualifications", "Nice to have"], ["exclusion_criteria", "Skip anyone who…"], ["discovery_instructions", "Other instructions"],
];
const PERSONAL_FIELDS: [string, string][] = [
  ["academic_standing", "Your year / status"], ["background", "Your background"], ["accomplishments", "Things to highlight"],
  ["motivation", "Why you're doing this"], ["exclude", "Never mention"],
];
const USAGE: [string, string][] = [["", "Don't use"], ["required_attachment", "Attach to every email"], ["optional_attachment", "Attach if useful"], ["context", "AI can read it"], ["internal", "Keep private"]];
const DRAFT_KEY = "atlas:new-project-draft";

/** Collapsible "More options" block. */
function More({ children, label = "More options" }: { children: ReactNode; label?: string }) {
  return (
    <details className="group rounded-md border border-line">
      <summary className="cursor-pointer px-3 py-2 text-xs text-muted hover:text-fg">{label}</summary>
      <div className="space-y-3 border-t border-line p-3">{children}</div>
    </details>
  );
}

export function Wizard(props: {
  templates: ProjectTemplate[]; savedPrompts: { id: string; name: string; content: string }[]; documents: Doc[];
  accounts: { id: string; email: string; provider: string }[]; providers: Record<string, string>; openaiModels: string[];
  profile: { name: string; signature: string; facts: number; pending: number }; workerOnline: boolean;
}) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [docs, setDocs] = useState<Doc[]>(props.documents);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState(() => initial(props));
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));

  useEffect(() => {
    const saved = localStorage.getItem(DRAFT_KEY);
    if (saved) try { setF((x) => ({ ...x, ...JSON.parse(saved) })); } catch { /* ignore */ }
  }, []);
  useEffect(() => { localStorage.setItem(DRAFT_KEY, JSON.stringify(f)); }, [f]);

  const applyTemplate = (key: string) => {
    const t = props.templates.find((x) => x.key === key);
    if (!t) return set({ template: "custom" });
    const resume = docs.find((d) => d.isDefaultResume) ?? docs.find((d) => d.category === "resume");
    const { min_relevance, ...targets } = t.targets;
    set({
      template: key, title: f.title || t.title, description: t.description, type: t.type, objective: t.objective, success_criteria: t.successCriteria,
      targets, min_relevance: Number(min_relevance ?? f.min_relevance), master_prompt: t.masterPrompt, mode: t.executionMode === "research_only" ? "research_only" : "research_and_drafts",
      tone: String(t.emailConfig.tone ?? f.tone), target_length: String(t.emailConfig.target_length ?? f.target_length),
      follow_up_days: Number(t.emailConfig.follow_up_days ?? f.follow_up_days), daily_send_limit: Number(t.emailConfig.daily_send_limit ?? f.daily_send_limit),
      docUsage: resume && t.key === "undergrad_research" ? { ...f.docUsage, [resume.id]: "required_attachment" } : f.docUsage,
    });
  };

  const issues = useMemo(() => validate(f, props, docs), [f, props, docs]);
  const blocking = issues.filter((i) => i.level === "error");
  const canNext = step !== 0 || (f.title.trim() && f.objective.trim());

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const fd = new FormData();
    [...files].forEach((x) => fd.append("file", x));
    setBusy(true);
    const r = await fetch("/api/upload", { method: "POST", body: fd }).then((r) => r.json()).catch(() => ({ results: [] }));
    setBusy(false);
    const ok = (r.results ?? []).filter((x: { error?: string }) => !x.error);
    const errs = (r.results ?? []).filter((x: { error?: string }) => x.error).map((x: { name: string; error: string }) => `${x.name}: ${x.error}`);
    setError(errs.length ? errs.join("; ") : null);
    setDocs((d) => [...ok.map((x: { documentId: string; name: string }) => ({ id: x.documentId, title: x.name, filename: x.name, category: /resume|cv/i.test(x.name) ? "resume" : "other", isDefaultResume: false, extraction: "ok" })), ...d]);
  }

  async function submit(start: boolean) {
    setBusy(true);
    setError(null);
    const r = await createProjectAction({
      title: f.title, description: f.description, type: f.type, objective: f.objective, success_criteria: f.success_criteria, priority: f.priority as "normal",
      start_date: f.start_date || null, deadline: f.deadline || null,
      targets: Object.fromEntries(Object.entries({ ...f.targets, min_relevance: String(f.min_relevance) }).filter(([, v]) => String(v).trim())),
      personal_context: f.personal,
      master_prompt: f.master_prompt,
      documents: Object.entries(f.docUsage).filter(([, u]) => u).map(([documentId, usage]) => ({ documentId, usage: usage as Usage })),
      email_config: { account_id: f.account_id, sender_name: f.sender_name, signature: f.signature, tone: f.tone, target_length: f.target_length, follow_up_days: f.follow_up_days, daily_send_limit: f.daily_send_limit, approval_policy: "every_email", allowed_recipient_domains: f.allowed_domains, historical_search_query: f.history_query },
      execution_config: { provider: f.provider as "codex_local", model: f.model, reasoning_effort: f.reasoning as "medium", mode: f.mode as "research_and_drafts", max_runtime_minutes: f.max_runtime, max_candidates_per_step: f.per_step, max_qualified_total: f.max_qualified, max_steps_per_run: f.max_steps, token_budget: f.token_budget, budget_usd: f.budget_usd, retry_limit: 3 },
      start,
    });
    setBusy(false);
    if (r.error) return setError(r.error);
    localStorage.removeItem(DRAFT_KEY);
    router.push(`/projects/${r.id}`);
  }

  const templates = [...props.templates.map((t) => ({ key: t.key, name: t.name })), { key: "custom", name: "Start from scratch" }];

  return (
    <div className="mx-auto max-w-2xl">
      <ol className="mb-5 flex items-center gap-2 text-xs">
        {STEPS.map((s, i) => (
          <li key={s} className="flex flex-1 items-center gap-2">
            <button type="button" onClick={() => (i < step || canNext) && setStep(i)} className={cn("flex items-center gap-1.5 whitespace-nowrap", i === step ? "font-medium text-fg" : "text-muted")}>
              <span className={cn("grid size-5 place-items-center rounded-full border text-[10px]", i < step ? "border-accent bg-accent text-accent-fg" : i === step ? "border-accent text-accent" : "border-line")}>{i < step ? <Check size={11} /> : i + 1}</span>
              <span className="hidden sm:inline">{s}</span>
            </button>
            {i < STEPS.length - 1 && <span className="h-px flex-1 bg-line" />}
          </li>
        ))}
      </ol>

      <Card className="p-5">
        {step === 0 && (
          <div className="space-y-4">
            <div>
              <div className="mb-1.5 text-xs font-medium text-muted">What kind of project?</div>
              <div className="flex flex-wrap gap-2">
                {templates.map((t) => (
                  <button key={t.key} type="button" onClick={() => applyTemplate(t.key)} className={cn("rounded-md border px-3 py-1.5 text-xs", f.template === t.key ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:text-fg")}>{t.name}</button>
                ))}
              </div>
            </div>
            <Field label="Project name"><Input value={f.title} onChange={(e) => set({ title: e.target.value })} placeholder="e.g. Summer research 2027" /></Field>
            <Field label="Goal"><Textarea rows={2} value={f.objective} onChange={(e) => set({ objective: e.target.value })} placeholder="e.g. Land an undergrad research spot in robotics" /></Field>
            <More>
              <Field label="Description"><Textarea rows={2} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Field>
              <Field label="What counts as success?"><Input value={f.success_criteria} onChange={(e) => set({ success_criteria: e.target.value })} /></Field>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Priority"><Select value={f.priority} onChange={(e) => set({ priority: e.target.value })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></Select></Field>
                <Field label="Start"><Input type="date" value={f.start_date} onChange={(e) => set({ start_date: e.target.value })} /></Field>
                <Field label="Deadline"><Input type="date" value={f.deadline} onChange={(e) => set({ deadline: e.target.value })} /></Field>
              </div>
            </More>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            {MAIN_TARGETS.map(([k, l, ph]) => <Field key={k} label={l}><Input value={f.targets[k] ?? ""} placeholder={ph} onChange={(e) => set({ targets: { ...f.targets, [k]: e.target.value } })} /></Field>)}
            <More>
              {[...MORE_TARGETS, ...Object.keys(f.targets).filter((k) => !MAIN_TARGETS.some(([m]) => m === k) && !MORE_TARGETS.some(([m]) => m === k)).map((k) => [k, k.replace(/_/g, " ")] as [string, string])].map(([k, l]) => (
                <Field key={k} label={l}><Textarea rows={2} value={f.targets[k] ?? ""} onChange={(e) => set({ targets: { ...f.targets, [k]: e.target.value } })} /></Field>
              ))}
              <Field label="Only keep matches scoring at least (0-100)"><Input type="number" min={0} max={100} value={f.min_relevance} onChange={(e) => set({ min_relevance: Number(e.target.value) })} className="w-28" /></Field>
            </More>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div>
              <div className="mb-1.5 text-xs font-medium text-muted">Files</div>
              <div className="space-y-2">
                {docs.map((d) => (
                  <div key={d.id} className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2">
                    <span className="min-w-0 flex-1 truncate text-[13px]">{d.title}</span>
                    <Select className="w-48 shrink-0 grow-0 basis-48" value={f.docUsage[d.id] ?? ""} onChange={(e) => set({ docUsage: { ...f.docUsage, [d.id]: e.target.value } })}>
                      {USAGE.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </Select>
                  </div>
                ))}
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-line px-3 py-3 text-xs text-muted hover:text-fg">
                  <Upload size={13} /> {busy ? "Uploading…" : docs.length ? "Upload another file" : "Upload your résumé"}
                  <input type="file" multiple className="hidden" onChange={(e) => upload(e.target.files)} />
                </label>
              </div>
            </div>
            <Field label="Instructions for the AI" hint={f.template && f.template !== "custom" ? "Filled in from the template. Edit anything." : undefined}>
              <Textarea rows={10} className="font-mono text-[12px]" value={f.master_prompt} onChange={(e) => set({ master_prompt: e.target.value })} placeholder="Describe what the AI should do, step by step." />
            </Field>
            <More>
              <div className="flex flex-wrap gap-2">
                {props.savedPrompts.length > 0 && (
                  <Select className="w-56" defaultValue="" onChange={(e) => { const t = props.savedPrompts.find((p) => p.id === e.target.value); if (t && confirm(`Replace the instructions with “${t.name}”?`)) set({ master_prompt: t.content }); }}>
                    <option value="">Use saved instructions…</option>{props.savedPrompts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                )}
                <label className="inline-flex h-8 cursor-pointer items-center rounded-md border border-line px-3 text-xs text-muted hover:text-fg">
                  Import from file<input type="file" accept=".txt,.md" className="hidden" onChange={async (e) => { const file = e.target.files?.[0]; if (file) set({ master_prompt: await file.text() }); }} />
                </label>
              </div>
              <p className="text-xs text-muted">Your profile ({props.profile.facts} facts) is used automatically. Add anything specific to this project:</p>
              {PERSONAL_FIELDS.map(([k, l]) => <Field key={k} label={l}><Input value={f.personal[k] ?? ""} onChange={(e) => set({ personal: { ...f.personal, [k]: e.target.value } })} /></Field>)}
            </More>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <Field label="What should the AI do?">
              <Select value={f.mode} onChange={(e) => set({ mode: e.target.value })}>
                <option value="research_and_drafts">Find people and write emails for me to approve</option>
                <option value="research_only">Just find people</option>
              </Select>
            </Field>
            {f.mode !== "research_only" && (
              <Field label="Send from">
                <Select value={f.account_id} onChange={(e) => set({ account_id: e.target.value })}>
                  <option value="">{props.accounts.length ? "Don't save to my mailbox" : "No email connected yet"}</option>
                  {props.accounts.map((a) => <option key={a.id} value={a.id}>{a.email}</option>)}
                </Select>
              </Field>
            )}
            <div>
              <div className="mb-1.5 text-xs font-medium text-muted">AI</div>
              <div className="grid gap-2 sm:grid-cols-3">
                {([["codex_local", "ChatGPT (Codex)", "Your ChatGPT plan"], ["openai_api", "OpenAI API", "Paid per use"], ["simulated", "Test mode", "Fake data"]] as const)
                  .filter(([k]) => k !== "simulated" || props.providers.simulated !== "disabled").map(([k, n, d]) => (
                  <button key={k} type="button" onClick={() => set({ provider: k })} className={cn("rounded-md border p-3 text-left", f.provider === k ? "border-accent bg-accent-soft" : "border-line hover:border-muted/50")}>
                    <div className="text-[13px] font-medium">{n}</div>
                    <div className="text-[11px] text-muted">{d}{props.providers[k] === "connected" ? " · ready" : " · not set up"}</div>
                  </button>
                ))}
              </div>
            </div>
            {f.provider === "openai_api" && <Field label="Max spend for this project ($)"><Input type="number" min={0} step="0.5" value={f.budget_usd} onChange={(e) => set({ budget_usd: Number(e.target.value) })} className="w-32" /></Field>}
            <More label="Advanced">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Your name on emails"><Input value={f.sender_name} onChange={(e) => set({ sender_name: e.target.value })} /></Field>
                <Field label="Tone"><Input value={f.tone} onChange={(e) => set({ tone: e.target.value })} /></Field>
                <Field label="Email length"><Input value={f.target_length} onChange={(e) => set({ target_length: e.target.value })} /></Field>
                <Field label="Follow up after (days, 0 = never)"><Input type="number" min={0} value={f.follow_up_days} onChange={(e) => set({ follow_up_days: Number(e.target.value) })} /></Field>
                <Field label="Max emails per day"><Input type="number" min={0} max={50} value={f.daily_send_limit} onChange={(e) => set({ daily_send_limit: Number(e.target.value) })} /></Field>
                <Field label="Stop after finding"><Input type="number" min={1} value={f.max_qualified} onChange={(e) => set({ max_qualified: Number(e.target.value) })} /></Field>
                <Field label="Model (blank = default)"><Input value={f.model} list="models" onChange={(e) => set({ model: e.target.value })} /><datalist id="models">{props.openaiModels.map((m) => <option key={m} value={m} />)}</datalist></Field>
                <Field label="Thinking effort"><Select value={f.reasoning} onChange={(e) => set({ reasoning: e.target.value })}><option>minimal</option><option>low</option><option>medium</option><option>high</option></Select></Field>
                <Field label="Max minutes per run"><Input type="number" min={1} value={f.max_runtime} onChange={(e) => set({ max_runtime: Number(e.target.value) })} /></Field>
                <Field label="Max steps per run"><Input type="number" min={1} value={f.max_steps} onChange={(e) => set({ max_steps: Number(e.target.value) })} /></Field>
              </div>
              <Field label="Signature"><Textarea rows={3} value={f.signature} onChange={(e) => set({ signature: e.target.value })} /></Field>
              <Field label="Find past emails with (Gmail search)"><Input value={f.history_query} placeholder='e.g. subject:research in:sent' onChange={(e) => set({ history_query: e.target.value })} /></Field>
            </More>
            {issues.filter((i) => i.level !== "ok").length > 0 && (
              <ul className="space-y-1">
                {issues.filter((i) => i.level !== "ok").map((i) => <li key={i.text} className={cn("flex items-start gap-2 text-xs", i.level === "error" ? "text-err" : "text-warn")}><AlertTriangle size={13} className="mt-px shrink-0" />{i.text}</li>)}
              </ul>
            )}
          </div>
        )}

        {error && <p className="mt-4 text-xs text-err">{error}</p>}
        <div className="mt-6 flex items-center justify-between border-t border-line pt-4">
          <Button type="button" variant="ghost" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</Button>
          {step < STEPS.length - 1 ? (
            <Button type="button" variant="primary" disabled={!canNext} onClick={() => setStep(step + 1)}>Next</Button>
          ) : (
            <div className="flex gap-2">
              <Button type="button" disabled={busy || blocking.length > 0} onClick={() => submit(false)}>Save for later</Button>
              <Button type="button" variant="primary" disabled={busy || blocking.length > 0} onClick={() => submit(true)}>Create & start</Button>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

function initial(p: Parameters<typeof Wizard>[0]) {
  return {
    template: "", title: "", description: "", type: "custom", objective: "", success_criteria: "", priority: "normal", start_date: new Date().toISOString().slice(0, 10), deadline: "",
    targets: {} as Record<string, string>, min_relevance: 70, personal: {} as Record<string, string>, docUsage: {} as Record<string, string>, master_prompt: "",
    account_id: p.accounts[0]?.id ?? "", sender_name: p.profile.name, signature: p.profile.signature, tone: "warm, concise, professional", target_length: "150-220 words",
    follow_up_days: 12, daily_send_limit: 10, history_query: "", allowed_domains: "",
    provider: p.providers.codex_local === "connected" ? "codex_local" : p.providers.openai_api === "connected" ? "openai_api" : p.providers.simulated === "connected" ? "simulated" : "codex_local",
    model: "", reasoning: "medium", mode: "research_and_drafts", max_runtime: 60, per_step: 2, max_steps: 20, max_qualified: 25, token_budget: 0, budget_usd: 0,
  };
}

type Form = ReturnType<typeof initial>;
function validate(f: Form, p: Parameters<typeof Wizard>[0], docs: Doc[]) {
  const out: { level: "ok" | "warn" | "error"; text: string }[] = [];
  if (!f.title.trim()) out.push({ level: "error", text: "Add a project name (step 1)." });
  if (!f.objective.trim()) out.push({ level: "error", text: "Add a goal (step 1)." });
  if (f.provider === "openai_api" && !(f.budget_usd > 0)) out.push({ level: "error", text: "Set a max spend for the OpenAI API." });
  if (p.providers[f.provider] !== "connected") out.push({ level: "warn", text: "This AI isn't set up yet. The project will wait until you set it up in Integrations." });
  if (!p.workerOnline) out.push({ level: "warn", text: "The worker isn't running. Start it with `pnpm worker:dev`." });
  if (f.mode !== "research_only" && f.template === "undergrad_research" && !docs.some((d) => f.docUsage[d.id] === "required_attachment")) out.push({ level: "warn", text: "No résumé attached (step 3)." });
  return out;
}
