import type { Sql } from "../db/client";
import { getProvider } from "../ai/registry";
import { estimateCost } from "../ai/openai";
import { CandidateZ, EmailSchemaJson, EmailZ, ResearchSchemaJson, ResearchZ, type Candidate } from "../ai/schemas";
import { AIProviderError, type AIProvider, type ExecuteRequest, type ExecuteResult } from "../ai/types";
import { linkProjectContact, upsertContact } from "../domain/contacts";
import { checkDuplicateOutreach } from "../domain/dedupe";
import { getRequiredAttachments, verifyAttachments } from "../domain/documents";
import { createDraft, DuplicateDraftError, validateDraftContent } from "../domain/drafts";
import { emitEvent } from "../domain/events";
import { normalizeEmail } from "../domain/normalize";
import { requestProviderDraft } from "../domain/outbox";
import { assembleContext, SECURITY_POLICY } from "../domain/prompt";
import { getAgentProfileContext } from "../domain/profile";
import { getEmailAccount, listEmailAccounts, providerFor } from "../email/accounts";
import { verifyEmailOnPage, verifyNameOnPage, type VerificationResult } from "../research/verify";
import { enqueue, type Job } from "./queue";
import { stopRun } from "./runs";

export interface Verifier {
  email(email: string, url: string | null): Promise<VerificationResult>;
  name(name: string, url: string): Promise<VerificationResult>;
}
export const webVerifier: Verifier = { email: verifyEmailOnPage, name: verifyNameOnPage };
/** Used only with the simulated provider, whose example.edu pages do not exist. Clearly labelled. */
export const simulatedVerifier: Verifier = {
  email: async () => ({ status: "verified", detail: "Simulated verification (test data)" }),
  name: async () => ({ status: "verified", detail: "Simulated verification (test data)" }),
};

export interface StepDeps {
  verifier?: Verifier;
  provider?: AIProvider;
  /** called while the provider runs; returning true interrupts the turn (pause/cancel) */
  shouldAbort?: () => Promise<boolean>;
}

interface Checkpoint { step: number; seen: string[]; qualified: number; exhausted: boolean; last_summary?: string; started_at?: string }

async function recordUsage(sql: Sql, run: Record<string, any>, r: ExecuteResult) {
  const cost = run.provider === "openai_api" ? estimateCost(r.model, r.usage, r.toolCalls) : null;
  await sql`insert into usage_records (workspace_id, project_id, run_id, provider, model, input_tokens, output_tokens, cached_tokens, reasoning_tokens, tool_calls, estimated_cost_usd, usage_source, duration_ms)
    values (${run.workspace_id}, ${run.project_id}, ${run.id}, ${run.provider}, ${r.model}, ${r.usage?.input_tokens ?? null}, ${r.usage?.output_tokens ?? null},
      ${r.usage?.cached_tokens ?? null}, ${r.usage?.reasoning_tokens ?? null}, ${r.toolCalls}, ${cost}, ${r.usageSource}, ${r.durationMs})`;
}

async function budgetStatus(sql: Sql, run: Record<string, any>, cfg: { budget_usd: number; token_budget: number }) {
  const [u] = await sql`select coalesce(sum(estimated_cost_usd),0)::float as cost, coalesce(sum(coalesce(input_tokens,0)+coalesce(output_tokens,0)),0)::bigint as tokens,
      bool_or(estimated_cost_usd is null and usage_source <> 'unavailable') as unpriced
    from usage_records where project_id = ${run.project_id}`;
  const [ws] = await sql`select settings from workspaces where id = ${run.workspace_id}`;
  const [day] = await sql`select coalesce(sum(estimated_cost_usd),0)::float as cost from usage_records where workspace_id = ${run.workspace_id} and created_at > now() - interval '24 hours'`;
  const [month] = await sql`select coalesce(sum(estimated_cost_usd),0)::float as cost from usage_records where workspace_id = ${run.workspace_id} and created_at > date_trunc('month', now())`;
  const s = (ws?.settings ?? {}) as { daily_budget_usd?: number; monthly_budget_usd?: number };
  if (run.provider === "openai_api") {
    if (!(cfg.budget_usd > 0)) return "No spending budget set for this project. Set a budget in project settings before using the paid OpenAI API.";
    if (u.unpriced) return "Model pricing is unknown, so spending cannot be enforced. Add the model's price in Settings.";
    if (u.cost >= cfg.budget_usd) return `Project budget reached ($${u.cost.toFixed(2)} of $${cfg.budget_usd.toFixed(2)}).`;
    if (s.daily_budget_usd && day.cost >= s.daily_budget_usd) return `Daily spending cap reached ($${day.cost.toFixed(2)}).`;
    if (s.monthly_budget_usd && month.cost >= s.monthly_budget_usd) return `Monthly spending cap reached ($${month.cost.toFixed(2)}).`;
  }
  if (cfg.token_budget > 0 && Number(u.tokens) >= cfg.token_budget) return `Token budget reached (${u.tokens} tokens).`;
  return null;
}

async function execWithEvents(sql: Sql, provider: AIProvider, run: Record<string, any>, req: Omit<ExecuteRequest, "onEvent" | "signal">, deps: StepDeps) {
  const ac = new AbortController();
  let lastEmit = 0;
  const poll = setInterval(async () => {
    try { if (await deps.shouldAbort?.()) ac.abort(); } catch { /* ignore */ }
  }, 3000);
  try {
    const r = await provider.execute({
      ...req,
      signal: ac.signal,
      onEvent: async (e) => {
        const now = Date.now();
        if (e.type === "agent.plan" && now - lastEmit < 2000) return;
        lastEmit = now;
        await emitEvent(sql, { workspaceId: run.workspace_id, projectId: run.project_id, runId: run.id, type: e.type, message: e.message, metadata: e.metadata, severity: e.type === "agent.error" ? "warning" : "debug" });
      },
    });
    await recordUsage(sql, run, r);
    return r;
  } finally {
    clearInterval(poll);
  }
}

/**
 * One recoverable unit of the goal loop: RECONCILE → PLAN → RESEARCH → PERSONALIZE → QUEUE → CHECKPOINT → CONTINUE.
 * Safe to re-run after a crash: every write is idempotent or protected by a unique constraint.
 */
export async function runProjectStep(sql: Sql, job: Job, deps: StepDeps = {}): Promise<void> {
  const runId = job.payload.runId as string;
  const [run] = await sql`select * from ai_runs where id = ${runId}`;
  if (!run || !["queued", "running"].includes(run.status)) return; // paused/cancelled/finished: nothing to do
  const ctx0 = await assembleContext(sql, run.workspace_id, run.project_id);
  const project = ctx0.project;
  const cfg = project.execution_config;
  const cp: Checkpoint = { step: 0, seen: [], qualified: 0, exhausted: false, ...(run.checkpoint ?? {}) };
  if (project.status !== "active") return stopRun(sql, run, "paused", "Project is not active", "project.paused");

  if (run.status === "queued") {
    await sql`update ai_runs set status = 'running', started_at = coalesce(started_at, now()) where id = ${run.id}`;
    cp.started_at ??= new Date().toISOString();
  }

  // ── STOP CONDITIONS ──
  if (run.step_count >= cfg.max_steps_per_run) return stopRun(sql, run, "completed", `Step limit reached (${cfg.max_steps_per_run} steps).`, "run.completed");
  if (cp.qualified >= cfg.max_qualified_total) return stopRun(sql, run, "completed", `Goal reached: ${cp.qualified} qualified candidates.`, "run.completed");
  if (cp.started_at && Date.now() - Date.parse(cp.started_at) > cfg.max_runtime_minutes * 60_000) return stopRun(sql, run, "paused", `Execution window ended (${cfg.max_runtime_minutes} min). Resume to continue.`, "run.window_ended");
  const budget = await budgetStatus(sql, run, cfg);
  if (budget) return stopRun(sql, run, "paused", budget, "budget.reached", "warning");

  let provider: AIProvider;
  try {
    provider = deps.provider ?? (await getProvider(sql, run.workspace_id, run.provider));
  } catch (e) {
    return stopRun(sql, run, "paused", (e as Error).message, "provider.disconnected", "error");
  }
  const verifier = deps.verifier ?? (provider.id === "simulated" ? simulatedVerifier : webVerifier);
  const step = run.step_count + 1;
  const log = (type: string, message: string, metadata: Record<string, unknown> = {}, severity: "info" | "warning" | "error" | "debug" = "info") =>
    emitEvent(sql, { workspaceId: run.workspace_id, projectId: run.project_id, runId: run.id, type, message, metadata, severity });

  // ── RECONCILE ── keep mailbox state fresh before deciding anything about outreach
  const accounts = (await listEmailAccounts(sql, run.workspace_id)).filter((a) => a.status === "connected");
  for (const a of accounts) {
    await enqueue(sql, { workspaceId: run.workspace_id, type: "mail.sync", payload: { accountId: a.id }, idempotencyKey: `sync:${a.id}:${Math.floor(Date.now() / 600_000)}`, priority: 50 });
  }

  // ── PLAN + RESEARCH ──
  const temp = await sql`select id, content from agent_messages where project_id = ${run.project_id} and kind = 'temporary_instruction' and status in ('new','consumed') and created_at > ${run.created_at} order by created_at`;
  const ctx = temp.length ? await assembleContext(sql, run.workspace_id, run.project_id, { temporaryInstructions: temp.map((t) => t.content) }) : ctx0;
  await sql`update projects set current_step = ${`Step ${step}: researching`} where id = ${run.project_id}`;
  await log("research.started", `Step ${step}: searching for up to ${cfg.max_candidates_per_step} new candidates`);
  const input = `${ctx.text}

## TASK
Find up to MAX_CANDIDATES: ${cfg.max_candidates_per_step} NEW candidates that satisfy the target criteria and the master prompt.
Do not return anyone in this already-researched list (ALREADY_SEEN_COUNT: ${cp.seen.length}):
${cp.seen.slice(-200).map((s) => `- ${s}`).join("\n") || "(none)"}
For every candidate include source URLs for each claim. Set "exhausted": true only if you believe no further qualified candidates exist.`;

  let research: ExecuteResult;
  try {
    research = await execWithEvents(sql, provider, run, { sessionId: run.provider_session_id, instructions: `${SECURITY_POLICY}\n\nYou are the research agent for this project.`, input, schema: ResearchSchemaJson, schemaName: "research_candidates", model: cfg.model || undefined, reasoningEffort: cfg.reasoning_effort, webSearch: true }, deps);
  } catch (e) {
    return handleProviderError(sql, run, job, e);
  }
  if (research.sessionId && research.sessionId !== run.provider_session_id) {
    await sql`update ai_runs set provider_session_id = ${research.sessionId} where id = ${run.id}`;
  }
  const parsed = ResearchZ.safeParse(research.output);
  if (!parsed.success) {
    await log("research.invalid_output", "Agent returned output that failed validation; retrying", {}, "warning");
    throw new Error("Invalid research output");
  }
  if (temp.length) await sql`update agent_messages set status = 'consumed' where id in ${sql(temp.map((t) => t.id))} and status = 'new'`;

  const minRelevance = Number(project.targets?.min_relevance || 60);
  const required = await getRequiredAttachments(sql, run.project_id);
  let qualifiedThisStep = 0;

  try {
    for (const raw of parsed.data.candidates.slice(0, cfg.max_candidates_per_step)) {
      if (await deps.shouldAbort?.()) throw new AIProviderError("Execution interrupted", "aborted");
      if (cp.qualified + qualifiedThisStep >= cfg.max_qualified_total) break;
      const remainingBudget = await budgetStatus(sql, run, cfg);
      if (remainingBudget) {
        cp.qualified += qualifiedThisStep;
        await sql`update ai_runs set checkpoint = ${sql.json(cp as never)} where id = ${run.id}`;
        return stopRun(sql, run, "paused", remainingBudget, "budget.reached", "warning");
      }
      const c = CandidateZ.safeParse(raw);
      if (!c.success) { await log("research.candidate_rejected", "Discarded a candidate with malformed or unsourced data", { issues: c.error.issues.slice(0, 3).map((i) => i.path.join(".") + ": " + i.message) }, "warning"); continue; }
      const cand = c.data;
      if (cp.seen.includes(cand.full_name)) continue;
      if (await processCandidate(sql, run, project, ctx, provider, cand, { minRelevance, required, verifier, accounts, log, deps })) qualifiedThisStep++;
      cp.seen.push(cand.full_name); // only after the candidate is fully processed, so a crash re-processes it idempotently
    }
  } catch (e) {
    // Save partial progress before pausing/deferring so nothing completed is repeated.
    cp.qualified += qualifiedThisStep;
    await sql`update ai_runs set checkpoint = ${sql.json(cp as never)} where id = ${run.id}`;
    return handleProviderError(sql, run, job, e);
  }

  // ── CHECKPOINT ──
  cp.step = step;
  cp.qualified += qualifiedThisStep;
  cp.exhausted = parsed.data.exhausted || parsed.data.candidates.length === 0;
  cp.last_summary = parsed.data.search_summary.slice(0, 1000);
  await sql`update ai_runs set step_count = ${step}, checkpoint = ${sql.json(cp as never)} where id = ${run.id}`;
  await sql`update projects set current_step = ${`Step ${step} complete — ${cp.qualified} qualified so far`} where id = ${run.project_id}`;
  await log("checkpoint.saved", `Checkpoint saved after step ${step} (${cp.seen.length} researched, ${cp.qualified} qualified)`, { step });

  // ── CONTINUE / STOP ──
  const [fresh] = await sql`select status from ai_runs where id = ${run.id}`;
  if (fresh.status !== "running") return;
  if (cp.exhausted) return stopRun(sql, run, "completed", "No further qualified opportunities found for these criteria.", "run.completed");
  await enqueue(sql, { workspaceId: run.workspace_id, projectId: run.project_id, type: "project.step", payload: { runId: run.id }, idempotencyKey: `step:${run.id}:${step + 1}` });
}

async function processCandidate(
  sql: Sql, run: Record<string, any>, project: Awaited<ReturnType<typeof assembleContext>>["project"], ctx: Awaited<ReturnType<typeof assembleContext>>,
  provider: AIProvider, cand: Candidate,
  o: { minRelevance: number; required: Awaited<ReturnType<typeof getRequiredAttachments>>; verifier: Verifier; accounts: { id: string; provider: string; email: string; status: string }[]; log: (t: string, m: string, md?: Record<string, unknown>, s?: "info" | "warning" | "error" | "debug") => Promise<unknown>; deps: StepDeps },
): Promise<boolean> {
  const { log } = o;
  // ── VERIFY (independently of the model) ──
  const identity = await o.verifier.name(cand.full_name, cand.profile_url);
  const emailCheck = cand.email ? await o.verifier.email(cand.email, cand.email_source_url) : { status: "unverified" as const, detail: "No published address found by the agent." };
  const qualified = cand.relevance_score >= o.minRelevance && identity.status !== "unverified";

  const { contactId, existed, organizationId } = await upsertContact(sql, run.workspace_id, {
    fullName: cand.full_name, organization: cand.organization, department: cand.department, role: cand.role, profileUrl: cand.profile_url,
    email: cand.email, emailSourceUrl: cand.email_source_url, emailVerified: emailCheck.status === "verified", researchInterests: cand.research_interests,
  });
  await log(existed ? "contact.duplicate_detected" : "contact.discovered", `${existed ? "Known contact" : "Discovered"}: ${cand.full_name} (${cand.organization}) — relevance ${Math.round(cand.relevance_score)}`, { contactId, identity: identity.status, email: emailCheck.status });

  // research record (idempotent per project/contact/url)
  const [existingItem] = await sql`select id from research_items where project_id = ${run.project_id} and contact_id = ${contactId} and kind = 'person' limit 1`;
  const itemId = existingItem?.id ?? (await sql`insert into research_items (workspace_id, project_id, contact_id, kind, title, url, summary, data, confidence, verification_status, run_id)
    values (${run.workspace_id}, ${run.project_id}, ${contactId}, 'person', ${cand.full_name + " — " + cand.organization}, ${cand.profile_url}, ${cand.alignment_rationale},
      ${sql.json({ interests: cand.research_interests, eligibility: cand.eligibility_notes, remote: cand.remote_notes, identity_check: identity, email_check: emailCheck } as never)},
      ${cand.relevance_score / 100}, ${identity.status}, ${run.id}) returning id`)[0].id;
  if (!existingItem) {
    for (const p of cand.publications) {
      await sql`insert into research_items (workspace_id, project_id, contact_id, kind, title, url, summary, data, verification_status, run_id)
        values (${run.workspace_id}, ${run.project_id}, ${contactId}, 'publication', ${p.title}, ${p.url}, ${p.summary}, ${sql.json({ year: p.year, venue: p.venue })}, 'unverified', ${run.id})`;
    }
    for (const cl of cand.claims) {
      await sql`insert into research_claims (workspace_id, project_id, research_item_id, contact_id, claim, source_url, source_title, evidence, confidence, verification_status)
        values (${run.workspace_id}, ${run.project_id}, ${itemId}, ${contactId}, ${cl.claim}, ${cl.source_url}, ${cl.source_title}, ${cl.evidence}, ${cl.confidence},
          ${cl.source_url === cand.profile_url ? identity.status : "unverified"})`;
    }
    if (cand.email) {
      await sql`insert into research_claims (workspace_id, project_id, research_item_id, contact_id, claim, source_url, source_title, evidence, confidence, verification_status)
        values (${run.workspace_id}, ${run.project_id}, ${itemId}, ${contactId}, ${"Professional email: " + cand.email}, ${cand.email_source_url ?? cand.profile_url}, 'Email source',
          ${emailCheck.detail}, ${emailCheck.status === "verified" ? 1 : 0.3}, ${emailCheck.status})`;
    }
  }
  await linkProjectContact(sql, run.project_id, contactId, {
    status: qualified ? "qualified" : "discovered", relevance: cand.relevance_score, alignment: cand.alignment_rationale, eligibility: cand.eligibility_notes,
    remote: cand.remote_notes, opportunityType: cand.opportunity_type,
    nextAction: !qualified ? `Below threshold or identity unverified (${identity.detail})` : emailCheck.status !== "verified" ? `Email not verified: ${emailCheck.detail}` : null,
  });
  if (qualified) await log("contact.verified", `${cand.full_name}: identity ${identity.status}; email ${emailCheck.status}`, { contactId });
  if (!qualified) return false;

  // ── PERSONALIZE ──
  if (project.execution_config.mode === "research_only" || !cand.email || emailCheck.status !== "verified") return true;
  const mailboxProviders = await Promise.all(o.accounts.map(async (a) => ({ label: a.provider === "mock" ? "Simulated mailbox" : `Gmail ${a.email}`, provider: providerFor(sql, await getEmailAccount(sql, run.workspace_id, a.id)) })));
  const dup = await checkDuplicateOutreach(sql, run.workspace_id, cand.email, { providers: mailboxProviders, orgId: organizationId });
  if (!dup.allowed) {
    await sql`update project_contacts set status = 'existing_relationship', next_action = ${"Existing relationship: " + dup.blockers[0]} where project_id = ${run.project_id} and contact_id = ${contactId}`;
    await log("contact.duplicate_detected", `Skipped drafting for ${cand.full_name}: ${dup.blockers[0]}`, { contactId }, "warning");
    return true;
  }

  const profile = await getAgentProfileContext(sql, run.workspace_id);
  const pub = cand.publications[0];
  let email: ExecuteResult;
  try {
    email = await execWithEvents(sql, provider, run, {
      sessionId: null,
      instructions: `${SECURITY_POLICY}\n\nYou write one individually personalized email. Use only verified research below and facts from the USER PROFILE.`,
      input: `${ctx.text}\n\n## RECIPIENT (verified research)\nRECIPIENT_NAME: ${cand.full_name}\nRole: ${cand.role ?? ""}, ${cand.department ?? ""}, ${cand.organization}\nInterests: ${cand.research_interests.join(", ")}\nPAPER_TITLE: ${pub?.title ?? "(none)"}\nPaper summary: ${pub?.summary ?? ""}\nAlignment: ${cand.alignment_rationale}\nOpportunity: ${cand.opportunity_type}; eligibility: ${cand.eligibility_notes ?? "unknown"}; remote: ${cand.remote_notes ?? "unknown"}\n\nWrite the email body WITHOUT a signature block (Atlas appends the user's signature). Required attachments that will be attached: ${o.required.map((r) => r.filename).join(", ") || "none"}.`,
      schema: EmailSchemaJson, schemaName: "personalized_email", model: project.execution_config.model || undefined, reasoningEffort: project.execution_config.reasoning_effort, webSearch: false,
    }, o.deps);
  } catch (e) {
    if (e instanceof AIProviderError && ["rate_limit", "usage_limit", "auth", "aborted"].includes(e.kind)) throw e;
    await log("draft.generation_failed", `Could not generate email for ${cand.full_name}: ${(e as Error).message}`, {}, "warning");
    return true;
  }
  const g = EmailZ.safeParse(email.output);
  if (!g.success) { await log("draft.generation_failed", `Generated email for ${cand.full_name} failed schema validation`, {}, "warning"); return true; }
  if (await o.deps.shouldAbort?.()) throw new AIProviderError("Execution interrupted", "aborted");
  const signature = (project.email_config.signature || profile.signature || "").trim();
  const body = signature ? `${g.data.body.trim()}\n\n${signature}` : g.data.body.trim();
  const attachmentProblems = await verifyAttachments(sql, o.required);
  const validation = validateDraftContent({
    to: cand.email, subject: g.data.subject, body, verifiedEmails: [cand.email], requiredAttachmentCount: o.required.length, attachedCount: o.required.length,
    attachmentProblems, referenceTitles: cand.publications.map((p) => p.title), targetLength: project.email_config.target_length, duplicate: dup, kind: "initial",
  });
  const claims = await sql`select id from research_claims where project_id = ${run.project_id} and contact_id = ${contactId}`;
  try {
    const { draftId } = await createDraft(sql, {
      workspaceId: run.workspace_id, projectId: run.project_id, contactId, kind: "initial", to: cand.email, subject: g.data.subject, body,
      attachments: o.required.map((r) => ({ version_id: r.version_id, filename: r.filename, mime_type: r.mime_type, sha256: r.sha256 })),
      validation, rationale: g.data.rationale + (g.data.personalization_points.length ? `\nPersonalization: ${g.data.personalization_points.join("; ")}` : ""),
      supportingClaimIds: claims.map((x) => x.id), promptVersion: ctx.promptVersion, generatedBy: "ai",
    });
    await sql`update project_contacts set status = 'drafted', next_action = 'Review draft' where project_id = ${run.project_id} and contact_id = ${contactId}`;
    const target = project.email_config.account_id && o.accounts.find((a) => a.id === project.email_config.account_id);
    if (validation.passed && target) {
      await requestProviderDraft(sql, run.workspace_id, draftId, target.id);
    }
    await log("approval.requested", `Draft for ${cand.full_name} is waiting for your approval${validation.passed ? "" : " (validation issues)"}`, { draftId }, validation.passed ? "info" : "warning");
  } catch (e) {
    if (e instanceof DuplicateDraftError) await log("contact.duplicate_detected", `Another live draft to ${normalizeEmail(cand.email)} already exists; not creating a second.`, {}, "warning");
    else throw e;
  }
  return true;
}

async function handleProviderError(sql: Sql, run: Record<string, any>, job: Job, e: unknown) {
  if (e instanceof AIProviderError) {
    if (e.kind === "aborted") return; // pause/cancel already recorded by the user action
    if (e.kind === "rate_limit") {
      await emitEvent(sql, { workspaceId: run.workspace_id, projectId: run.project_id, runId: run.id, type: "provider.rate_limited", severity: "warning", message: `${e.message}. Checkpoint kept; retrying in ${e.retryAfterSeconds ?? 300}s.` });
      await enqueue(sql, { workspaceId: run.workspace_id, projectId: run.project_id, type: "project.step", payload: { runId: run.id }, runAt: new Date(Date.now() + (e.retryAfterSeconds ?? 300) * 1000), idempotencyKey: `step:${run.id}:rl:${job.id}:${job.attempts}` });
      return;
    }
    if (e.kind === "usage_limit") return stopRun(sql, run, "paused", `${e.message} Progress is checkpointed; resume when your usage resets.`, "provider.rate_limited", "warning");
    if (e.kind === "auth" || e.kind === "unavailable") return stopRun(sql, run, "paused", e.message, "provider.disconnected", "error");
  }
  throw e;
}
