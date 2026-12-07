import { memoryKey, supersede } from "./memory";
import type { Db, Sql } from "../db/client";

export const PROFILE_SECTIONS = ["personal", "education", "experience", "research", "skills", "projects", "publications", "awards", "interests", "links", "other"] as const;
export type ProfileSection = (typeof PROFILE_SECTIONS)[number];

export async function getProfile(sql: Db, workspaceId: string) {
  const [profile] = await sql`select * from user_profiles where workspace_id = ${workspaceId}`;
  const facts = await sql<{ id: string; section: ProfileSection; label: string; value: string; is_private: boolean; provenance: string; status: string }[]>`
    select * from profile_facts where workspace_id = ${workspaceId} order by section, sort_order, created_at`;
  return { profile: profile ?? { workspace_id: workspaceId }, facts };
}

export async function updateProfile(sql: Db, workspaceId: string, p: { full_name?: string; headline?: string; signature?: string; writing_preferences?: string }) {
  await sql`insert into user_profiles (workspace_id, full_name, headline, signature, writing_preferences, updated_at)
    values (${workspaceId}, ${p.full_name ?? null}, ${p.headline ?? null}, ${p.signature ?? null}, ${p.writing_preferences ?? null}, now())
    on conflict (workspace_id) do update set full_name = excluded.full_name, headline = excluded.headline,
      signature = excluded.signature, writing_preferences = excluded.writing_preferences, updated_at = now()`;
}

export async function addFact(sql: Db, workspaceId: string, f: { section: ProfileSection; label: string; value: string; is_private?: boolean; provenance?: string; status?: "confirmed" | "pending_review" }) {
  const [r] = await sql`insert into profile_facts (workspace_id, section, label, value, is_private, provenance, status, key)
    values (${workspaceId}, ${f.section}, ${f.label}, ${f.value}, ${f.is_private ?? false}, ${f.provenance ?? "manual"}, ${f.status ?? "confirmed"}, ${memoryKey("fact", f.value, f.label)}) returning id`;
  await supersede(sql, workspaceId, r.id);
  return r.id as string;
}

/** The links the profile asks for by name. Stored as confirmed facts in the "links" section, so the AI may cite them. */
export const PROFILE_LINKS = ["GitHub", "LinkedIn", "Website", "Portfolio"] as const;

/** Replaces the named links. An empty value removes that link. Values must be http(s) URLs. */
export async function saveLinks(sql: Sql, workspaceId: string, links: Record<string, string>) {
  const clean: [string, string][] = [];
  for (const name of PROFILE_LINKS) {
    const raw = (links[name] ?? "").trim();
    const url = raw && !/^https?:\/\//i.test(raw) ? `https://${raw}` : raw;
    if (url && !URL.canParse(url)) throw new Error(`${name}: that doesn't look like a link.`);
    clean.push([name, url]);
  }
  await sql.begin(async (tx) => {
    await tx`delete from profile_facts where workspace_id = ${workspaceId} and section = 'links' and label in ${tx([...PROFILE_LINKS])}`;
    for (const [name, url] of clean) if (url) await tx`insert into profile_facts (workspace_id, section, label, value) values (${workspaceId}, 'links', ${name}, ${url})`;
  });
}

/** Profile context made available to agents: confirmed, non-private facts only. */
export async function getAgentProfileContext(sql: Db, workspaceId: string) {
  const { profile, facts } = await getProfile(sql, workspaceId);
  const visible = facts.filter((f) => f.status === "confirmed" && !f.is_private);
  return {
    full_name: (profile as { full_name?: string }).full_name ?? null,
    headline: (profile as { headline?: string }).headline ?? null,
    writing_preferences: (profile as { writing_preferences?: string }).writing_preferences ?? null,
    signature: (profile as { signature?: string }).signature ?? null,
    facts: visible.map((f) => ({ section: f.section, label: f.label, value: f.value })),
  };
}

const HEADINGS: [RegExp, ProfileSection][] = [
  [/^(education|academic background)\b/i, "education"],
  [/^(research( experience)?)\b/i, "research"],
  [/^((work |professional )?experience|employment)\b/i, "experience"],
  [/^(technical )?skills\b|^technologies\b/i, "skills"],
  [/^projects?\b/i, "projects"],
  [/^publications?\b/i, "publications"],
  [/^(awards|honors|honours|achievements)\b/i, "awards"],
  [/^(interests)\b/i, "interests"],
];

/**
 * Deterministic résumé parsing into facts that require user review before use.
 * It only copies text that exists in the document — it never infers qualifications.
 */
export function parseResumeText(text: string) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const facts: { section: ProfileSection; label: string; value: string }[] = [];
  if (lines[0] && lines[0].length < 60 && !/@|http/.test(lines[0])) facts.push({ section: "personal", label: "Name", value: lines[0] });
  const emails = [...new Set(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [])];
  emails.forEach((e) => facts.push({ section: "personal", label: "Email", value: e }));
  const urls = [...new Set(text.match(/(https?:\/\/|www\.)[^\s|,;)]+|(github|linkedin)\.com\/[^\s|,;)]+/gi) ?? [])];
  urls.forEach((u) => facts.push({ section: "links", label: /github/i.test(u) ? "GitHub" : /linkedin/i.test(u) ? "LinkedIn" : "Link", value: u }));

  let section: ProfileSection | null = null;
  let buffer: string[] = [];
  const flush = () => {
    if (section && buffer.length) {
      // Group bullet lines into entries; a non-bullet line starts a new entry.
      let entry: string[] = [];
      const push = () => { if (entry.length) facts.push({ section: section!, label: entry[0].slice(0, 120), value: entry.join("\n") }); entry = []; };
      for (const l of buffer) {
        const bullet = /^[•\-*▪◦●]/.test(l);
        if (!bullet && entry.length && section !== "skills") push();
        entry.push(l.replace(/^[•\-*▪◦●]\s*/, ""));
      }
      push();
    }
    buffer = [];
  };
  for (const l of lines.slice(1)) {
    const h = l.length < 40 ? HEADINGS.find(([re]) => re.test(l)) : undefined;
    if (h) { flush(); section = h[1]; continue; }
    if (section) buffer.push(l);
  }
  flush();
  return facts;
}

export async function importResumeFacts(sql: Db, workspaceId: string, documentId: string, text: string) {
  await sql`delete from profile_facts where workspace_id = ${workspaceId} and provenance = ${"resume:" + documentId} and status = 'pending_review'`;
  const facts = parseResumeText(text);
  let i = 0;
  for (const f of facts) {
    await sql`insert into profile_facts (workspace_id, section, label, value, provenance, status, sort_order, key)
      values (${workspaceId}, ${f.section}, ${f.label}, ${f.value}, ${"resume:" + documentId}, 'pending_review', ${i++}, null)`; // a résumé lists several schools and jobs: none replaces another
  }
  return facts.length;
}
