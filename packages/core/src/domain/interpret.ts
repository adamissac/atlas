import type { Sql } from "../db/client";
import { getProvider, listAIConnections, chatGPTStatus } from "../ai/registry";
import { projectScope, runAI } from "../ai/gate";
import { BriefSchemaJson, BriefZ } from "../ai/schemas";
import { AIProviderError, type AIProvider } from "../ai/types";
import { config } from "../config";
import { listEmailAccounts } from "../email/accounts";
import { enqueue } from "../workflow/queue";
import { emitEvent } from "./events";
import { retrieveMemory } from "./memory";
import { getAgentProfileContext } from "./profile";
import { createProject, getProject, savePromptVersion, type Workflow } from "./projects";
import { SECURITY_POLICY } from "./prompt";

/** What Atlas made of a rough request. Kept beside the request itself, never in place of it. */
export interface Understanding {
  summary: string;
  assumptions: string[];
  question: string | null;
  by: "rules" | "ai";
  at: string;
  /** set when the AI could not be reached, so the page can say the reading is only a first guess */
  note?: string;
}

const CONTACT = /\b(e-?mails?|reach(ing)? out|outreach|contact|cold|intros?|introduc\w*|pitch|profs?|professors?|recruiters?|investors?|founders?|customers?|interviews?|network\w*|follow(ing)? up|labs?|mentors?)\b/i;
const LISTING = /\b(internships?|scholarships?|fellowships?|jobs?|postings?|openings?|grants?|apartments?|housing|deadlines?|apply|applications?|programs?|competitions?|hackathons?|listings?|rentals?)\b/i;
const WRITING = /\b(e-?mails?|reach(ing)? out|outreach|contact|pitch|intros?)\b/i;

/** A first reading with no AI: good enough to save the project and show something true at once. */
export function interpretBriefRules(brief: string): { workflow: Workflow; title: string; tone: string | null; understanding: Understanding } {
  const text = brief.replace(/\s+/g, " ").trim();
  const workflow: Workflow = LISTING.test(text) && !WRITING.test(text) ? "opportunities" : CONTACT.test(text) ? "outreach" : "research";
  const first = text.split(/(?<=[.!?])\s|\n/)[0].replace(/^(pls|please|can (you|u)|could (you|u)|i (want|need|wanna) (to|you to)?|help me( to)?|lets|let's)\s+/i, "");
  const cut = first.length > 60 ? first.slice(0, 60).replace(/\s+\S*$/, "") : first;
  const title = (cut.charAt(0).toUpperCase() + cut.slice(1)).replace(/[.,;:!?]+$/, "") || "New project";
  const tone = /\b(nice|kind|warm|friendly|polite|sweet)\b/i.test(text) ? "very warm, friendly and respectful" : /\b(casual|informal|chill|relaxed)\b/i.test(text) ? "casual and natural" : null;
  const kind = workflow === "outreach" ? "find people and draft emails for you to approve" : workflow === "opportunities" ? "find open listings with their deadlines and links" : "collect findings, each with a source";
  return {
    workflow, title, tone,
    understanding: { summary: `A first reading: ${kind}.`, assumptions: [], question: null, by: "rules", at: new Date().toISOString() },
  };
}

/**
 * Turns one rough request into a saved draft project. Nothing else is asked for: the AI, mailbox, name and signature
 * come from what is already connected and remembered. The project does not start; the AI reading runs as a job.
 */
export async function createProjectFromBrief(sql: Sql, workspaceId: string, userId: string | null, brief: string, o: { documentIds?: string[] } = {}) {
  const text = brief.trim();
  if (text.length < 3) throw new Error("Say what you want to do, in a sentence or a few words.");
  if (text.length > 20_000) throw new Error("That is too long for one request. Keep it under 20,000 characters, or attach the rest as a file.");
  const r = interpretBriefRules(text);
  const conns = await listAIConnections(sql, workspaceId);
  const provider = chatGPTStatus(conns).status === "connected" ? "codex_local"
    : conns.some((c) => c.provider === "openai_api" && c.status === "connected") ? "openai_api"
    : config.simulatedProviders ? "simulated" : "codex_local";
  const accounts = (await listEmailAccounts(sql, workspaceId)).filter((a) => a.status === "connected" && (provider === "simulated" || a.provider !== "mock"));
  const profile = await getAgentProfileContext(sql, workspaceId);
  const id = await createProject(sql, workspaceId, userId, {
    workflow: r.workflow, title: r.title, objective: text.slice(0, 5000), master_prompt: "",
    email_config: { account_id: accounts.length === 1 ? accounts[0].id : "", sender_name: profile.full_name ?? "", signature: profile.signature ?? "", ...(r.tone ? { tone: r.tone } : {}) } as never,
    execution_config: { provider } as never,
    documents: (o.documentIds ?? []).map((documentId) => ({ documentId, usage: "context" as const })),
  });
  await sql`update projects set brief = ${text}, understanding = ${sql.json(r.understanding as never)} where id = ${id}`;
  await enqueue(sql, { workspaceId, projectId: id, type: "project.interpret", idempotencyKey: `interpret:${id}`, priority: 4 });
  return id;
}

const TARGET_KEYS: Record<Workflow, { looking_for: string; where: string; topics: string }> = {
  outreach: { looking_for: "target_roles", where: "institutions", topics: "research_areas" },
  research: { looking_for: "topics", where: "preferred_sources", topics: "topics" },
  opportunities: { looking_for: "opportunity_types", where: "locations", topics: "fields" },
};

/** The AI reading of a request: informal wording, typos and "like the ones before" included. Changes nothing once work has started. */
export async function interpretProject(sql: Sql, workspaceId: string, projectId: string, deps: { provider?: AIProvider } = {}) {
  const p = await getProject(sql, workspaceId, projectId);
  if (!p.brief?.trim()) return;
  const [started] = await sql`select 1 from ai_runs where project_id = ${projectId} limit 1`;
  const past = await sql`select p.id, p.title, p.workflow, p.objective, p.targets, p.email_config->>'tone' as tone, p.execution_config->>'max_qualified_total' as how_many,
      (select content from prompt_versions v where v.project_id = p.id order by version desc limit 1) as instructions
    from projects p where p.workspace_id = ${workspaceId} and p.id <> ${projectId} and p.status <> 'archived' order by coalesce(p.last_activity_at, p.created_at) desc limit 8`;
  const memory = await retrieveMemory(sql, workspaceId, { projectId, focus: p.brief, facts: 8, examples: 0 });
  const profile = await getAgentProfileContext(sql, workspaceId);
  const input = [
    `## THE USER'S REQUEST (their exact words)\n${p.brief}`,
    `## ABOUT THE USER\n${[profile.headline, ...memory.facts.map((f) => `${f.label}: ${f.value}`)].filter(Boolean).join("\n") || "(nothing saved yet)"}`,
    memory.rules.length ? `## THE USER'S STANDING PREFERENCES\n${memory.rules.map((r) => `- ${r.value}`).join("\n")}` : "",
    `## THEIR PAST PROJECTS (newest first)\n${past.map((x) => `- id ${x.id} | ${x.title} | ${x.workflow} | goal: ${String(x.objective).slice(0, 300)} | looking for: ${JSON.stringify(x.targets)} | tone: ${x.tone ?? ""} | stop after: ${x.how_many ?? ""}\n  instructions: ${String(x.instructions ?? "").slice(0, 700)}`).join("\n") || "(none)"}`,
  ].filter(Boolean).join("\n\n");
  let b;
  try {
    const provider = deps.provider ?? (await getProvider(sql, workspaceId, p.execution_config.provider));
    const r = await runAI(sql, provider, projectScope(p), {
      instructions: `${SECURITY_POLICY}

You turn a rough request into a project plan. The user writes the way they text: fragments, typos, slang and shorthand ("profs" = professors, "n" = and, "hella nice" = very warm, "pls", "ur"). Work out what they mean.
- Keep their intent exactly. Do not add goals, constraints or audiences they did not ask for.
- If they point at earlier work ("like the ones we did before", "like this but for recruiters", "same as last time"), find the matching past project, copy what still applies (who, where, topics, tone, instructions) and change only what they asked to change. Set based_on_project_id.
- Fill gaps with sensible, low-risk choices and list each one in assumptions, in plain words.
- Ask a question only if two readings would lead to clearly different work and you cannot tell which they mean. Otherwise question is null.
- instructions: write them for the agent that will do the work. Say who or what to look for, what makes a good match, and (for outreach) how the emails should read. Plain sentences. Do not invent facts about the user.`,
      input, schema: BriefSchemaJson, schemaName: "project_brief", model: p.execution_config.model || undefined, reasoningEffort: "low", webSearch: false,
    });
    b = BriefZ.parse(r.output);
  } catch (e) {
    // The first reading stays; say plainly that the AI one is missing. Limits and sign-in problems are not worth retrying in a loop.
    const u = { ...(p.understanding as unknown as Understanding), note: `The AI could not read this yet (${(e as Error).message.slice(0, 160)}). This is a first guess; you can edit it.` };
    await sql`update projects set understanding = ${sql.json(u as never)} where id = ${projectId}`;
    if (e instanceof AIProviderError && ["auth", "unavailable", "usage_limit"].includes(e.kind)) return;
    throw e;
  }
  const understanding: Understanding = { summary: b.objective, assumptions: b.assumptions, question: b.question, by: "ai", at: new Date().toISOString() };
  // The reading may arrive minutes later (the Mac was off). If work has started, or the user has edited the project since
  // creating it, their version stands: only the understanding is recorded.
  const [now] = await sql`select updated_at - created_at > interval '2 seconds' as edited, workflow from projects where id = ${projectId}`;
  if (started || now.edited) {
    await sql`update projects set understanding = ${sql.json(understanding as never)} where id = ${projectId}`;
    return;
  }
  const keys = TARGET_KEYS[b.workflow];
  const targets: Record<string, string> = {};
  if (b.looking_for) targets[keys.looking_for] = b.looking_for;
  if (b.where) targets[keys.where] = b.where;
  if (b.topics) targets[keys.topics] = targets[keys.topics] ? `${targets[keys.topics]}; ${b.topics}` : b.topics;
  if (b.exclude) targets.exclusion_criteria = b.exclude;
  const exec = { ...p.execution_config, mode: b.workflow === "outreach" ? "research_and_drafts" : "research_only", ...(b.how_many && b.how_many > 0 ? { max_qualified_total: Math.min(1000, Math.round(b.how_many)) } : {}) };
  const email = { ...p.email_config, ...(b.tone ? { tone: b.tone.slice(0, 200) } : {}) };
  // updated_at is left alone on purpose: it marks the user's edits, and this is not one.
  await sql`update projects set title = ${b.title.slice(0, 200)}, workflow = ${b.workflow}, objective = ${b.objective}, targets = ${sql.json(targets)},
    execution_config = ${sql.json(exec as never)}, email_config = ${sql.json(email as never)}, understanding = ${sql.json(understanding as never)}
    where id = ${projectId} and workspace_id = ${workspaceId}`;
  // A project that only now turned out to be outreach has not yet looked through the mailbox for past contact.
  if (b.workflow === "outreach" && now.workflow !== "outreach") await (await import("../email/backfill")).startProjectBackfill(sql, workspaceId, projectId);
  if (b.instructions.trim()) await savePromptVersion(sql, workspaceId, projectId, b.instructions.trim(), "Written by Atlas from your request");
  await emitEvent(sql, { workspaceId, projectId, type: "project.understood", message: b.question ? `Atlas has a question about “${b.title}”: ${b.question}` : `Atlas read your request: ${b.title}` });
}

/**
 * The user's answer to the one question Atlas asked about a new request. It is added under their original words (which stay
 * as they were) and the request is read again. Only before work starts: after that, Instructions and Ask Atlas are the way.
 */
export async function answerProjectQuestion(sql: Sql, workspaceId: string, projectId: string, answer: string) {
  const text = answer.trim();
  if (!text) throw new Error("Write your answer first.");
  const p = await getProject(sql, workspaceId, projectId);
  const u = readUnderstanding(p);
  if (!p.brief || !u?.question) throw new Error("Atlas has no open question about this project.");
  if ((await sql`select 1 from ai_runs where project_id = ${projectId} limit 1`).length) throw new Error("This project has already started. Change it in Instructions, or tell Ask Atlas.");
  const brief = `${p.brief}\n\n(Atlas asked: ${u.question})\n${text}`.slice(0, 20_000);
  const waiting: Understanding = { ...u, question: null, by: "rules", at: new Date().toISOString(), note: undefined };
  await sql`update projects set brief = ${brief}, understanding = ${sql.json(waiting as never)} where id = ${projectId} and workspace_id = ${workspaceId}`;
  await enqueue(sql, { workspaceId, projectId, type: "project.interpret", idempotencyKey: `interpret:${projectId}:${Date.now()}`, priority: 4 });
}

/** The reading as the project page shows it. */
export function readUnderstanding(p: { understanding: Record<string, unknown> }): Understanding | null {
  const u = p.understanding as Partial<Understanding>;
  return u?.summary ? { summary: u.summary, assumptions: u.assumptions ?? [], question: u.question ?? null, by: u.by ?? "rules", at: u.at ?? "", note: u.note } : null;
}
