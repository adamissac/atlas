import type { Db } from "../db/client";
import type { ProfileSection } from "./profile";
import { keywords } from "./quality";

/**
 * What Atlas remembers about its owner. One table (profile_facts) holds every kind:
 *  fact         something true about the owner (education, a project, a link)
 *  preference   how they like things written or done
 *  instruction  a standing order ("always ask before following up")
 *  exclusion    something never to mention
 *  example      an email they approved, kept as a sample of their voice
 * project_id null = applies everywhere; set = that project only. Nothing here reaches the AI unless it is
 * confirmed, enabled and not private.
 */
export const MEMORY_KINDS = ["fact", "preference", "instruction", "exclusion", "example"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export interface MemoryItem {
  id: string; kind: MemoryKind; section: ProfileSection; label: string; value: string; project_id: string | null; project_title?: string | null;
  is_private: boolean; enabled: boolean; status: string; provenance: string; created_at: Date; updated_at: Date;
  key: string | null; superseded_by: string | null; superseded_at: Date | null;
}

/**
 * What a memory item is about, when that is one thing that can only have one current value: a GPA, a year of study,
 * a school, a major, how long emails should be, how formal. A newer confirmed item with the same key replaces the
 * older one (see supersede). Anything else (projects, skills, exclusions, examples) has no key and simply adds up.
 * Deterministic on purpose: no AI decides what the owner meant to overwrite.
 */
// The label names the thing ("GPA", "Year", "School"), or the value says it in the first person ("I'm a junior").
// Labels and values are matched separately so "Graduate research assistant" or "School project: robot arm" (values)
// don't count as a graduation date or a school.
const FACT_KEYS: [label: RegExp, value: RegExp, key: string][] = [
  [/\bgpa\b|grade point average/i, /\bgpa\b|grade point average/i, "gpa"],
  [/^(year|year of study|class year)$/i, /\b(i'?m|i am|currently|now)( a| an| in my)? (freshman|sophomore|junior|senior|(first|second|third|fourth|final)[- ]year|grad(uate)? student|phd student|masters? student|undergrad(uate)?)\b/i, "year"],
  [/^major$/i, /\b(my major|majoring in|i study|i'?m studying)\b/i, "major"],
  [/^(graduation|graduating|graduation (date|year)|expected graduation)$/i, /\b(i graduate|i'?ll graduate|i'?m graduating|graduating in|class of)\b/i, "graduation"],
  [/^location$/i, /\b(i live in|i'?m based in|i'?m moving to)\b/i, "location"],
  [/^(current )?(job|employer|role)$/i, /\b(i work at|i'?m working at|i'?m interning at|i intern at|my current (job|role))\b/i, "job"],
  [/^(school|university|college)$/i, /\b(i go to|i attend|i'?m a student at|my (school|university|college) is)\b/i, "school"],
  [/^(phone|cell|mobile)( number)?$/i, /\bmy (phone|cell|mobile)( number)?\b/i, "phone"],
];
const RULE_KEYS: [RegExp, string][] = [
  [/\b(short|shorter|longer|brief|briefer|concise|length|under \d+ words|\d+ words|one paragraph|(two|three|few) sentences)\b/i, "length"],
  [/\b(formal|casual|informal|tone|professional|relaxed)\b/i, "tone"],
  [/\b(sign[- ]?off|sign (it|them|emails?)|closing line)\b/i, "signoff"],
  [/\bfollow[- ]?ups?\b.*\b(\d+|one|two|three|a)\s*(days?|weeks?)\b|\bwait\b.*\b(days?|weeks?)\b/i, "followup_wait"],
  [/\b(greeting|start (it|them|emails?) with|open (it|them|emails?) with)\b/i, "greeting"],
];
export function memoryKey(kind: MemoryKind, text: string, label = ""): string | null {
  const t = `${label} ${text}`;
  if (kind === "fact") {
    if (text.length > 300) return null; // a paragraph about a project is not one value
    const k = FACT_KEYS.find(([byLabel, byValue]) => byLabel.test(label.trim()) || byValue.test(text.trim()));
    return k ? `fact:${k[2]}` : null;
  }
  if (kind === "preference" || kind === "instruction") {
    const hits = RULE_KEYS.filter(([re]) => re.test(t));
    return hits.length === 1 ? `rule:${hits[0][1]}` : null; // about two things at once: keep both, replace neither
  }
  return null;
}

/**
 * Switches off older confirmed items about the same thing in the same scope, newest wins. The replaced items stay
 * in Memory, marked with what replaced them, so nothing is lost and the owner can turn one back on.
 */
export async function supersede(sql: Db, workspaceId: string, id: string) {
  const [n] = await sql`select id, key, project_id, status from profile_facts where id = ${id} and workspace_id = ${workspaceId}`;
  if (!n?.key || n.status !== "confirmed") return 0;
  // Items saved before keys existed have none: work theirs out now, so a new GPA still replaces an old one.
  const unkeyed = await sql<{ id: string; kind: MemoryKind; label: string; value: string }[]>`select id, kind, label, value from profile_facts
    where workspace_id = ${workspaceId} and key is null and project_id is not distinct from ${n.project_id} and id <> ${id} and enabled and status = 'confirmed'`;
  for (const u of unkeyed) {
    const k = memoryKey(u.kind, u.value, u.label);
    if (k) await sql`update profile_facts set key = ${k} where id = ${u.id} and workspace_id = ${workspaceId}`;
  }
  const r = await sql`update profile_facts set enabled = false, superseded_by = ${id}, superseded_at = now(), updated_at = now()
    where workspace_id = ${workspaceId} and key = ${n.key} and project_id is not distinct from ${n.project_id} and id <> ${id} and enabled and status = 'confirmed' returning id`;
  return r.length;
}

/** Confirm items waiting for review (one, or all), then let each replace what it supersedes, oldest first. */
export async function confirmMemory(sql: Db, workspaceId: string, ids: string[] | "all") {
  const rows = await sql`update profile_facts set status = 'confirmed', updated_at = now() where workspace_id = ${workspaceId} and status = 'pending_review'
    ${ids === "all" ? sql`` : sql`and id = any(${ids}::uuid[])`} returning id, created_at`;
  for (const r of [...rows].sort((a, b) => +a.created_at - +b.created_at)) await supersede(sql, workspaceId, r.id);
  return rows.length;
}

/** Saves one thing to remember. Saying the same thing again updates the existing item instead of adding a twin. */
export async function remember(
  sql: Db, workspaceId: string,
  m: { kind: MemoryKind; text: string; label?: string; projectId?: string | null; section?: ProfileSection; source?: string; status?: "confirmed" | "pending_review"; isPrivate?: boolean },
) {
  const value = m.text.trim().slice(0, 8000);
  if (!value) throw new Error("Nothing to remember.");
  const label = (m.label?.trim() || value.replace(/\s+/g, " ")).slice(0, 80);
  const projectId = m.projectId ?? null;
  const [same] = await sql`select id from profile_facts where workspace_id = ${workspaceId} and kind = ${m.kind} and project_id is not distinct from ${projectId}
    and lower(value) = lower(${value}) limit 1`;
  if (same) {
    // Saying it again confirms and re-enables it. A copy that still needs checking never downgrades the one already in use.
    if ((m.status ?? "confirmed") === "confirmed") {
      await sql`update profile_facts set enabled = true, status = 'confirmed', superseded_by = null, superseded_at = null, updated_at = now() where id = ${same.id}`;
      await supersede(sql, workspaceId, same.id); // said again: it is the newest word on the subject
    }
    if (m.isPrivate) await sql`update profile_facts set is_private = true where id = ${same.id}`; // asked to keep it private: honoured even for a copy
    return same.id as string;
  }
  const [r] = await sql`insert into profile_facts (workspace_id, kind, section, label, value, project_id, provenance, status, is_private, key)
    values (${workspaceId}, ${m.kind}, ${m.section ?? "other"}, ${label}, ${value}, ${projectId}, ${m.source ?? "manual"}, ${m.status ?? "confirmed"}, ${m.isPrivate ?? false}, ${memoryKey(m.kind, value, m.label ?? "")}) returning id`;
  await supersede(sql, workspaceId, r.id);
  return r.id as string;
}

export async function listMemory(sql: Db, workspaceId: string) {
  return sql<MemoryItem[]>`select f.*, p.title as project_title from profile_facts f left join projects p on p.id = f.project_id
    where f.workspace_id = ${workspaceId} order by f.kind, f.section, f.sort_order, f.created_at`;
}

/**
 * The memory one task needs, not all of it:
 *  rules     every preference, instruction and exclusion in scope (they are short and always apply), newest first
 *  facts     links and education always, then the facts that share the most meaning with `focus`
 *  examples  the approved emails closest to `focus`
 * Without a focus, facts come back in profile order.
 */
export async function retrieveMemory(sql: Db, workspaceId: string, o: { projectId?: string | null; focus?: string; facts?: number; examples?: number } = {}) {
  const terms = keywords(o.focus ?? "", 40).map((w) => w.replace(/[^a-z0-9]/g, "")).filter((w) => w.length >= 3);
  const query = terms.join(" | ");
  const rows = await sql<(MemoryItem & { rank: number })[]>`
    select f.*, ${query ? sql`ts_rank(f.tsv, to_tsquery('english', ${query}))` : sql`0`}::float as rank
    from profile_facts f
    where f.workspace_id = ${workspaceId} and f.status = 'confirmed' and f.enabled and not f.is_private
      and (f.project_id is null or f.project_id = ${o.projectId ?? null})
    order by f.section, f.sort_order, f.created_at`;
  const rules = rows.filter((r) => ["preference", "instruction", "exclusion"].includes(r.kind)).sort((a, b) => +b.updated_at - +a.updated_at);
  const all = rows.filter((r) => r.kind === "fact");
  const limit = o.facts ?? (query ? 14 : all.length); // with nothing to rank against, every fact goes: the caller is told it is the whole profile
  const always = all.filter((f) => f.section === "links" || f.section === "personal").concat(all.filter((f) => f.section === "education").slice(0, 2));
  const rest = all.filter((f) => !always.includes(f));
  const ranked = query ? [...rest].sort((a, b) => b.rank - a.rank) : rest;
  const facts = [...always, ...ranked.slice(0, Math.max(0, limit - always.length))];
  const ex = rows.filter((r) => r.kind === "example");
  const examples = (query ? [...ex].sort((a, b) => b.rank - a.rank || +b.updated_at - +a.updated_at) : [...ex].sort((a, b) => +b.updated_at - +a.updated_at)).slice(0, o.examples ?? 2);
  return { rules, facts, examples, total: all.length };
}
