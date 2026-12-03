"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Check, Plus, Upload, X } from "lucide-react";
import type { ProjectTemplate } from "@atlas/core/domain/templates";
import { createProjectAction } from "@/app/actions";
import { Badge, Button, Card, cn, Field, Input, Notice, Select, Textarea } from "@/components/ui";

type Doc = { id: string; title: string; filename: string; category: string; isDefaultResume: boolean; extraction: string | null };
type Usage = "context" | "required_attachment" | "optional_attachment" | "internal";
const STEPS = ["Details", "Targets", "Personal context", "Documents", "Master prompt", "Email", "AI execution", "Review & launch"];
const TARGET_FIELDS: [string, string][] = [
  ["institutions", "Target institutions / organizations"], ["target_industries", "Target industries"], ["target_roles", "Target roles"], ["research_areas", "Research areas"],
  ["geographic_restrictions", "Geographic restrictions"], ["required_qualifications", "Required qualifications"], ["preferred_qualifications", "Preferred qualifications"],
  ["exclusion_criteria", "Exclusion criteria"], ["discovery_instructions", "Additional discovery instructions"],
];
const PERSONAL_FIELDS: [string, string][] = [
  ["academic_standing", "Current academic standing"], ["background", "Professional / technical background"], ["career_interests", "Career interests"],
  ["accomplishments", "Relevant accomplishments to emphasize"], ["motivation", "Personal motivation for this project"], ["exclude", "Never mention (kept out of all prompts)"],
];
const DRAFT_KEY = "atlas:new-project-draft";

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

  useEffect(() => { // autosave
    const saved = typeof window !== "undefined" ? localStorage.getItem(DRAFT_KEY) : null;
    if (saved) try { setF((x) => ({ ...x, ...JSON.parse(saved) })); } catch { /* ignore */ }
  }, []);
  useEffect(() => { localStorage.setItem(DRAFT_KEY, JSON.stringify(f)); }, [f]);

  const applyTemplate = (key: string) => {
    const t = props.templates.find((x) => x.key === key);
    if (!t) return set({ template: "custom" });
    const resume = docs.find((d) => d.isDefaultResume || d.category === "resume");
    set({
      template: key, title: t.title, description: t.description, type: t.type, objective: t.objective, success_criteria: t.successCriteria,
      targets: { ...t.targets }, master_prompt: t.masterPrompt, mode: t.executionMode,
      tone: String(t.emailConfig.tone ?? f.tone), target_length: String(t.emailConfig.target_length ?? f.target_length),
      follow_up_days: Number(t.emailConfig.follow_up_days ?? f.follow_up_days), daily_send_limit: Number(t.emailConfig.daily_send_limit ?? f.daily_send_limit),
      docUsage: resume && t.key === "undergrad_research" ? { ...f.docUsage, [resume.id]: "required_attachment" } : f.docUsage,
    });
  };

  const issues = useMemo(() => validate(f, props, docs), [f, props, docs]);
  const blocking = issues.filter((i) => i.level === "error");

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const fd = new FormData();
    [...files].forEach((x) => fd.append("file", x));
    setBusy(true);
    const r = await fetch("/api/upload", { method: "POST", body: fd }).then((r) => r.json());
    setBusy(false);
    const ok = (r.results ?? []).filter((x: { error?: string }) => !x.error);
    const errs = (r.results ?? []).filter((x: { error?: string }) => x.error).map((x: { name: string; error: string }) => `${x.name}: ${x.error}`);
    if (errs.length) setError(errs.join("; "));
    setDocs((d) => [...ok.map((x: { documentId: string; name: string }) => ({ id: x.documentId, title: x.name, filename: x.name, category: /resume/i.test(x.name) ? "resume" : "other", isDefaultResume: false, extraction: "ok" })), ...d]);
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

  return (
    <div className="grid gap-6 lg:grid-cols-[200px_1fr]">
      <ol className="space-y-0.5">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button onClick={() => setStep(i)} className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]", i === step ? "bg-accent-soft font-medium" : "text-muted hover:text-fg")}>
              <span className={cn("grid size-5 place-items-center rounded-full border text-[10px]", i < step ? "border-accent bg-accent text-accent-fg" : i === step ? "border-accent text-accent" : "border-line")}>{i < step ? <Check size={11} /> : i + 1}</span>
              {s}
            </button>
          </li>
        ))}
      </ol>

      <Card className="p-5">
        <h2 className="mb-4 text-[15px] font-semibold">{STEPS[step]}</h2>

        {step === 0 && (
          <div className="space-y-4">
            <div>
              <div className="mb-1.5 text-xs font-medium text-muted">Start from a template (fully editable)</div>
              <div className="flex flex-wrap gap-2">
                {[...props.templates.map((t) => ({ key: t.key, name: t.name })), { key: "custom", name: "Custom project" }].map((t) => (
                  <button key={t.key} type="button" onClick={() => applyTemplate(t.key)} className={cn("rounded-md border px-3 py-1.5 text-xs", f.template === t.key ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:text-fg")}>{t.name}</button>
                ))}
              </div>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Project title *"><Input value={f.title} onChange={(e) => set({ title: e.target.value })} /></Field>
              <Field label="Project type"><Input value={f.type} onChange={(e) => set({ type: e.target.value })} /></Field>
            </div>
            <Field label="Description"><Textarea rows={2} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Field>
            <Field label="Primary objective *"><Textarea rows={2} value={f.objective} onChange={(e) => set({ objective: e.target.value })} /></Field>
            <Field label="Success criteria"><Input value={f.success_criteria} onChange={(e) => set({ success_criteria: e.target.value })} /></Field>
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Priority"><Select value={f.priority} onChange={(e) => set({ priority: e.target.value })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></Select></Field>
              <Field label="Start date"><Input type="date" value={f.start_date} onChange={(e) => set({ start_date: e.target.value })} /></Field>
              <Field label="Deadline (optional)"><Input type="date" value={f.deadline} onChange={(e) => set({ deadline: e.target.value })} /></Field>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-3">
            {[...TARGET_FIELDS, ...Object.keys(f.targets).filter((k) => k !== "min_relevance" && !TARGET_FIELDS.some(([t]) => t === k)).map((k) => [k, k.replace(/_/g, " ")] as [string, string])].map(([k, l]) => (
              <Field key={k} label={l}><Textarea rows={2} value={f.targets[k] ?? ""} onChange={(e) => set({ targets: { ...f.targets, [k]: e.target.value } })} /></Field>
            ))}
            <div className="flex items-end gap-2">
              <Field label="Minimum relevance score (0-100)"><Input type="number" min={0} max={100} value={f.min_relevance} onChange={(e) => set({ min_relevance: Number(e.target.value) })} className="w-28" /></Field>
              <Button type="button" variant="ghost" onClick={() => { const k = prompt("Custom field name"); if (k) set({ targets: { ...f.targets, [k.toLowerCase().replace(/\W+/g, "_")]: "" } }); }}><Plus size={13} /> Custom field</Button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <Notice tone={props.profile.facts ? "accent" : "warn"}>
              Your reusable profile ({props.profile.facts} confirmed facts{props.profile.pending ? `, ${props.profile.pending} awaiting review` : ""}) is included automatically; private facts never are.
              {!props.profile.facts && " Import your résumé in the File Library or add facts in User Profile so emails can be personalized truthfully."}
            </Notice>
            <p className="text-xs text-muted">Optional project-specific overrides:</p>
            {PERSONAL_FIELDS.map(([k, l]) => <Field key={k} label={l}><Textarea rows={2} value={f.personal[k] ?? ""} onChange={(e) => set({ personal: { ...f.personal, [k]: e.target.value } })} /></Field>)}
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-line px-4 py-5 text-xs text-muted hover:text-fg">
              <Upload size={14} /> {busy ? "Uploading…" : "Upload files (PDF, DOCX, TXT, MD, CSV, XLSX, images — max 20 MB)"}
              <input type="file" multiple className="hidden" onChange={(e) => upload(e.target.files)} />
            </label>
            {!docs.length && <p className="text-xs text-muted">No documents in your library yet.</p>}
            {docs.map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-3 rounded-md border border-line px-3 py-2">
                <div className="min-w-0"><div className="truncate text-[13px]">{d.title}</div><div className="text-[11px] text-muted">{d.filename} · {d.category}{d.isDefaultResume ? " · default résumé" : ""}{d.extraction !== "ok" ? " · no extracted text" : ""}</div></div>
                <Select className="w-52" value={f.docUsage[d.id] ?? ""} onChange={(e) => set({ docUsage: { ...f.docUsage, [d.id]: e.target.value } })}>
                  <option value="">Not used</option><option value="context">Context only</option><option value="required_attachment">Required attachment</option><option value="optional_attachment">Optional attachment</option><option value="internal">Internal reference (never sent to AI)</option>
                </Select>
              </div>
            ))}
          </div>
        )}

        {step === 4 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {props.savedPrompts.length > 0 && (
                <Select className="w-56" defaultValue="" onChange={(e) => { const t = props.savedPrompts.find((p) => p.id === e.target.value); if (t && confirm(`Replace the prompt with “${t.name}”?`)) set({ master_prompt: t.content }); }}>
                  <option value="">Load saved template…</option>{props.savedPrompts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              )}
              <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-line px-3 text-[13px] text-muted hover:text-fg">
                Import from file<input type="file" accept=".txt,.md" className="hidden" onChange={async (e) => { const file = e.target.files?.[0]; if (file) set({ master_prompt: await file.text() }); }} />
              </label>
              <span className="ml-auto text-[11px] text-muted">{f.master_prompt.length.toLocaleString()} chars · autosaved locally</span>
            </div>
            <Textarea rows={20} className="font-mono text-[12px]" value={f.master_prompt} onChange={(e) => set({ master_prompt: e.target.value })} placeholder="Paste your full master prompt here (Markdown supported)." />
            <details className="rounded-md border border-line">
              <summary className="cursor-pointer px-3 py-2 text-xs text-muted">Preview the assembled execution context</summary>
              <pre className="max-h-96 overflow-auto px-3 pb-3 text-[11px] whitespace-pre-wrap text-muted">{assemblePreview(f, docs)}</pre>
            </details>
          </div>
        )}

        {step === 5 && (
          <div className="space-y-4">
            {f.mode === "research_only" && <Notice>This project is research-only; no emails will be drafted.</Notice>}
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Sending / drafting account" hint={props.accounts.length ? "Drafts are saved here; sending always requires your approval." : "No mailbox connected yet — connect Gmail in Integrations. Drafts will stay in Atlas."}>
                <Select value={f.account_id} onChange={(e) => set({ account_id: e.target.value })}>
                  <option value="">None (keep drafts in Atlas)</option>{props.accounts.map((a) => <option key={a.id} value={a.id}>{a.provider === "mock" ? "Simulated" : "Gmail"} — {a.email}</option>)}
                </Select>
              </Field>
              <Field label="Sender name"><Input value={f.sender_name} onChange={(e) => set({ sender_name: e.target.value })} /></Field>
            </div>
            <Field label="Email signature (appended by Atlas)"><Textarea rows={3} value={f.signature} onChange={(e) => set({ signature: e.target.value })} /></Field>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Preferred tone"><Input value={f.tone} onChange={(e) => set({ tone: e.target.value })} /></Field>
              <Field label="Target length"><Input value={f.target_length} onChange={(e) => set({ target_length: e.target.value })} /></Field>
              <Field label="Follow-up after (days, 0 = off)"><Input type="number" min={0} value={f.follow_up_days} onChange={(e) => set({ follow_up_days: Number(e.target.value) })} /></Field>
              <Field label="Daily sending limit for this project" hint="Hard cap enforced by the backend."><Input type="number" min={0} max={50} value={f.daily_send_limit} onChange={(e) => set({ daily_send_limit: Number(e.target.value) })} /></Field>
            </div>
            <Field label="Approval policy"><Input value="Every email requires your explicit approval (enforced by the backend)" disabled /></Field>
            <Field label="Historical mailbox search (Gmail query syntax)" hint='Used for the first reconciliation, e.g. subject:(research OR "undergraduate") in:sent. Only matching messages are imported.'><Input value={f.history_query} onChange={(e) => set({ history_query: e.target.value })} /></Field>
            <Field label="Allowed recipient domains (optional)" hint="e.g. .edu, mit.edu — informational for the agent."><Input value={f.allowed_domains} onChange={(e) => set({ allowed_domains: e.target.value })} /></Field>
            <Notice>Duplicate prevention always runs: Atlas checks every project, its contact database, sent mail, drafts, existing conversations, suppressions and pending sends before preparing or sending an initial email.</Notice>
          </div>
        )}

        {step === 6 && (
          <div className="space-y-4">
            <div className="grid gap-2 md:grid-cols-3">
              {[
                ["codex_local", "Codex (local)", "Uses your own Codex/ChatGPT login on the worker machine. No per-token charges from Atlas."],
                ["openai_api", "OpenAI API", "Paid per token. Requires an API key and a spending budget."],
                ["simulated", "Simulated", "Fictional test data only."],
              ].filter(([k]) => k !== "simulated" || props.providers.simulated !== "disabled").map(([k, n, d]) => (
                <button key={k} type="button" onClick={() => set({ provider: k })} className={cn("rounded-md border p-3 text-left", f.provider === k ? "border-accent bg-accent-soft" : "border-line hover:border-muted/50")}>
                  <div className="flex items-center justify-between text-[13px] font-medium">{n}<Badge tone={props.providers[k] === "connected" ? "ok" : "warn"}>{props.providers[k]}</Badge></div>
                  <p className="mt-1 text-[11px] text-muted">{d}</p>
                </button>
              ))}
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              <Field label="Execution mode"><Select value={f.mode} onChange={(e) => set({ mode: e.target.value })}><option value="research_only">Research only</option><option value="research_and_drafts">Research and prepare drafts</option><option value="research_with_approved_outreach">Research with approved outreach</option></Select></Field>
              <Field label="Model" hint={f.provider === "codex_local" ? "Blank = your Codex default" : undefined}>
                {f.provider === "openai_api" && props.openaiModels.length ? (
                  <Select value={f.model} onChange={(e) => set({ model: e.target.value })}><option value="">gpt-5-mini (default)</option>{props.openaiModels.map((m) => <option key={m}>{m}</option>)}</Select>
                ) : <Input value={f.model} onChange={(e) => set({ model: e.target.value })} placeholder="default" />}
              </Field>
              <Field label="Reasoning effort"><Select value={f.reasoning} onChange={(e) => set({ reasoning: e.target.value })}><option>minimal</option><option>low</option><option>medium</option><option>high</option></Select></Field>
              <Field label="Max runtime per run (minutes)"><Input type="number" min={1} value={f.max_runtime} onChange={(e) => set({ max_runtime: Number(e.target.value) })} /></Field>
              <Field label="Candidates per step"><Input type="number" min={1} max={10} value={f.per_step} onChange={(e) => set({ per_step: Number(e.target.value) })} /></Field>
              <Field label="Max steps per run"><Input type="number" min={1} value={f.max_steps} onChange={(e) => set({ max_steps: Number(e.target.value) })} /></Field>
              <Field label="Stop after N qualified"><Input type="number" min={1} value={f.max_qualified} onChange={(e) => set({ max_qualified: Number(e.target.value) })} /></Field>
              <Field label="Token budget (0 = none)"><Input type="number" min={0} value={f.token_budget} onChange={(e) => set({ token_budget: Number(e.target.value) })} /></Field>
              <Field label="Spending budget, USD" hint="Required for the OpenAI API; hard stop when reached."><Input type="number" min={0} step="0.5" value={f.budget_usd} onChange={(e) => set({ budget_usd: Number(e.target.value) })} /></Field>
            </div>
            <Notice>Atlas never switches providers on its own. If Codex hits a usage limit, the project pauses with a checkpoint until you resume it.</Notice>
          </div>
        )}

        {step === 7 && (
          <div className="space-y-4">
            <dl className="grid gap-x-6 gap-y-2 text-[13px] md:grid-cols-2">
              {[["Title", f.title], ["Objective", f.objective], ["Mode", f.mode.replace(/_/g, " ")], ["Provider", f.provider], ["Model", f.model || "default"], ["Documents", Object.values(f.docUsage).filter(Boolean).length + " assigned"], ["Required attachments", docs.filter((d) => f.docUsage[d.id] === "required_attachment").map((d) => d.filename).join(", ") || "none"], ["Mailbox", props.accounts.find((a) => a.id === f.account_id)?.email ?? "none"], ["Daily send limit", String(f.daily_send_limit)], ["Budget", f.provider === "openai_api" ? `$${f.budget_usd}` : "n/a (subscription/local)"], ["Prompt", `${f.master_prompt.length.toLocaleString()} characters`]].map(([k, v]) => (
                <div key={k} className="flex gap-3 border-b border-line py-1.5"><dt className="w-40 shrink-0 text-muted">{k}</dt><dd className="min-w-0 truncate">{v}</dd></div>
              ))}
            </dl>
            <div className="space-y-1.5">
              {issues.map((i) => <div key={i.text} className={cn("flex items-start gap-2 text-xs", i.level === "error" ? "text-err" : i.level === "warn" ? "text-warn" : "text-ok")}>{i.level === "ok" ? <Check size={13} /> : <X size={13} />}{i.text}</div>)}
            </div>
          </div>
        )}

        {error && <p className="mt-4 text-xs text-err">{error}</p>}
        <div className="mt-6 flex items-center justify-between border-t border-line pt-4">
          <Button type="button" variant="ghost" disabled={step === 0} onClick={() => setStep(step - 1)}>Back</Button>
          {step < STEPS.length - 1 ? (
            <Button type="button" variant="primary" onClick={() => setStep(step + 1)}>Continue</Button>
          ) : (
            <div className="flex gap-2">
              <Button type="button" disabled={busy || blocking.length > 0} onClick={() => submit(false)}>Create project</Button>
              <Button type="button" variant="primary" disabled={busy || blocking.length > 0 || !props.workerOnline && false} onClick={() => submit(true)}>Create and start agent</Button>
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
    provider: p.providers.codex_local === "connected" ? "codex_local" : p.providers.openai_api === "connected" ? "openai_api" : "codex_local",
    model: "", reasoning: "medium", mode: "research_and_drafts", max_runtime: 60, per_step: 2, max_steps: 20, max_qualified: 25, token_budget: 0, budget_usd: 0,
  };
}

type Form = ReturnType<typeof initial>;
function validate(f: Form, p: Parameters<typeof Wizard>[0], docs: Doc[]) {
  const out: { level: "ok" | "warn" | "error"; text: string }[] = [];
  const push = (cond: boolean, level: "warn" | "error", bad: string, good: string) => out.push(cond ? { level: "ok", text: good } : { level, text: bad });
  push(!!f.title.trim(), "error", "A project title is required.", "Title set.");
  push(!!f.objective.trim(), "error", "An objective is required.", "Objective set.");
  push(f.master_prompt.trim().length > 20, "warn", "The master prompt is very short.", "Master prompt configured.");
  push(p.providers[f.provider] === "connected", "warn", `${f.provider} has not been verified yet — the run will pause with an error until it is (see Integrations).`, `${f.provider} verified.`);
  push(p.workerOnline, "warn", "No worker is online. The project will be queued and start when you run `pnpm worker:dev`.", "Worker online.");
  if (f.provider === "openai_api") push(f.budget_usd > 0, "error", "Set a spending budget for the paid OpenAI API.", `Budget $${f.budget_usd}.`);
  if (f.mode !== "research_only") {
    const req = docs.filter((d) => f.docUsage[d.id] === "required_attachment");
    push(req.length > 0 || f.template !== "undergrad_research", "warn", "No required attachment (e.g. résumé) selected.", req.length ? `Required attachments: ${req.map((d) => d.filename).join(", ")}.` : "No required attachments.");
    push(!!f.account_id, "warn", "No mailbox selected — drafts stay inside Atlas until you connect Gmail.", "Mailbox selected for drafts.");
  }
  out.push({ level: "ok", text: "Approval required before any email is sent (enforced server-side)." });
  return out;
}

function assemblePreview(f: Form, docs: Doc[]) {
  const t = Object.entries(f.targets).filter(([, v]) => v.trim()).map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`).join("\n");
  const d = docs.filter((x) => f.docUsage[x.id] && f.docUsage[x.id] !== "internal").map((x) => `- ${x.title} (${f.docUsage[x.id].replace(/_/g, " ")}) — extracted text included`).join("\n");
  return `## ATLAS EXECUTION POLICY (fixed, cannot be overridden)\n…\n\n## PROJECT\nTitle: ${f.title}\nObjective: ${f.objective}\n\n## TARGET CRITERIA\n${t || "(none)"}\nMinimum relevance: ${f.min_relevance}\n\n## MASTER PROMPT\n${f.master_prompt || "(empty)"}\n\n## USER PROFILE\n(confirmed, non-private profile facts)\n${Object.entries(f.personal).filter(([k, v]) => k !== "exclude" && v.trim()).map(([k, v]) => `[project-specific] ${k}: ${v}`).join("\n")}\n\n## USER DOCUMENTS\n${d || "(none)"}\n\n## EXECUTION\nMode: ${f.mode}\nTone: ${f.tone}\nLength: ${f.target_length}`;
}
