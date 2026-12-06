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
    if ((m.status ?? "confirmed") === "confirmed") await sql`update profile_facts set enabled = true, status = 'confirmed', updated_at = now() where id = ${same.id}`;
    if (m.isPrivate) await sql`update profile_facts set is_private = true where id = ${same.id}`; // asked to keep it private: honoured even for a copy
    return same.id as string;
  }
  const [r] = await sql`insert into profile_facts (workspace_id, kind, section, label, value, project_id, provenance, status, is_private)
    values (${workspaceId}, ${m.kind}, ${m.section ?? "other"}, ${label}, ${value}, ${projectId}, ${m.source ?? "manual"}, ${m.status ?? "confirmed"}, ${m.isPrivate ?? false}) returning id`;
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
