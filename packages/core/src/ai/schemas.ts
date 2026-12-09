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
    description: "organizations worth exploring in later steps, not yet covered (institution = university, company or fund; lab = a lab or team inside one)",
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
  // A small model sometimes answers on a 0-1 scale (0.91 for 91); read that as a percentage.
  relevance_score: z.number().min(0).max(100).transform((n) => (n > 0 && n <= 1 ? n * 100 : n)),
  alignment_rationale: z.string(),
  eligibility_notes: z.string().nullable(),
  remote_notes: z.string().nullable(),
  opportunity_type: z.enum(["confirmed", "speculative"]),
});
export type Candidate = z.infer<typeof CandidateZ>;

/** The second, closer look at one person (B04): their own recent work, only once Atlas knows it will write to them. */
export const PersonResearchSchemaJson = obj({
  research_interests: { type: "array", items: str },
  publications: { type: "array", description: "up to 3 of the person's OWN recent papers, posts, products or talks (they are an author); not their lab's work by others", items: obj({ title: str, url: str, year: { type: ["integer", "null"] }, venue: nstr, summary: str }) },
  claims: {
    type: "array",
    items: obj({ claim: str, source_url: str, source_title: nstr, evidence: { ...str, description: "short quote or paraphrase from the source" }, confidence: num }),
  },
  alignment_rationale: str,
});
export const PersonResearchZ = z.object({
  research_interests: z.array(z.string()),
  publications: validItems(Publication),
  claims: validItems(Claim),
  alignment_rationale: z.string(),
});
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

/** What Atlas makes of a rough request. */
export const BriefSchemaJson = obj({
  title: { ...str, description: "short plain name for the project, 3-7 words, no quotes" },
  workflow: { type: "string", enum: ["outreach", "research", "opportunities"], description: "outreach = find people and draft emails to them; opportunities = find open postings/listings with deadlines or availability; research = collect sourced findings. If the user wants emails written or people contacted, it is outreach, even when the emails are about research" },
  objective: { ...str, description: "one or two plain sentences saying what the user wants, in their intent, without adding goals" },
  looking_for: { ...nstr, description: "who or what kind of thing to find" },
  where: { ...nstr, description: "places, organizations or sources to look in" },
  topics: { ...nstr, description: "fields, topics or problems that matter" },
  exclude: { ...nstr, description: "what to leave out" },
  how_many: { type: ["number", "null"], description: "how many results the user asked for, if they said" },
  tone: { ...nstr, description: "how emails should sound, if the user said (e.g. 'very warm and friendly')" },
  email_length: { ...nstr, description: "only if the user said how long emails should be: a word range such as '60-110 words' for short, '150-220 words' for normal; otherwise null" },
  email_purpose: { type: ["string", "null"], enum: ["research_position", "discussion", "job", "networking", "other", null], description: "outreach only: what the emails are for. research_position = they want to get involved in the person's research (asking about undergrad research, joining a lab); discussion = only to discuss or ask about the person's work, no request for a position; job = a job, internship or role; networking = advice or a chat to learn; other = anything else. null if not outreach" },
  audience: { ...nstr, description: "outreach only: who the emails go to, in a few words, if the user said or it is plain from the request (e.g. 'robotics professors at US universities'); otherwise null" },
  relationship: { type: ["string", "null"], enum: ["first_contact", "met_before", "referred", "existing", null], description: "outreach only: how the user knows these people, only if the request says (first_contact = cold; met_before = they met; referred = someone pointed the user to them; existing = they already know each other); otherwise null" },
  desired_result: { ...nstr, description: "outreach only: what the user hopes comes of the emails, in their words (e.g. 'a spot in the lab this summer'); null if not said" },
  soft_ask: { ...nstr, description: "outreach only: a softer fallback ask the user wants if the main one isn't possible (e.g. 'advice on how to prepare'); null unless the user asked for one" },
  instructions: { ...str, description: "clear working instructions for the research/writing agent, written from the user's request and the matching past project if they referred to one" },
  based_on_project_id: { ...nstr, description: "id of the past project this one copies from, if the user referred to earlier work" },
  assumptions: { type: "array", items: str, description: "things you decided that the user did not say, each in a few plain words" },
  question: { ...nstr, description: "one short question, only if a wrong guess would waste real work; otherwise null" },
  attach_resume: { type: "boolean", description: "true only if the user asked for their résumé/CV to be attached to the emails (reading it for context is not attaching)" },
  start_now: { type: "boolean", description: "true only if the user said to start / go / begin the work now" },
});
export const BriefZ = z.object({
  title: z.string().min(1).max(200), workflow: z.enum(["outreach", "research", "opportunities"]), objective: z.string().min(1).max(5000),
  looking_for: z.string().nullable(), where: z.string().nullable(), topics: z.string().nullable(), exclude: z.string().nullable(),
  how_many: z.number().nullable(), tone: z.string().nullable(), email_length: z.string().max(100).nullable().optional(),
  email_purpose: z.enum(["research_position", "discussion", "job", "networking", "other"]).nullable().optional().catch(null), instructions: z.string().max(20000), based_on_project_id: z.string().nullable(),
  audience: z.string().max(300).nullable().optional().catch(null), relationship: z.enum(["first_contact", "met_before", "referred", "existing"]).nullable().optional().catch(null),
  desired_result: z.string().max(300).nullable().optional().catch(null), soft_ask: z.string().max(300).nullable().optional().catch(null),
  assumptions: z.array(z.string()).transform((a) => a.slice(0, 12)), question: z.string().nullable(),
  attach_resume: z.boolean().optional().default(false), start_now: z.boolean().optional().default(false),
});

/** What an edit before approval says about how the user writes: one rule, or nothing. */
export const LessonSchemaJson = obj({ preference: { ...nstr, description: "one short general writing rule, or null if the edit was specific to this email" }, why: str });
export const LessonZ = z.object({ preference: z.string().max(300).nullable(), why: z.string() });

/** Lasting things about the user found in text they pasted (a chat, their ChatGPT memories, notes). */
export const MemoryExtractSchemaJson = obj({
  items: { type: "array", items: obj({ kind: { type: "string", enum: ["fact", "preference"] }, text: { ...str, description: "one lasting thing about the user, in a short plain sentence" } }) },
});
export const MemoryExtractZ = z.object({ items: z.array(z.object({ kind: z.enum(["fact", "preference"]), text: z.string().min(3).max(500) })).max(60) });

/** A short brief for a call the recipient said yes to. Sources are picked by number from the list Atlas gives; the model adds no links. */
export const MeetingBriefSchemaJson = obj({
  who: { ...str, description: "who they are and what they work on now, at most two short sentences" },
  connect: { type: "array", items: str, description: "one or two concrete links between the user's own facts and their work" },
  questions: { type: "array", items: str, description: "three short, specific questions the user could ask them" },
  sources: { type: "array", items: num, description: "numbers of the SOURCES the brief rests on" },
});
export const MeetingBriefZ = z.object({
  who: z.string().min(3).max(500), connect: z.array(z.string().min(3).max(300)).max(2),
  questions: z.array(z.string().min(3).max(300)).min(1).max(3), sources: z.array(z.number().int()).max(10),
});
export type MeetingBrief = { who: string; connect: string[]; questions: string[]; sources: { title: string; url: string }[] };

/** Another published address for someone whose email bounced. The address is only used if Atlas finds it on that page itself. */
export const FindEmailSchemaJson = obj({
  email: { ...nstr, description: "their current email address, exactly as written on the page, or null if none can be found" },
  source_url: { ...nstr, description: "the public page that shows that address" },
});
export const FindEmailZ = z.object({ email: z.string().max(320).nullable(), source_url: z.string().url().nullable() });

/** One assistant turn: what to say, and what to do. Atlas runs the actions; the model only asks for them. */
export const ASSISTANT_ACTIONS = ["remember_preference", "remember_fact", "never_mention", "update_instructions", "change_focus", "revise_draft", "revise_unsent_drafts", "clear_unsent_drafts",
  "add_note", "set_next_action", "remind_me", "ask_for_intro", "follow_up_later", "no_follow_up", "mark_result", "pause_project", "resume_project", "create_project", "draft_reply", "write_email", "reminder"] as const;
export const AssistantSchemaJson = obj({
  reply: { ...str, description: "what you say to the user: short, plain, grounded in the records" },
  actions: {
    type: "array",
    items: obj({
      type: { type: "string", enum: [...ASSISTANT_ACTIONS] },
      target_id: { ...nstr, description: "id of the draft, contact, thread or project the action is about; null to use what the user has selected" },
      text: { ...nstr, description: "the thing to remember, the rewrite instructions, the note, the reply body or the new project's request" },
      scope: { type: ["string", "null"], enum: ["everywhere", "project", null], description: "for things to remember: everywhere, or only the current project" },
      explicit: { type: ["boolean", "null"], description: "true if the user directly asked to remember/save this; false if you are only suggesting it" },
      when: { ...nstr, description: "for reminder: the date as YYYY-MM-DD, worked out from TODAY; otherwise null" },
      repeat: { type: ["string", "null"], enum: ["weekly", "monthly", null], description: "for reminder: weekly or monthly if they asked for it to repeat; otherwise null" },
      to: { ...nstr, description: "for write_email: the recipient's email address, exactly as the user gave it or as it appears in the records; otherwise null" },
      subject: { ...nstr, description: "for write_email: the subject line; otherwise null" },
    }),
  },
});
export const AssistantZ = z.object({
  reply: z.string().max(20000),
  actions: z.array(z.object({
    type: z.enum(ASSISTANT_ACTIONS), target_id: z.string().nullable(), text: z.string().nullable(),
    scope: z.enum(["everywhere", "project"]).nullable(), explicit: z.boolean().nullable(),
    when: z.string().nullable().optional().default(null), repeat: z.enum(["weekly", "monthly"]).nullable().optional().default(null),
    to: z.string().max(320).nullable().optional().default(null), subject: z.string().max(300).nullable().optional().default(null),
  })).max(6),
});
export type AssistantAction = z.infer<typeof AssistantZ>["actions"][number];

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
