import { z } from "zod";

/**
 * JSON Schemas for structured outputs (OpenAI strict mode: every property required, no extra properties;
 * optional values are expressed as nullable) plus matching zod validators — the model's output is untrusted
 * and is always re-validated server-side before anything is persisted.
 */

const str = { type: "string" } as const;
const nstr = { type: ["string", "null"] } as const;
const num = { type: "number" } as const;
const obj = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });

export const ResearchSchemaJson = obj({
  search_summary: str,
  exhausted: { type: "boolean", description: "true if no further qualified candidates can be found for these criteria" },
  sources_to_explore: {
    type: "array",
    description: "institutions or labs worth exploring in later steps (not yet covered)",
    items: obj({ kind: { type: "string", enum: ["institution", "lab"] }, name: str, url: nstr }),
  },
  candidates: {
    type: "array",
    items: obj({
      full_name: str,
      organization: str,
      department: nstr,
      role: nstr,
      profile_url: { ...str, description: "official faculty/lab/company page" },
      email: { ...nstr, description: "ONLY an address published on an official page; null if not found" },
      email_source_url: nstr,
      research_interests: { type: "array", items: str },
      publications: { type: "array", items: obj({ title: str, url: str, year: { type: ["integer", "null"] }, venue: nstr, summary: str }) },
      claims: {
        type: "array",
        items: obj({ claim: str, source_url: str, source_title: nstr, evidence: { ...str, description: "short quote or paraphrase from the source" }, confidence: num }),
      },
      relevance_score: { ...num, description: "0-100" },
      alignment_rationale: str,
      eligibility_notes: nstr,
      remote_notes: nstr,
      opportunity_type: { type: "string", enum: ["confirmed", "speculative"] },
    }),
  },
});

const Claim = z.object({ claim: z.string().min(1), source_url: z.string().url(), source_title: z.string().nullable(), evidence: z.string(), confidence: z.number().min(0).max(1) });
/** Keep the valid items of a list and drop the rest: one bad claim or paper link shouldn't discard a whole person. */
const validItems = <T extends z.ZodTypeAny>(item: T) =>
  z.array(z.unknown()).transform((xs) => xs.flatMap((x) => { const r = item.safeParse(x); return r.success ? [r.data as z.infer<T>] : []; }));
const Publication = z.object({ title: z.string(), url: z.string().url(), year: z.number().int().nullable(), venue: z.string().nullable(), summary: z.string() });
export const CandidateZ = z.object({
  full_name: z.string().min(2),
  organization: z.string().min(1),
  department: z.string().nullable(),
  role: z.string().nullable(),
  profile_url: z.string().url(),
  email: z.string().email().nullable(),
  email_source_url: z.string().url().nullable(),
  research_interests: z.array(z.string()),
  publications: validItems(Publication),
  claims: validItems(Claim),
  relevance_score: z.number().min(0).max(100),
  alignment_rationale: z.string(),
  eligibility_notes: z.string().nullable(),
  remote_notes: z.string().nullable(),
  opportunity_type: z.enum(["confirmed", "speculative"]),
});
export type Candidate = z.infer<typeof CandidateZ>;
export const SourceZ = z.object({ kind: z.enum(["institution", "lab"]), name: z.string().min(2).max(200), url: z.string().url().nullable().optional() });
export const ResearchZ = z.object({
  search_summary: z.string(),
  exhausted: z.boolean(),
  sources_to_explore: z.array(z.unknown()).optional().default([]),
  candidates: z.array(z.unknown()),
});

/** Research and Opportunities projects: sourced results, no people/contact schema. */
export const FindingsSchemaJson = obj({
  search_summary: str,
  exhausted: { type: "boolean", description: "true if nothing further worth finding remains for this objective" },
  sources_to_explore: {
    type: "array",
    description: "websites, databases or sub-topics worth searching in later steps (not yet covered)",
    items: obj({ name: str, url: nstr }),
  },
  results: {
    type: "array",
    items: obj({
      title: str,
      summary: { ...str, description: "what this is and why it matters for the objective" },
      url: { ...str, description: "the primary source page (official posting, paper, dataset, report)" },
      source_title: nstr,
      evidence: { ...str, description: "a short verbatim quote from that page that supports the result" },
      confidence: { ...num, description: "0-1" },
      organization: { ...nstr, description: "opportunities: who offers it" },
      deadline: { ...nstr, description: "opportunities: application deadline as YYYY-MM-DD if published, else null" },
      location: { ...nstr, description: "opportunities: place or 'remote'" },
      eligibility: nstr,
    }),
  },
});
export const FindingZ = z.object({
  title: z.string().min(2).max(300),
  summary: z.string().max(3000),
  url: z.string().url().refine((u) => /^https?:/i.test(u), "http(s) only"),
  source_title: z.string().max(300).nullable(),
  evidence: z.string().max(1000),
  confidence: z.number().min(0).max(1),
  organization: z.string().max(200).nullable(),
  deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().catch(null),
  location: z.string().max(200).nullable(),
  eligibility: z.string().max(1000).nullable(),
});
export type Finding = z.infer<typeof FindingZ>;
export const FindingSourceZ = z.object({ name: z.string().min(2).max(200), url: z.string().url().nullable().optional() });
export const FindingsZ = z.object({
  search_summary: z.string(),
  exhausted: z.boolean(),
  sources_to_explore: z.array(z.unknown()).optional().default([]),
  results: z.array(z.unknown()),
});

export const EmailSchemaJson = obj({
  subject: str,
  body: { ...str, description: "plain text email body, without signature placeholder brackets" },
  personalization_points: { type: "array", items: str },
  profile_facts_used: { type: "array", items: str, description: "exact profile facts relied on" },
  rationale: str,
});
export const EmailZ = z.object({
  subject: z.string().min(3).max(200),
  body: z.string().min(50).max(6000),
  personalization_points: z.array(z.string()),
  profile_facts_used: z.array(z.string()),
  rationale: z.string(),
});
export type GeneratedEmail = z.infer<typeof EmailZ>;

export const ChatSchemaJson = obj({
  reply: str,
  suggested_permanent_change: { ...nstr, description: "if the user asked to permanently change project configuration, a concise description; else null" },
});
export const ChatZ = z.object({ reply: z.string(), suggested_permanent_change: z.string().nullable() });

/** Parse JSON from a model's final message, tolerating code fences. */
export function parseJsonOutput(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(t);
  } catch {
    const start = t.indexOf("{");
    const end = t.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(t.slice(start, end + 1));
    throw new Error("Model output was not valid JSON");
  }
}
