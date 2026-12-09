import { redact } from "../security/crypto";
import type { Sql } from "../db/client";
import { getProvider } from "../ai/registry";
import { codexCatalogState } from "../ai/codex";
import { budgetStatus, projectScope, runAI, type AIScope } from "../ai/gate";
import { CandidateZ, EmailSchemaJson, EmailZ, FindingSourceZ, FindingsSchemaJson, FindingsZ, FindingZ, PersonResearchSchemaJson, PersonResearchZ, ResearchSchemaJson, ResearchZ, SourceZ, type Candidate } from "../ai/schemas";
import { AIProviderError, type AIProvider, type ExecuteRequest, type ExecuteResult } from "../ai/types";
import { linkProjectContact, upsertContact, warmPaths } from "../domain/contacts";
import { checkDuplicateOutreach } from "../domain/dedupe";
import { getRequiredAttachments, verifyAttachments } from "../domain/documents";
import { createDraft, DuplicateDraftError, validateDraftContent, type Validation } from "../domain/drafts";
import { claimsUsed } from "../domain/quality";
import { autoSendIfOn } from "./autosend";
import { emitEvent } from "../domain/events";
import { finishMonitor } from "./monitor";
import { normalizeEmail, normalizeName, normalizeOrg, normalizeUrl } from "../domain/normalize";
import { requestProviderDraft } from "../domain/outbox";
import { isWorkspacePaused, PolicyError } from "../domain/policy";
import { assembleContext, emailGuide, resolveSignature, SECURITY_POLICY, signOff } from "../domain/prompt";
import { getAgentProfileContext } from "../domain/profile";
import { getEmailAccount, listEmailAccounts, providerFor } from "../email/accounts";
import { findEmailOnPage, verifyEmailOnPage, verifyFinding, verifyPerson, verifyPublication, type VerificationResult } from "../research/verify";
import { enqueue, RetryLater, type Job } from "./queue";
import { stopRun } from "./runs";

/**
 * Independent verification of what the research agent reports. The web verifier fetches the cited pages itself;
 * the model's own statements never count as verification.
 */
export interface Verifier {
  person(c: { fullName: string; organization: string; profileUrl: string; email?: string | null; interests?: string[] }): Promise<VerificationResult>;
  email(email: string, url: string | null, profileUrl?: string | null): Promise<VerificationResult>;
  /** The address written on the person's own page, when the model reported none. Absent for simulated runs. */
  findEmail?(fullName: string, profileUrl: string, organization?: string): Promise<{ email: string; url: string } | null>;
  publication(p: { title: string; url: string; summary?: string }, authorName: string): Promise<VerificationResult>;
  /** Research / Opportunities results: the quoted evidence must be on the cited page. */
  finding?(f: { url: string; title: string; evidence: string }): Promise<VerificationResult>;
}
export const webVerifier: Verifier = { person: verifyPerson, email: verifyEmailOnPage, findEmail: findEmailOnPage, publication: verifyPublication, finding: verifyFinding };
/** Used only with the simulated provider, whose example.edu pages do not exist. Clearly labelled. */
const sim: VerificationResult = { status: "verified", detail: "Simulated verification (test data)" };
export const simulatedVerifier: Verifier = { person: async () => sim, email: async () => sim, publication: async () => sim, finding: async () => sim };

export interface StepDeps {
  verifier?: Verifier;
  provider?: AIProvider;
  /** called while the provider runs; returning true interrupts the turn (pause/cancel) */
  shouldAbort?: () => Promise<boolean>;
}

const BLIND_STOP = "The AI couldn't search the web, so it can't find anything. Nothing was lost; start again once it can search (Atlas now asks Codex for a model that has web search).";
/**
 * A research step that made no web search and found nothing ran blind (its model was given no web search). Two in a row
 * stop the run and say why, instead of spending every step on "no new results".
 */
async function blind(sql: Sql, run: Record<string, any>, cp: Checkpoint, out: ExecuteResult, added: number) {
  cp.blind_streak = out.toolCalls === 0 && added === 0 ? (cp.blind_streak ?? 0) + 1 : 0;
  if (cp.blind_streak < 2) return false;
  await sql`update ai_runs set checkpoint = ${sql.json(cp as never)} where id = ${run.id}`;
  // On the ChatGPT plan, say when Codex ran as shipped: its catalog couldn't be adjusted (or the owner switched that off).
  const shipped = run.provider === "codex_local" && codexCatalogState() === "shipped";
  await stopRun(sql, run, "paused", shipped ? `${BLIND_STOP} Codex ran as shipped this time: its model list couldn't be adjusted for web search (a Codex update may have changed it, or ATLAS_CODEX_CATALOG=shipped is set).` : BLIND_STOP, "run.blind", "error", false);
  return true;
}

/** Small summary kept on the run. The real progress lives in project_candidates and discovery_frontier. */
interface Checkpoint {
  step: number; qualified: number; exhausted: boolean; last_summary?: string; started_at?: string;
  no_new_streak?: number; outcome?: "new" | "no_new" | "resumed" | "exhausted";
  /** Steps in a row in which the AI made no web search and found nothing: it is working blind (see blind()). */
  blind_streak?: number;
  /** A scheduled re-check (monitor.ts): look for up to `want` results beyond the `base` already held, then stop quietly. */
  monitor?: { base: number; want: number; was?: string };
}

type Run = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Log = (t: string, m: string, md?: Record<string, unknown>, s?: "info" | "warning" | "error" | "debug") => Promise<unknown>;

/** Stable identity of a person within a project: normalized name + normalized organization. */
export function candidateKey(c: { full_name: string; organization: string }) {
  return `${normalizeName(c.full_name)}|${normalizeOrg(c.organization)}`;
}

/** Failed candidates are retried this many times (at the failed stage, never by rediscovering them). */
export const MAX_CANDIDATE_ATTEMPTS = 3;

/** A mailbox needed for the duplicate check is unavailable. The run pauses; the candidate keeps its stage. */
export class MailboxUnavailableError extends Error {}
/** Consecutive discovery steps without a new person before the project is considered exhausted. */
const MAX_NO_NEW_STREAK = 3;

async function execWithEvents(sql: Sql, provider: AIProvider, run: Run, scope: AIScope, req: Omit<ExecuteRequest, "onEvent" | "signal">, deps: StepDeps) {
  const ac = new AbortController();
  let lastEmit = 0;
  const poll = setInterval(async () => {
    try { if (await deps.shouldAbort?.()) ac.abort(); } catch { /* ignore */ }
  }, 3000);
  try {
    return await runAI(sql, provider, scope, {
      ...req,
      signal: ac.signal,
      onEvent: async (e) => {
        const now = Date.now();
        if (e.type === "agent.plan" && now - lastEmit < 2000) return;
        lastEmit = now;
        await emitEvent(sql, { workspaceId: run.workspace_id, projectId: run.project_id, runId: run.id, type: e.type, message: e.message, metadata: e.metadata, severity: e.type === "agent.error" ? "warning" : "debug" });
      },
    });
  } finally {
    clearInterval(poll);
  }
}

/** When the owner last emailed this person (by address, or by name at the same organization), if ever. */
async function alreadyEmailed(sql: Sql, workspaceId: string, c: Candidate): Promise<Date | null> {
  const email = c.email ? normalizeEmail(c.email) : null;
  const [r] = await sql<{ at: Date | null }[]>`select max(s.sent_at) as at from sent_messages s where s.workspace_id = ${workspaceId}
    and (${email}::text is not null and s.to_email_normalized = ${email}
      or s.contact_id in (select x.id from contacts x join organizations o on o.id = x.organization_id where x.workspace_id = ${workspaceId}
        and x.normalized_name = ${normalizeName(c.full_name)} and o.normalized_name = ${normalizeOrg(c.organization ?? "")}))`;
  return r?.at ?? null;
}

async function countQualified(sql: Sql, projectId: string) {
  const [r] = await sql`select count(*)::int as n from project_candidates where project_id = ${projectId} and (payload->>'qualified')::boolean`;
  return r.n as number;
}

/**
 * What the user asked for, counted. A project that writes emails is done when that many people have a checked email
 * written for them (waiting for approval, approved or sent; not rejected). Qualified people with no email (no published
 * address, already contacted, a mailbox problem) do not count. A research-only outreach project counts qualified people.
 */
async function countDelivered(sql: Sql, projectId: string, drafting: boolean) {
  if (!drafting) return countQualified(sql, projectId);
  // Waiting for approval counts only when the version waiting passed its checks: an email that still needs fixing is not
  // one of the emails asked for. Once the owner approved or sent it, it counts, whatever the checks said.
  const [r] = await sql`select count(distinct coalesce(d.contact_id::text, d.recipient_email_normalized))::int as n
    from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version
    where d.project_id = ${projectId} and d.kind = 'initial'
      and (d.status in ('approved', 'queued', 'sending', 'sent', 'uncertain') or (d.status = 'pending_approval' and coalesce((v.validation->>'passed')::boolean, false)))`;
  return r.n as number;
}

/** The failed checks a rewrite can fix. A wrong address, a duplicate or a missing file is not the writer's to fix. */
export function repairable(validation: Validation): string[] {
  const fixable = new Set(["Subject", "Placeholders", "Length", "Facts in the email", "Never mention"]);
  return validation.checks.filter((c) => c.status === "fail" && fixable.has(c.name)).map((c) => `${c.name}: ${c.detail}`);
}

/** Why the target was not met, in counts: what happened to the people who were found but got no email. */
async function shortfall(sql: Sql, projectId: string) {
  const rows = await sql<{ stage: string; last_error: string | null }[]>`select c.stage, c.last_error from project_candidates c
    where c.project_id = ${projectId} and (c.stage in ('skipped', 'needs_review', 'rejected', 'failed')
      or (c.stage = 'drafted' and exists (select 1 from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version
        where d.id = (c.payload->>'draftId')::uuid and d.status = 'pending_approval' and not coalesce((v.validation->>'passed')::boolean, false))))`;
  const n: Record<string, number> = {};
  for (const r of rows) {
    const why = r.stage === "drafted" ? "have an email that needs fixing before it can go" : r.stage === "needs_review" ? "need you to confirm who they are" : r.stage === "rejected" ? "were not a close enough match"
      : r.stage === "failed" ? "hit an error" : /verified email|address/i.test(r.last_error ?? "") ? "have no published email Atlas could check"
      : /already|duplicate|contacted|conversation|draft to this address/i.test(r.last_error ?? "") ? "were already contacted" : "were skipped";
    n[why] = (n[why] ?? 0) + 1;
  }
  const one: Record<string, string> = { "have an email that needs fixing before it can go": "has an email that needs fixing before it can go",
    "need you to confirm who they are": "needs you to confirm who they are", "were not a close enough match": "was not a close enough match",
    "have no published email Atlas could check": "has no published email Atlas could check", "were already contacted": "was already contacted", "were skipped": "was skipped" };
  return Object.entries(n).map(([k, v]) => `${v} ${v === 1 ? one[k] ?? k : k}`).join(", ");
}

/** Results that count toward a Research / Opportunities project's goal: Atlas found the quoted evidence itself. */
async function countResults(sql: Sql, projectId: string) {
  const [r] = await sql`select count(*)::int as n from research_items where project_id = ${projectId} and kind in ('finding','opportunity') and verification_status = 'verified'`;
  return r.n as number;
}

async function pendingCandidates(sql: Sql, projectId: string, limit: number) {
  return sql`select * from project_candidates where project_id = ${projectId}
    and (stage in ('discovered','ready') or (stage = 'failed' and attempts < ${MAX_CANDIDATE_ATTEMPTS}))
    order by created_at limit ${limit}`;
}

/**
 * One recoverable unit of the goal loop: RESUME unfinished candidates, otherwise DISCOVER new ones from the
 * persistent frontier, then VERIFY → PERSONALIZE → QUEUE each candidate, then CHECKPOINT and CONTINUE.
 * Safe to re-run after a crash: every candidate's stage is stored, so work resumes exactly where it stopped.
 */
export async function runProjectStep(sql: Sql, job: Job, deps: StepDeps = {}): Promise<void> {
  const runId = job.payload.runId as string;
  const [run0] = await sql`select * from ai_runs where id = ${runId}`;
  if (!run0 || !["queued", "running"].includes(run0.status)) return; // paused/cancelled/finished: nothing to do
  const generation = job.payload.generation as number | undefined;
  if (generation !== undefined && generation !== run0.generation) return; // queued before a pause/resume: stale

  // Only one step of a run executes at a time, even if two step jobs exist (e.g. a rate-limit retry and a resume).
  const until = Date.now() + 20 * 60_000;
  const [run] = await sql`update ai_runs set checkpoint = checkpoint || ${sql.json({ step_owner: job.id, step_owner_until: until })}
    where id = ${runId} and generation = ${run0.generation} and status in ('queued','running')
      and (checkpoint->>'step_owner' is null or checkpoint->>'step_owner' = ${job.id} or (checkpoint->>'step_owner_until')::bigint < ${Date.now()})
    returning *`;
  if (!run) throw new RetryLater("Another step of this run is in progress", 30);
  try {
    await step(sql, run, job, deps);
  } finally {
    await sql`update ai_runs set checkpoint = checkpoint - 'step_owner' - 'step_owner_until' where id = ${runId} and checkpoint->>'step_owner' = ${job.id}`;
  }
}

async function step(sql: Sql, run: Run, job: Job, deps: StepDeps) {
  // The research turns search the web: they get the search-safe context (no documents, past emails or "never mention").
  const ctx0 = await assembleContext(sql, run.workspace_id, run.project_id, { forSearch: true });
  const project = ctx0.project;
  const cfg = project.execution_config;
  const cp: Checkpoint = { step: 0, qualified: 0, exhausted: false, ...(run.checkpoint ?? {}) };
  if (project.status !== "active") return stopRun(sql, run, "paused", "Project is not active", "project.paused");
  if (await isWorkspacePaused(sql, run.workspace_id)) return stopRun(sql, run, "paused", "All outreach is paused. Resume it in Settings.", "project.paused");

  if (run.status === "queued") {
    await sql`update ai_runs set status = 'running', started_at = coalesce(started_at, now()) where id = ${run.id}`;
    run.status = "running";
    cp.started_at ??= new Date().toISOString();
  }
  const scope = projectScope(project, run.id);

  // ── STOP CONDITIONS ──
  const outreach = project.workflow === "outreach";
  const drafting = outreach && cfg.mode !== "research_only";
  const goalNoun = drafting ? "emails written" : outreach ? "qualified people" : "verified results";
  const goal = (n: number) => `${n} ${n === 1 ? goalNoun.replace(/^emails/, "email").replace(/^qualified people/, "qualified person").replace(/results$/, "result") : goalNoun}`;
  cp.qualified = outreach ? await countQualified(sql, run.project_id) : await countResults(sql, run.project_id);
  const delivered = outreach ? await countDelivered(sql, run.project_id, drafting) : cp.qualified;
  if (cp.monitor && !outreach && delivered >= cp.monitor.base + cp.monitor.want) return finishMonitor(sql, run, delivered - cp.monitor.base);
  if (cp.monitor && !outreach && run.step_count >= cfg.max_steps_per_run) return finishMonitor(sql, run, delivered - cp.monitor.base);
  if (delivered >= cfg.max_qualified_total && !cp.monitor) return stopRun(sql, run, "completed", `Goal reached: ${goal(delivered)}.`, "run.completed");
  if (run.step_count >= cfg.max_steps_per_run) {
    const why = outreach ? await shortfall(sql, run.project_id) : "";
    return stopRun(sql, run, "completed", `Stopped at the step limit with ${delivered} of ${cfg.max_qualified_total} ${goalNoun}.${why ? ` Of the others found: ${why}.` : ""} Start again to continue.`, "run.limit", "warning", false);
  }
  if (cp.started_at && Date.now() - Date.parse(cp.started_at) > cfg.max_runtime_minutes * 60_000) return stopRun(sql, run, "paused", `Time limit for this run reached (${cfg.max_runtime_minutes} min). Resume to continue.`, "run.window_ended");
  const budget = await budgetStatus(sql, scope);
  if (budget) return stopRun(sql, run, "paused", budget, "budget.reached", "warning");

  let provider: AIProvider;
  try {
    provider = deps.provider ?? (await getProvider(sql, run.workspace_id, run.provider));
  } catch (e) {
    return stopRun(sql, run, "paused", (e as Error).message, "provider.disconnected", "error");
  }
  const verifier = deps.verifier ?? (provider.id === "simulated" ? simulatedVerifier : webVerifier);
  const stepNo = run.step_count + 1;
  const log: Log = (type, message, metadata = {}, severity = "info") =>
    emitEvent(sql, { workspaceId: run.workspace_id, projectId: run.project_id, runId: run.id, type, message, metadata, severity });

  if (!outreach) return resultsStep(sql, run, job, { ctx: ctx0, cp, provider, scope, stepNo, log, deps, verifier });

  // ── RECONCILE ── keep mailbox state fresh before deciding anything about outreach
  // Every mailbox that isn't explicitly disconnected is part of the duplicate check; one that needs reconnecting
  // makes outreach wait instead of being skipped. The project's own mailbox must be ready for drafts.
  const accounts = (await listEmailAccounts(sql, run.workspace_id)).filter((a) => a.status !== "disconnected");
  const selected = project.email_config?.account_id as string | undefined;
  if (project.execution_config.mode !== "research_only" && selected) {
    const sel = accounts.find((a) => a.id === selected);
    if (!sel || sel.status !== "connected") {
      return stopRun(sql, run, "paused", `The project's mailbox${sel ? ` ${sel.email}` : ""} ${sel ? "needs reconnecting" : "is disconnected"}. Reconnect it in Integrations (or pick another mailbox in the project settings), then resume. Atlas never switches mailboxes on its own.`, "provider.disconnected", "warning");
    }
  }
  for (const a of accounts.filter((x) => x.status === "connected")) {
    await enqueue(sql, { workspaceId: run.workspace_id, type: "mail.sync", payload: { accountId: a.id }, idempotencyKey: `sync:${a.id}:${Math.floor(Date.now() / 600_000)}`, priority: 50 });
  }

  // ── RESUME ── unfinished candidates come first, so a failure never causes rediscovery
  let batch = await pendingCandidates(sql, run.project_id, cfg.max_candidates_per_step);
  let outcome: NonNullable<Checkpoint["outcome"]> = "resumed";
  let ctx = ctx0;

  if (!batch.length) {
    // ── DISCOVER ── from the persistent frontier (institutions/labs still to explore)
    const [focus] = await sql`select * from discovery_frontier where project_id = ${run.project_id} and status = 'pending' order by visits, created_at limit 1`;
    const [{ known }] = await sql`select count(*)::int as known from project_candidates where project_id = ${run.project_id}`;
    const recent = await sql`select full_name, organization from project_candidates where project_id = ${run.project_id} order by created_at desc limit 80`;
    // People already emailed: everyone at this step's organization first (the likeliest repeats), then the most recent.
    const contacted = await sql`select c.full_name, max(s.sent_at) as at,
        bool_or(${focus ? sql`o.normalized_name = ${normalizeOrg(focus.label)}` : sql`false`}) as here
      from sent_messages s join contacts c on c.id = s.contact_id left join organizations o on o.id = c.organization_id
      where s.workspace_id = ${run.workspace_id} and (s.project_id is null or s.project_id <> ${run.project_id})
      group by c.full_name order by here desc, at desc limit 60`;
    const explored = await sql`select label, status from discovery_frontier where project_id = ${run.project_id} order by updated_at desc limit 30`;
    await sql`update projects set current_step = ${`Step ${stepNo}: researching${focus ? ` ${focus.label}` : ""}`} where id = ${run.project_id}`;
    await log("research.started", `Step ${stepNo}: looking for up to ${cfg.max_candidates_per_step} new people${focus ? ` at ${focus.label}` : ""}`);
    const input = `${ctx.text}

## TASK
Find up to MAX_CANDIDATES: ${cfg.max_candidates_per_step} NEW people who satisfy the target criteria and the master prompt.
${focus ? `FOCUS THIS STEP ON: ${focus.label}${focus.url ? ` (${focus.url})` : ""} (${focus.kind}).` : "Pick a promising organization (a university, lab, company, fund or team, whichever fits this project) that is not in the explored list below."}
Atlas already has ALREADY_SEEN_COUNT: ${known} people for this project. Do not return any of these (most recent shown):
${recent.map((r) => `- ${r.full_name} (${r.organization ?? ""})`).join("\n") || "(none)"}
Already contacted in other projects (do not return):
${contacted.map((r) => `- ${r.full_name}`).join("\n") || "(none)"}
Organizations already explored or queued:
${explored.map((r) => `- ${r.label} [${r.status}]`).join("\n") || "(none)"}
Keep this pass light: for each person, who they are (role, official page, an email address published on an official page) and why they fit, with a source URL for each claim.
Leave "publications" empty and keep claims to their role and affiliation. Atlas looks up their papers afterwards, only for people it hasn't emailed before.
In sources_to_explore, list other organizations worth exploring later (kind "institution" for a university, company or fund; "lab" for a lab or team inside one). Set "exhausted": true only if no further qualified people exist anywhere.`;

    let research: ExecuteResult;
    try {
      research = await execWithEvents(sql, provider, run, scope, { sessionId: null, instructions: `${SECURITY_POLICY}\n\nYou are the research agent for this project.`, input, schema: ResearchSchemaJson, schemaName: "research_candidates", model: cfg.model || undefined, reasoningEffort: cfg.reasoning_effort, webSearch: true }, deps);
    } catch (e) {
      return handleProviderError(sql, run, job, e);
    }
    const parsed = ResearchZ.safeParse(research.output);
    if (!parsed.success) {
      await log("research.invalid_output", "Agent returned output that failed validation; retrying", {}, "warning");
      throw new Error("Invalid research output");
    }

    for (const raw of parsed.data.sources_to_explore.slice(0, 10)) {
      const s = SourceZ.safeParse(raw);
      if (!s.success) continue;
      await sql`insert into discovery_frontier (workspace_id, project_id, kind, key, label, url)
        values (${run.workspace_id}, ${run.project_id}, ${s.data.kind}, ${normalizeOrg(s.data.name)}, ${s.data.name}, ${s.data.url ?? null})
        on conflict (project_id, kind, key) do nothing`;
    }
    let added = 0;
    for (const raw of parsed.data.candidates.slice(0, cfg.max_candidates_per_step * 2)) {
      const c = CandidateZ.safeParse(raw);
      if (!c.success) { await log("research.candidate_rejected", "Discarded a candidate with malformed or unsourced data", { issues: c.error.issues.slice(0, 3).map((i) => i.path.join(".") + ": " + i.message) }, "warning"); continue; }
      const sameEmail = c.data.email
        ? await sql`select 1 from project_candidates where project_id = ${run.project_id} and lower(payload->'candidate'->>'email') = ${normalizeEmail(c.data.email)} limit 1`
        : [];
      if (sameEmail.length) continue;
      // Someone the owner already emailed is recorded but goes no further: no page checks, no paper research, no draft.
      // (The full duplicate check still runs before any email is written or sent.)
      const prior = await alreadyEmailed(sql, run.workspace_id, c.data);
      const [ins] = await sql`insert into project_candidates (workspace_id, project_id, frontier_id, identity_key, full_name, organization, payload, stage, last_error)
        values (${run.workspace_id}, ${run.project_id}, ${focus?.id ?? null}, ${candidateKey(c.data)}, ${c.data.full_name}, ${c.data.organization}, ${sql.json({ candidate: c.data } as never)},
          ${prior ? "skipped" : "discovered"}, ${prior ? `Already contacted (last email ${prior.toISOString().slice(0, 10)})` : null})
        on conflict (project_id, identity_key) do nothing returning id`;
      if (ins && prior) await log("contact.duplicate_detected", `${c.data.full_name} was emailed before; kept in the list, not researched again`, {}, "info");
      else if (ins) added++;
    }
    if (focus) {
      await sql`update discovery_frontier set visits = visits + 1, new_candidates = new_candidates + ${added},
        status = case when ${added} = 0 then 'exhausted' else status end, updated_at = now() where id = ${focus.id}`;
    }
    const [{ left }] = await sql`select count(*)::int as left from discovery_frontier where project_id = ${run.project_id} and status = 'pending'`;
    cp.last_summary = parsed.data.search_summary.slice(0, 1000);
    if (added > 0) { outcome = "new"; cp.no_new_streak = 0; }
    else {
      cp.no_new_streak = (cp.no_new_streak ?? 0) + 1;
      outcome = (parsed.data.exhausted && left === 0) || (cp.no_new_streak >= MAX_NO_NEW_STREAK && left === 0) ? "exhausted" : "no_new";
    }
    await log("research.result", outcome === "new" ? `Found ${added} new ${added === 1 ? "person" : "people"}` : outcome === "exhausted" ? "No new people found and nothing left to explore" : `No new people this step; ${left} source(s) left to explore`, { added, left });
    if (await blind(sql, run, cp, research, added)) return;
    batch = await pendingCandidates(sql, run.project_id, cfg.max_candidates_per_step);
  }

  // ── VERIFY → PERSONALIZE → QUEUE ──
  const required = await getRequiredAttachments(sql, run.project_id);
  const minRelevance = Number(project.targets?.min_relevance || 60);
  for (const row of batch) {
    if (await deps.shouldAbort?.()) return; // pause/cancel: candidate stages already saved
    if ((await countDelivered(sql, run.project_id, drafting)) >= cfg.max_qualified_total) break;
    const stillBudget = await budgetStatus(sql, scope);
    if (stillBudget) return stopRun(sql, run, "paused", stillBudget, "budget.reached", "warning");
    try {
      await processCandidate(sql, run, project, ctx, provider, scope, row, { minRelevance, required, verifier, accounts, log, deps });
    } catch (e) {
      if (e instanceof MailboxUnavailableError) return stopRun(sql, run, "paused", e.message, "provider.disconnected", "warning");
      if (e instanceof AIProviderError && ["rate_limit", "usage_limit", "auth", "aborted", "unavailable"].includes(e.kind)) {
        return handleProviderError(sql, run, job, e); // candidate keeps its stage; resumes there later
      }
      const msg = (e as Error).message.slice(0, 500);
      await sql`update project_candidates set stage = 'failed', attempts = attempts + 1, last_error = ${msg}, updated_at = now() where id = ${row.id}`;
      await log("candidate.failed", `${row.full_name}: ${msg}${row.attempts + 1 < MAX_CANDIDATE_ATTEMPTS ? " (will retry)" : " (gave up)"}`, { candidateId: row.id }, "warning");
    }
  }

  // ── CHECKPOINT ── fenced: writes nothing if the run was paused/resumed while this step ran
  cp.step = stepNo;
  cp.qualified = await countQualified(sql, run.project_id);
  cp.outcome = outcome;
  const [{ remaining }] = await sql`select count(*)::int as remaining from project_candidates where project_id = ${run.project_id}
    and (stage in ('discovered','ready') or (stage = 'failed' and attempts < ${MAX_CANDIDATE_ATTEMPTS}))`;
  cp.exhausted = outcome === "exhausted" && remaining === 0;
  const saved = await sql`update ai_runs set step_count = ${stepNo}, checkpoint = checkpoint || ${sql.json(cp as never)}
    where id = ${run.id} and generation = ${run.generation} and status = 'running' returning id`;
  if (!saved.length) return;
  const done = await countDelivered(sql, run.project_id, drafting);
  await sql`update projects set current_step = ${`Step ${stepNo} done: ${done} of ${cfg.max_qualified_total} ${goalNoun}`} where id = ${run.project_id}`;
  await log("checkpoint.saved", `Checkpoint saved after step ${stepNo} (${done} ${goalNoun}, ${cp.qualified} qualified)`, { step: stepNo });

  // ── CONTINUE / STOP ──
  if (done >= cfg.max_qualified_total) return stopRun(sql, run, "completed", `Goal reached: ${goal(done)}.`, "run.completed");
  if (cp.exhausted) {
    const why = await shortfall(sql, run.project_id);
    return stopRun(sql, run, "completed", `No more people to find. Ended with ${done} of ${cfg.max_qualified_total} ${goalNoun}.${why ? ` Of the others found: ${why}.` : ""}`, "run.exhausted", "warning", false);
  }
  await enqueue(sql, { workspaceId: run.workspace_id, projectId: run.project_id, type: "project.step", payload: { runId: run.id, generation: run.generation }, idempotencyKey: `step:${run.id}:g${run.generation}:${stepNo + 1}` });
}

type Accounts = { id: string; provider: string; email: string; status: string }[];
const mailboxLabel = (a: { provider: string; email: string }) => (a.provider === "mock" ? "Simulated mailbox" : `Gmail ${a.email}`);

/** Why a candidate's papers aren't worth looking up, or null. A mailbox that can't be checked is no reason: the check before writing will catch it. */
async function skipCloserLook(sql: Sql, run: Run, cand: Candidate, o: { minRelevance: number; accounts: Accounts }): Promise<string | null> {
  if (cand.relevance_score < o.minRelevance) return "below the relevance threshold";
  if (!cand.email) return null;
  const ready = o.accounts.filter((a) => a.status === "connected");
  const providers = await Promise.all(ready.map(async (a) => ({ label: mailboxLabel(a), provider: providerFor(sql, await getEmailAccount(sql, run.workspace_id, a.id)) })));
  const dup = await checkDuplicateOutreach(sql, run.workspace_id, cand.email, { providers });
  return dup.allowed ? null : `already in touch (${dup.blockers[0]})`;
}

async function lookCloser(sql: Sql, run: Run, ctx: Awaited<ReturnType<typeof assembleContext>>, provider: AIProvider, scope: AIScope, cand: Candidate, deps: StepDeps): Promise<Candidate> {
  const cfg = ctx.project.execution_config;
  const input = `${ctx.text}

## TASK
Look closer at one person for this project. Find up to 3 of their OWN recent papers, posts, products or talks (they are an author or the maker; work by others in their lab doesn't count), with a one-sentence summary of each from its page, and what they work on.
Every claim needs a source URL. Say how their work fits the project in alignment_rationale. If you find nothing of theirs, return empty lists; never guess.
PERSON: ${cand.full_name}
Organization: ${[cand.role, cand.department, cand.organization].filter(Boolean).join(", ")}
Official page: ${cand.profile_url}`;
  const out = await execWithEvents(sql, provider, run, scope, { sessionId: null, instructions: `${SECURITY_POLICY}\n\nYou are the research agent for this project.`, input, schema: PersonResearchSchemaJson, schemaName: "research_person", model: cfg.model || undefined, reasoningEffort: cfg.reasoning_effort, webSearch: true }, deps);
  const p = PersonResearchZ.safeParse(out.output);
  if (!p.success) throw new Error("The closer look at this person returned output that failed validation");
  return {
    ...cand,
    research_interests: p.data.research_interests.length ? p.data.research_interests : cand.research_interests,
    publications: p.data.publications.slice(0, 3),
    claims: [...cand.claims, ...p.data.claims],
    alignment_rationale: p.data.alignment_rationale.trim() || cand.alignment_rationale,
  };
}

async function processCandidate(
  sql: Sql, run: Run, project: Awaited<ReturnType<typeof assembleContext>>["project"], ctx: Awaited<ReturnType<typeof assembleContext>>,
  provider: AIProvider, scope: AIScope, row: Run,
  o: { minRelevance: number; required: Awaited<ReturnType<typeof getRequiredAttachments>>; verifier: Verifier; accounts: { id: string; provider: string; email: string; status: string }[]; log: Log; deps: StepDeps },
) {
  const { log } = o;
  let cand = row.payload.candidate as Candidate;
  const setStage = (stage: string, extra: Record<string, unknown> = {}, err: string | null = null) =>
    sql`update project_candidates set stage = ${stage}, payload = payload || ${sql.json(extra as never)}, last_error = ${err}, updated_at = now() where id = ${row.id}`;

  let contactId: string = row.contact_id;
  let organizationId: string | null = null;
  type Verification = { person: VerificationResult; email: VerificationResult; publications: (VerificationResult & { title: string; url: string; summary: string })[] };
  let v = row.payload.verification as Verification | undefined;

  // ── LOOK CLOSER (B04) ── discovery is kept light. Their own recent work is looked up only now, once, and only for someone
  // relevant whom the owner isn't already in touch with. Stored on the candidate, so a retry never pays for it twice.
  if (!v && !row.payload.deep && !cand.publications.length) {
    const why = await skipCloserLook(sql, run, cand, o);
    if (why) {
      await sql`update project_candidates set payload = payload || ${sql.json({ deep: "skipped" } as never)} where id = ${row.id}`;
      await log("research.deep_skipped", `${cand.full_name}: ${why}; their papers were not looked up`, { candidateId: row.id });
    } else {
      await log("research.deep_started", `Reading ${cand.full_name}'s own recent work`, { candidateId: row.id });
      cand = await lookCloser(sql, run, ctx, provider, scope, cand, o.deps);
      await sql`update project_candidates set payload = payload || ${sql.json({ candidate: cand, deep: "done" } as never)}, updated_at = now() where id = ${row.id}`;
      await log("research.deep", `${cand.full_name}: found ${cand.publications.length} piece${cand.publications.length === 1 ? "" : "s"} of their own work`, { candidateId: row.id });
    }
  }

  // ── VERIFY (once; stored, so a retry skips straight to drafting) ──
  if (!v || !contactId) {
    const person = await o.verifier.person({ fullName: cand.full_name, organization: cand.organization, profileUrl: cand.profile_url, email: cand.email, interests: cand.research_interests });
    // A page that didn't load says nothing about the person: fail the candidate so a later step retries it.
    if (person.unreachable) throw new Error(person.detail);
    if (!cand.email && o.verifier.findEmail) {
      // A small model often reports no address although the person's own page shows one. Atlas reads it there itself.
      const found = await o.verifier.findEmail(cand.full_name, cand.profile_url, cand.organization);
      if (found) cand = { ...cand, email: found.email, email_source_url: found.url };
    }
    const email = cand.email ? await o.verifier.email(cand.email, cand.email_source_url, cand.profile_url) : { status: "unverified" as const, detail: "No published address found." };
    const publications: Verification["publications"] = [];
    for (const p of cand.publications.slice(0, 3)) publications.push({ ...(await o.verifier.publication(p, cand.full_name)), title: p.title, url: p.url, summary: p.summary });
    v = { person, email, publications };
    const u = await upsertContact(sql, run.workspace_id, {
      fullName: cand.full_name, organization: cand.organization, department: cand.department, role: cand.role, profileUrl: cand.profile_url,
      email: cand.email, emailSourceUrl: cand.email_source_url, emailVerified: email.status === "verified", researchInterests: cand.research_interests,
    });
    contactId = u.contactId;
    organizationId = u.organizationId;
    await saveResearch(sql, run, contactId, cand, v);
    const relevant = cand.relevance_score >= o.minRelevance;
    const qualified = relevant && person.status === "verified";
    await linkProjectContact(sql, run.project_id, contactId, {
      status: qualified ? "qualified" : "discovered", relevance: cand.relevance_score, alignment: cand.alignment_rationale, eligibility: cand.eligibility_notes,
      remote: cand.remote_notes, opportunityType: cand.opportunity_type,
      nextAction: !relevant ? "Below the relevance threshold" : person.status !== "verified" ? `Confirm identity: ${person.detail}` : email.status !== "verified" ? `Find a verified email: ${email.detail}` : null,
    });
    await sql`update project_candidates set contact_id = ${contactId} where id = ${row.id}`;
    await log(u.existed ? "contact.duplicate_detected" : "contact.discovered", `${u.existed ? "Known contact" : "Found"}: ${cand.full_name} (${cand.organization}), relevance ${Math.round(cand.relevance_score)}; identity ${person.status}, email ${email.status}`, { contactId });
    if (!relevant) return setStage("rejected", { verification: v, qualified: false });
    if (person.status !== "verified") return setStage("needs_review", { verification: v, qualified: false }, person.detail);
    await setStage("ready", { verification: v, qualified: true });
  } else {
    const [c] = await sql`select organization_id from contacts where id = ${contactId}`;
    organizationId = c?.organization_id ?? null;
  }

  // ── PERSONALIZE ──
  if (project.execution_config.mode === "research_only") return setStage("skipped", {}, "Research-only project");
  // Someone the owner already knows is linked to this person: the intro ask is written too, without being asked for.
  // It waits for approval like every email. Even with no published address, an intro is a way in.
  // Looking for an intro is extra: if it fails, the email to this person is still written.
  const known = (await warmPaths(sql, run.workspace_id, contactId).catch(async (e) => {
    await log("intro.skipped", `Couldn't look for someone you know there: ${redact((e as Error).message).slice(0, 200)}`, {}, "warning");
    return [];
  }))[0];
  if (known) {
    await enqueue(sql, { workspaceId: run.workspace_id, projectId: run.project_id, type: "intro.draft", payload: { targetId: contactId, connectorId: known.contactId },
      idempotencyKey: `intro:${contactId}:${known.contactId}`, priority: 40, maxAttempts: 2 });
  }
  if (!cand.email || v.email.status !== "verified") return setStage("skipped", {}, `No verified email (${v.email.detail})`);
  const label = mailboxLabel;
  const ready = o.accounts.filter((a) => a.status === "connected");
  const mailboxProviders = await Promise.all(ready.map(async (a) => ({ label: label(a), provider: providerFor(sql, await getEmailAccount(sql, run.workspace_id, a.id)) })));
  const unavailable = o.accounts.filter((a) => a.status !== "connected").map(label);
  const dup = await checkDuplicateOutreach(sql, run.workspace_id, cand.email, { providers: mailboxProviders, unavailable, orgId: organizationId });
  if (!dup.allowed && dup.unavailable.length && dup.blockers.length === dup.unavailable.length) {
    // Only "couldn't check" blockers: not a duplicate. Keep the candidate ready and pause until the mailbox works.
    throw new MailboxUnavailableError(`Couldn't check ${dup.unavailable.join(", ")} for past emails to ${cand.full_name}. Reconnect it in Integrations, then resume.`);
  }
  if (!dup.allowed) {
    await sql`update project_contacts set status = 'existing_relationship', next_action = ${"Existing relationship: " + dup.blockers[0]} where project_id = ${run.project_id} and contact_id = ${contactId}`;
    await log("contact.duplicate_detected", `Not drafting for ${cand.full_name}: ${dup.blockers[0]}`, { contactId }, "warning");
    return setStage("skipped", {}, dup.blockers[0]);
  }

  // Only research Atlas verified itself is presented to the writer as verified.
  const verifiedPubs = v.publications.filter((p) => p.status === "verified");
  const labPubs = v.publications.filter((p) => p.labOnly);
  const research = [
    `RECIPIENT_NAME: ${cand.full_name}`,
    `Role: ${[cand.role, cand.department, cand.organization].filter(Boolean).join(", ")} (identity verified on ${new URL(cand.profile_url).hostname})`,
    // Only interests Atlas found on their own page are given to the writer as fact (a verifier that does not check, as in tests, passes all).
    (v.person.interestsOnPage ?? cand.research_interests).length
      ? `What they work on (found on their own page): ${(v.person.interestsOnPage ?? cand.research_interests).join(", ")}`
      : "What they work on: could not be confirmed on their page. Do not state their interests; rely on the verified work below.",
    verifiedPubs.length
      ? `VERIFIED WORK (papers, posts, products or talks; Atlas opened these pages and confirmed title + author):\n${verifiedPubs.map((p, i) => `${i === 0 ? "PAPER_TITLE: " : "- "}${p.title}\n  ${p.summarySupported === false ? "Summary: NOT CONFIRMED on the page. Name the paper only; do not describe what it found or how." : `Summary (its content was found on the page): ${p.summary}`}`).join("\n")}`
      : "No specific paper, post or product of theirs could be verified. Do NOT name or describe one; refer to their area of work instead.",
    ...(labPubs.length ? [`FROM THEIR LAB OR GROUP (on a page that names them, but they are NOT confirmed as an author; if you mention one, call it their lab's or group's work, never "your paper"):\n${labPubs.map((p) => `- ${p.title}`).join("\n")}`] : []),
    `Why they fit: ${cand.alignment_rationale}`,
    `Opportunity: ${cand.opportunity_type}; eligibility: ${cand.eligibility_notes ?? "unknown"}; remote: ${cand.remote_notes ?? "unknown"}`,
  ].join("\n");
  const profile = await getAgentProfileContext(sql, run.workspace_id);
  // The writer gets the part of the user's memory and documents that relates to this one recipient, not all of it.
  const wctx = await assembleContext(sql, run.workspace_id, run.project_id, { focus: research });
  const signature = resolveSignature(project, profile);
  const attachmentProblems = await verifyAttachments(sql, o.required);
  const otherDrafts = await sql<{ to: string; body: string }[]>`select v.to_email as to, v.body_text as body from email_drafts d join draft_versions v on v.draft_id = d.id and v.version = d.current_version
      where d.project_id = ${run.project_id} and d.kind = 'initial' and d.status not in ('superseded', 'rejected') order by d.created_at desc limit 12`;
  const to = cand.email; // checked above: a verified address
  const write = async (fix: string[]) => {
    const email = await execWithEvents(sql, provider, run, scope, {
      sessionId: null,
      instructions: `${SECURITY_POLICY}\n\nYou write one individually personalized email. Use only the verified research below and facts from the USER PROFILE.\n\n${emailGuide({ kind: "initial", purpose: project.email_config.purpose, brief: project.email_config })}`,
      input: `${wctx.text}\n\n## RECIPIENT (verified by Atlas)\n${research}\n\nWrite the email body WITHOUT a sign-off or signature (Atlas appends the user's signature). Attachments that will be attached: ${o.required.map((r) => r.filename).join(", ") || "none"}.`
        + (fix.length ? `\n\n## YOUR LAST VERSION FAILED THESE CHECKS. Write it again and fix them:\n${fix.map((f) => `- ${f}`).join("\n")}` : ""),
      schema: EmailSchemaJson, schemaName: "personalized_email", model: project.execution_config.model || undefined, reasoningEffort: project.execution_config.reasoning_effort, webSearch: false,
    }, o.deps);
    const g = EmailZ.safeParse(email.output);
    if (!g.success) throw new Error("Generated email failed schema validation");
    if (await o.deps.shouldAbort?.()) throw new AIProviderError("Execution interrupted", "aborted");
    const body = signOff(g.data.body, signature);
    const validation = validateDraftContent({
      to, subject: g.data.subject, body, verifiedEmails: [to], requiredAttachmentCount: o.required.length, attachedCount: o.required.length,
      attachmentProblems, referenceTitles: verifiedPubs.map((p) => p.title), labTitles: labPubs.map((p) => p.title), targetLength: project.email_config.target_length, duplicate: dup, kind: "initial", senderFacts: g.data.profile_facts_used,
      knownAboutUser: [...wctx.used.facts, ...wctx.used.documents, signature], researchSources: [research], neverMention: wctx.used.never, userExamples: wctx.used.examples, otherDrafts,
    });
    return { g, body, validation };
  };
  let { g, body, validation } = await write([]);
  // A failed check the writer can fix (a made-up fact, a placeholder, the length) gets one rewrite with the problems named.
  // Only one: if it still fails, the email is kept for the owner to fix and is not counted as done.
  const fixable = repairable(validation);
  if (!validation.passed && fixable.length) {
    await log("draft.repair", `The email to ${cand.full_name} failed a check; writing it once more: ${fixable[0].slice(0, 160)}`, {}, "info");
    ({ g, body, validation } = await write(fixable));
  }
  const problems = validation.checks.filter((c) => c.status === "fail").map((c) => c.detail || c.name);
  // The email's evidence is the claims it actually rests on, not everything found about the person.
  const claims = claimsUsed({ to, subject: g.data.subject, body }, await sql<{ id: string; claim: string; source_title: string | null }[]>`select id, claim, source_title from research_claims
    where project_id = ${run.project_id} and contact_id = ${contactId} and verification_status = 'verified'`);
  try {
    const { draftId } = await createDraft(sql, {
      workspaceId: run.workspace_id, projectId: run.project_id, contactId, kind: "initial", to: cand.email, subject: g.data.subject, body,
      attachments: o.required.map((r) => ({ version_id: r.version_id, filename: r.filename, mime_type: r.mime_type, sha256: r.sha256 })),
      validation, rationale: g.data.rationale + (g.data.personalization_points.length ? `\nAbout them: ${g.data.personalization_points.join("; ")}` : "") + (g.data.profile_facts_used.length ? `\nAbout you: ${g.data.profile_facts_used.join("; ")}` : ""),
      supportingClaimIds: claims.map((x) => x.id), promptVersion: ctx.promptVersion, generatedBy: "ai",
    });
    await sql`update project_contacts set status = 'drafted', next_action = ${validation.passed ? "Review draft" : `Fix the draft: ${problems[0]?.slice(0, 200) ?? "a check failed"}`}
      where project_id = ${run.project_id} and contact_id = ${contactId}`;
    // A draft that failed its checks is kept (the owner can fix it) but marked: it is not one of the emails asked for yet.
    await setStage("drafted", { draftId, needs_correction: !validation.passed }, validation.passed ? null : `Needs correction: ${problems.join("; ").slice(0, 400)}`);
    const target = project.email_config.account_id && o.accounts.find((a) => a.id === project.email_config.account_id && a.status === "connected");
    if ((await autoSendIfOn(sql, run.workspace_id, draftId)) === "sent") {
      await sql`update project_contacts set next_action = 'Sending' where project_id = ${run.project_id} and contact_id = ${contactId}`;
      return;
    }
    if (validation.passed && target) await requestProviderDraft(sql, run.workspace_id, draftId, target.id);
    await log("approval.requested", `Email to ${cand.full_name} is waiting for your OK${validation.passed ? "" : " (it needs fixing first)"}`, { draftId }, validation.passed ? "info" : "warning");
  } catch (e) {
    if (e instanceof DuplicateDraftError) {
      await log("contact.duplicate_detected", `Another live draft to ${normalizeEmail(cand.email)} already exists; not creating a second.`, {}, "warning");
      return setStage("skipped", {}, "A live draft to this address already exists");
    }
    if (e instanceof PolicyError) return setStage("skipped", {}, e.message);
    throw e;
  }
}

/**
 * Research / Opportunities step: DISCOVER sourced results from the frontier → VERIFY each against its cited
 * page → store (deduped by normalized URL) → CHECKPOINT → CONTINUE. No contacts, mailboxes or drafts.
 */
async function resultsStep(
  sql: Sql, run: Run, job: Job,
  o: { ctx: Awaited<ReturnType<typeof assembleContext>>; cp: Checkpoint; provider: AIProvider; scope: AIScope; stepNo: number; log: Log; deps: StepDeps; verifier: Verifier },
) {
  const { cp, stepNo, log } = o;
  const project = o.ctx.project;
  const cfg = project.execution_config;
  const kind = project.workflow === "opportunities" ? "opportunity" : "finding";
  const noun = kind === "opportunity" ? "opportunities" : "findings";
  const check = o.verifier.finding ?? verifyFinding;

  const ctx = o.ctx;
  const [focus] = await sql`select * from discovery_frontier where project_id = ${run.project_id} and status = 'pending' order by visits, created_at limit 1`;
  const [{ known }] = await sql`select count(*)::int as known from research_items where project_id = ${run.project_id} and kind = ${kind}`;
  const recent = await sql`select title, url from research_items where project_id = ${run.project_id} and kind = ${kind} order by created_at desc limit 80`;
  const explored = await sql`select label, status from discovery_frontier where project_id = ${run.project_id} order by updated_at desc limit 30`;
  await sql`update projects set current_step = ${`Step ${stepNo}: searching${focus ? ` ${focus.label}` : ""}`} where id = ${run.project_id}`;
  await log("research.started", `Step ${stepNo}: looking for up to ${cfg.max_candidates_per_step} new ${noun}${focus ? ` in ${focus.label}` : ""}`);
  const what = kind === "opportunity"
    ? "currently open OPPORTUNITIES (postings, programs, grants, competitions…) that match the objective. Give the organization, official posting URL, deadline (YYYY-MM-DD, only if published), location and eligibility"
    : "FINDINGS that answer the objective (facts, papers, datasets, reports, tools). Each must come from a primary source";
  const input = `${ctx.text}

## TASK
Find up to MAX_RESULTS: ${cfg.max_candidates_per_step} NEW ${what}.
${focus ? `FOCUS THIS STEP ON: ${focus.label}${focus.url ? ` (${focus.url})` : ""}.` : "Pick a promising source that is not in the explored list below."}
Atlas already has ALREADY_SEEN_COUNT: ${known} results for this project. Do not return any of these (most recent shown):
${recent.map((r) => `- ${r.title} (${r.url ?? ""})`).join("\n") || "(none)"}
Sources already explored or queued:
${explored.map((r) => `- ${r.label} [${r.status}]`).join("\n") || "(none)"}
For every result give the exact page URL and a short VERBATIM quote from that page as evidence: Atlas opens the page and checks the quote.
In the summary, say what the page states, then (marked as your reading) why it matters for the objective, then what is still unknown. Do not repeat the web address in the summary.
Never invent results, deadlines or URLs. In sources_to_explore, list other sources worth searching later. Set "exhausted": true only if nothing further exists.`;

  let out: ExecuteResult;
  try {
    out = await execWithEvents(sql, o.provider, run, o.scope, { sessionId: null, instructions: `${SECURITY_POLICY}\n\nYou are the research agent for this project.`, input, schema: FindingsSchemaJson, schemaName: "research_findings", model: cfg.model || undefined, reasoningEffort: cfg.reasoning_effort, webSearch: true }, o.deps);
  } catch (e) {
    return handleProviderError(sql, run, job, e);
  }
  const parsed = FindingsZ.safeParse(out.output);
  if (!parsed.success) {
    await log("research.invalid_output", "Agent returned output that failed validation; retrying", {}, "warning");
    throw new Error("Invalid research output");
  }
  for (const raw of parsed.data.sources_to_explore.slice(0, 10)) {
    const src = FindingSourceZ.safeParse(raw);
    if (!src.success) continue;
    await sql`insert into discovery_frontier (workspace_id, project_id, kind, key, label, url)
      values (${run.workspace_id}, ${run.project_id}, 'source', ${normalizeOrg(src.data.name)}, ${src.data.name}, ${src.data.url ?? null})
      on conflict (project_id, kind, key) do nothing`;
  }

  let added = 0;
  for (const raw of parsed.data.results.slice(0, cfg.max_candidates_per_step * 2)) {
    if (await o.deps.shouldAbort?.()) break; // pause/cancel: what's stored stays
    if ((await countResults(sql, run.project_id)) >= (cp.monitor ? cp.monitor.base + cp.monitor.want : cfg.max_qualified_total)) break;
    const r = FindingZ.safeParse(raw);
    if (!r.success) { await log("research.candidate_rejected", "Discarded a result with malformed or unsourced data", { issues: r.error.issues.slice(0, 3).map((i) => i.path.join(".") + ": " + i.message) }, "warning"); continue; }
    const f = r.data;
    const key = normalizeUrl(f.url);
    const [dupe] = await sql`select 1 from research_items where project_id = ${run.project_id} and kind = ${kind} and key = ${key}`;
    if (dupe) continue; // already have it: don't spend a page fetch
    const v = await check({ url: f.url, title: f.title, evidence: f.evidence });
    const [ins] = await sql`insert into research_items (workspace_id, project_id, kind, key, title, url, summary, data, confidence, verification_status, run_id, user_status)
      values (${run.workspace_id}, ${run.project_id}, ${kind}, ${key}, ${f.title}, ${f.url}, ${f.summary},
        ${sql.json({ source_title: f.source_title, evidence: f.evidence, organization: f.organization, deadline: f.deadline, location: f.location, eligibility: f.eligibility, check: v.detail } as never)},
        ${f.confidence}, ${v.status}, ${run.id}, ${kind === "opportunity" ? "new" : null})
      on conflict (project_id, kind, key) where key is not null do nothing returning id`;
    if (!ins) continue;
    await sql`insert into research_claims (workspace_id, project_id, research_item_id, claim, source_url, source_title, evidence, confidence, verification_status)
      values (${run.workspace_id}, ${run.project_id}, ${ins.id}, ${f.title}, ${f.url}, ${f.source_title}, ${f.evidence}, ${f.confidence}, ${v.status})`;
    added++;
    await log("research.result", `${v.status === "verified" ? "Verified" : "Found (unverified)"}: ${f.title}`, { itemId: ins.id, check: v.detail }, v.status === "verified" ? "info" : "warning");
  }

  if (focus) {
    await sql`update discovery_frontier set visits = visits + 1, new_candidates = new_candidates + ${added},
      status = case when ${added} = 0 then 'exhausted' else status end, updated_at = now() where id = ${focus.id}`;
  }
  const [{ left }] = await sql`select count(*)::int as left from discovery_frontier where project_id = ${run.project_id} and status = 'pending'`;
  cp.last_summary = parsed.data.search_summary.slice(0, 1000);
  let outcome: NonNullable<Checkpoint["outcome"]>;
  if (added > 0) { outcome = "new"; cp.no_new_streak = 0; }
  else {
    cp.no_new_streak = (cp.no_new_streak ?? 0) + 1;
    outcome = (parsed.data.exhausted && left === 0) || (cp.no_new_streak >= MAX_NO_NEW_STREAK && left === 0) ? "exhausted" : "no_new";
  }
  if (outcome !== "new") await log("research.result", outcome === "exhausted" ? `No new ${noun} and nothing left to explore` : `No new ${noun} this step; ${left} source(s) left to explore`, { added, left });
  if (await blind(sql, run, cp, out, added)) return;

  // ── CHECKPOINT ── fenced like the outreach loop
  cp.step = stepNo;
  cp.qualified = await countResults(sql, run.project_id);
  cp.outcome = outcome;
  cp.exhausted = outcome === "exhausted";
  const saved = await sql`update ai_runs set step_count = ${stepNo}, checkpoint = checkpoint || ${sql.json(cp as never)}
    where id = ${run.id} and generation = ${run.generation} and status = 'running' returning id`;
  if (!saved.length) return;
  await sql`update projects set current_step = ${`Step ${stepNo} done: ${cp.qualified} verified so far`} where id = ${run.project_id}`;
  await log("checkpoint.saved", `Checkpoint saved after step ${stepNo} (${cp.qualified} verified ${noun})`, { step: stepNo });
  if (cp.monitor) {
    // A re-check ends when it found what it looks for in one go, or when a step finds nothing new: no endless searching.
    const found = cp.qualified - cp.monitor.base;
    if (found >= cp.monitor.want || outcome !== "new") return finishMonitor(sql, run, found);
  } else {
    if (cp.qualified >= cfg.max_qualified_total) return stopRun(sql, run, "completed", `Goal reached: ${cp.qualified} verified ${noun}.`, "run.completed");
    if (cp.exhausted) return stopRun(sql, run, "completed", `Nothing more to find. Ended with ${cp.qualified} of ${cfg.max_qualified_total} verified ${noun}.`, "run.exhausted", "warning", false);
  }
  await enqueue(sql, { workspaceId: run.workspace_id, projectId: run.project_id, type: "project.step", payload: { runId: run.id, generation: run.generation }, idempotencyKey: `step:${run.id}:g${run.generation}:${stepNo + 1}` });
}

/** Research records for a person, with each claim's verification status set from Atlas's own checks. */
async function saveResearch(sql: Sql, run: Run, contactId: string, cand: Candidate, v: { person: VerificationResult; email: VerificationResult; publications: (VerificationResult & { title: string; url: string })[] }) {
  const [existing] = await sql`select id from research_items where project_id = ${run.project_id} and contact_id = ${contactId} and kind = 'person' limit 1`;
  if (existing) return;
  const [item] = await sql`insert into research_items (workspace_id, project_id, contact_id, kind, title, url, summary, data, confidence, verification_status, run_id)
    values (${run.workspace_id}, ${run.project_id}, ${contactId}, 'person', ${cand.full_name + " — " + cand.organization}, ${cand.profile_url}, ${cand.alignment_rationale},
      ${sql.json({ interests: cand.research_interests, eligibility: cand.eligibility_notes, remote: cand.remote_notes, identity_check: v.person, email_check: v.email } as never)},
      ${cand.relevance_score / 100}, ${v.person.status}, ${run.id}) returning id`;
  const pubStatus = new Map(v.publications.map((p) => [p.url, p.status]));
  for (const p of cand.publications) {
    await sql`insert into research_items (workspace_id, project_id, contact_id, kind, title, url, summary, data, verification_status, run_id)
      values (${run.workspace_id}, ${run.project_id}, ${contactId}, 'publication', ${p.title}, ${p.url}, ${p.summary}, ${sql.json({ year: p.year, venue: p.venue })}, ${pubStatus.get(p.url) ?? "unverified"}, ${run.id})`;
  }
  for (const cl of cand.claims) {
    const status = cl.source_url === cand.profile_url ? v.person.status : pubStatus.get(cl.source_url) ?? "unverified";
    await sql`insert into research_claims (workspace_id, project_id, research_item_id, contact_id, claim, source_url, source_title, evidence, confidence, verification_status)
      values (${run.workspace_id}, ${run.project_id}, ${item.id}, ${contactId}, ${cl.claim}, ${cl.source_url}, ${cl.source_title}, ${cl.evidence}, ${cl.confidence}, ${status})`;
  }
  if (cand.email) {
    await sql`insert into research_claims (workspace_id, project_id, research_item_id, contact_id, claim, source_url, source_title, evidence, confidence, verification_status)
      values (${run.workspace_id}, ${run.project_id}, ${item.id}, ${contactId}, ${"Professional email: " + cand.email}, ${cand.email_source_url ?? cand.profile_url}, 'Email source',
        ${v.email.detail}, ${v.email.status === "verified" ? 1 : 0.3}, ${v.email.status})`;
  }
}

async function handleProviderError(sql: Sql, run: Run, job: Job, e: unknown) {
  if (e instanceof AIProviderError) {
    if (e.kind === "aborted") return; // pause/cancel already recorded by the user action
    if (e.kind === "rate_limit") {
      await emitEvent(sql, { workspaceId: run.workspace_id, projectId: run.project_id, runId: run.id, type: "provider.rate_limited", severity: "warning", message: `${e.message}. Progress kept; retrying in ${e.retryAfterSeconds ?? 300}s.` });
      await enqueue(sql, { workspaceId: run.workspace_id, projectId: run.project_id, type: "project.step", payload: { runId: run.id, generation: run.generation }, runAt: new Date(Date.now() + (e.retryAfterSeconds ?? 300) * 1000), idempotencyKey: `step:${run.id}:rl:${job.id}:${job.attempts}` });
      return;
    }
    if (e.name === "BudgetExceededError") return stopRun(sql, run, "paused", e.message, "budget.reached", "warning");
    if (e.kind === "usage_limit") return stopRun(sql, run, "paused", `${e.message} Progress is saved; resume when you have usage again.`, "provider.rate_limited", "warning");
    if (e.kind === "auth" || e.kind === "unavailable") return stopRun(sql, run, "paused", e.message, "provider.disconnected", "error");
  }
  throw e;
}
