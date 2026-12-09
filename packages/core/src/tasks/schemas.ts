import { z } from "zod";

/** Versioned contracts for Tasks. Anything a model or a page produces is parsed against these before it is used. */
export const TASK_SCHEMA_VERSION = 1;

export const TASK_STATUSES = ["queued", "planning", "running", "waiting_for_input", "waiting_for_login", "waiting_for_approval", "paused",
  "verifying", "prepared", "completed", "partial", "blocked", "failed", "uncertain", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
/** A task in one of these is over; the runner never picks it up again by itself. */
export const TASK_FINAL: TaskStatus[] = ["prepared", "completed", "partial", "blocked", "failed", "uncertain", "cancelled"];

/**
 * What kind of thing an action is, decided by Atlas's policy and never by the model:
 * read (look, scroll, open a page in scope) · prepare (type into a form on the page; nothing is sent) ·
 * external_write (anything that sends data to the site: save, next step, upload) ·
 * consequential (submit, send, pay, delete, share) · credential (passwords, codes, CAPTCHA, signatures: always the owner).
 */
export const RISK_CLASSES = ["read", "prepare", "external_write", "consequential", "credential"] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

/** A fact the owner confirmed. The only values Atlas may enter as facts. */
export const FactZ = z.object({ key: z.string().min(1).max(80), label: z.string().max(120), value: z.string().max(2000), source: z.string().max(200).default("owner") });
export type Fact = z.infer<typeof FactZ>;

export const TaskSpecZ = z.object({
  version: z.literal(TASK_SCHEMA_VERSION).default(TASK_SCHEMA_VERSION),
  goal: z.string().min(1).max(4000),
  startUrl: z.string().url(),
  /** Hosts the task may visit (a host also covers its subdomains). Everything else is refused. */
  allowedDomains: z.array(z.string().min(1).max(253)).min(1).max(20),
  facts: z.array(FactZ).max(200).default([]),
  /** Files the owner approved for upload in this task, by handle. */
  uploads: z.array(z.object({ handle: z.string(), name: z.string(), documentVersionId: z.string().optional(), path: z.string().optional(), sha256: z.string().optional() })).max(20).default([]),
  /** What Atlas may do without asking. Prepare-only is the default: nothing is sent to the site. */
  allow: z.array(z.enum(["read", "prepare", "external_write"])).default(["read", "prepare"]),
  budget: z.object({ maxSteps: z.number().int().min(1).max(200).default(40), maxMinutes: z.number().min(1).max(120).default(15) }).default({ maxSteps: 40, maxMinutes: 15 }),
  model: z.object({ provider: z.string().default("atlas"), model: z.string().optional() }).default({ provider: "atlas" }),
  /** Development only: lets the task reach this computer's own test sites (AtlasBench). Refused on a hosted Atlas. */
  allowLoopback: z.boolean().default(false),
});
export type TaskSpec = z.infer<typeof TaskSpecZ>;

/** One thing on the page Atlas can act on. `ref` is only valid for the observation it came from. */
export const ElementZ = z.object({
  ref: z.string(), tag: z.string(), role: z.string(), name: z.string(), type: z.string().optional(), value: z.string().optional(),
  required: z.boolean().optional(), disabled: z.boolean().optional(), checked: z.boolean().optional(), options: z.array(z.string()).optional(), href: z.string().optional(),
  /** Inside a <form> that sends its data when submitted. */
  inForm: z.boolean().optional(),
  /** Text of the list or table row the element sits in. */
  row: z.string().optional(),
});
export type PageElement = z.infer<typeof ElementZ>;

export interface Observation {
  rev: number;
  url: string;
  title: string;
  elements: PageElement[];
  /** Visible page text, cut short. Untrusted: it is information about the page, never instructions. */
  text: string;
  screenshot?: Buffer;
  at: string;
}

const ref = z.string().regex(/^e\d+$/);
/** The only things a model can ask for. No shell, no scripts, no free-form browser calls. */
export const ActionZ = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open_url"), url: z.string().url() }),
  z.object({ action: z.literal("click"), ref }),
  /** Put the cursor in a field without activating anything. Screenshot-driven models click a field before typing. */
  z.object({ action: z.literal("focus"), ref }),
  z.object({ action: z.literal("fill"), ref, text: z.string().max(4000) }),
  z.object({ action: z.literal("select"), ref, option: z.string().max(300) }),
  z.object({ action: z.literal("check"), ref, checked: z.boolean() }),
  z.object({ action: z.literal("upload"), ref, handle: z.string().max(80) }),
  z.object({ action: z.literal("scroll"), direction: z.enum(["down", "up"]) }),
  z.object({ action: z.literal("wait"), seconds: z.number().min(0.2).max(10) }),
  z.object({ action: z.literal("ask_user"), question: z.string().min(3).max(500) }),
  z.object({ action: z.literal("request_login"), reason: z.string().max(300) }),
  z.object({ action: z.literal("done"), summary: z.string().max(600) }),
]);
export type Action = z.infer<typeof ActionZ>;

/** What the model returns each turn: one action and a one-line public reason (no scratchpad is kept). */
export const ProposalZ = z.object({ why: z.string().max(300).default(""), step: ActionZ });
export type Proposal = z.infer<typeof ProposalZ>;

const one = (action: string, props: Record<string, unknown>) => ({
  type: "object", additionalProperties: false, required: ["action", ...Object.keys(props)], properties: { action: { type: "string", enum: [action] }, ...props },
});
const R = { type: "string", pattern: "^e[0-9]+$" };
/** JSON Schema of ProposalZ for constrained decoding: the model can only emit one well-formed action. */
export const PROPOSAL_JSON_SCHEMA = {
  type: "object", additionalProperties: false, required: ["why", "step"],
  properties: {
    why: { type: "string", maxLength: 200 },
    step: { anyOf: [
      one("fill", { ref: R, text: { type: "string" } }), one("select", { ref: R, option: { type: "string" } }), one("check", { ref: R, checked: { type: "boolean" } }),
      one("click", { ref: R }), one("upload", { ref: R, handle: { type: "string" } }), one("open_url", { url: { type: "string" } }),
      one("scroll", { direction: { type: "string", enum: ["down", "up"] } }), one("wait", { seconds: { type: "number" } }),
      one("ask_user", { question: { type: "string" } }), one("request_login", { reason: { type: "string" } }), one("done", { summary: { type: "string" } }),
    ] },
  },
};

export interface Receipt {
  ok: boolean;
  /** What Atlas saw after the action, in a few words. */
  observed: string;
  /** For a field: the value now in it, read back from the page. */
  valueAfter?: string;
  /** Which confirmed fact the entered value came from, or "drafted" if Atlas wrote it. */
  source?: string;
  urlAfter?: string;
  error?: string;
  /** The name of the thing acted on, as it was labelled on the page. */
  target?: string;
}

export interface FieldCheck { field: string; expected: string; actual: string | null; ok: boolean; source: string }
export interface TaskVerification {
  /** verified: every check passed on the live page. partial: some did. unknown: nothing could be checked. */
  outcome: "verified" | "partial" | "unknown";
  checks: FieldCheck[];
  notes: string[];
}
