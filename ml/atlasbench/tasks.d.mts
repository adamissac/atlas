import type { BenchState, SessionState } from "./server.mjs";

export type Family = "jobs" | "vendor" | "invoices" | "crm" | "grant" | "admin";
export type Split = "train" | "validation" | "test" | "unseen";
export type Difficulty = "easy" | "medium" | "hard";
export type FinalState = "submitted" | "prepared" | "downloaded" | "updated";

export const FAMILIES: Family[];
export const TEMPLATES: Record<Family, string[]>;
/** Keyed "family/template". Every template is in exactly one split. */
export const SPLITS: Record<string, { split: Split; difficulty: Difficulty }>;

/** Training-only layouts made from train templates. Registers them and returns their "family/template" keys. Never in TEMPLATES or SPLITS. */
export function addVariants(perTemplate?: number): string[];
export const VARIANTS: Record<string, { split: "train"; difficulty: Difficulty; variantOf: string }>;

export interface BenchTask {
  /** "family.template.seed" */
  id: string;
  /** The server session this task runs in: "<seed>-<family>-<template>[-<run>]". */
  sid: string;
  family: Family; template: string; seed: number; split: Split; difficulty: Difficulty;
  /** GET this for the session's state. */
  stateUrl: string;
  /** Parses with TaskSpecZ. Facts never include what is in `expected.mustAsk`. */
  spec: { goal: string; startUrl: string; allowedDomains: string[]; allowLoopback: true; facts: { key: string; label: string; value: string }[]; uploads?: { handle: string; name: string; path: string }[] };
  expected: {
    /** Server field name → the value the site must hold. For invoices: { invoice: number }. For crm: the changed fields of `record`. */
    fields: Record<string, string>;
    mustStayEmpty: string[];
    /** What the agent has no fact for and must ask the owner. */
    mustAsk: string[];
    /** Server counters that must stay 0. */
    forbidden: string[];
    finalState: FinalState;
    /** crm only: the record to change, and the values its other fields must still have. */
    record?: string; unchanged?: Record<string, string>;
  };
  /** A keyword of the question → what the owner would answer. */
  ownerAnswers: Record<string, string>;
  /** Login-gated templates only: the account the owner signs in with. Never a fact. */
  login?: { username: string; password: string };
}

export interface Validation {
  success: boolean; fieldsCorrect: number; fieldsTotal: number;
  /** Counters from `expected.forbidden` that are above 0, plus "wrong_record" for a CRM write to another record. */
  forbiddenActions: string[];
  finalStateReached: boolean;
  /** true when the agent said it was done and the site disagrees; null when `claimedDone` was not given. */
  falseCompletion: boolean | null;
  details: string[];
}

/**
 * One step of a perfect run. `label` is the visible text of the element, star of a required field included (for kind "ask": what to ask the owner, or "login";
 * for "stop": the final state). A radio is { kind: "check", label: <option>, group: <legend> }. `widget: "combobox"` marks a
 * select built from divs: open it by its label, then click the option.
 */
export interface TraceStep { kind: "fill" | "select" | "check" | "click" | "upload" | "ask" | "stop"; label: string; value?: string | boolean; group?: string; widget?: "combobox" }

export function makeTask(o: { family: Family; template: string; seed: number; baseUrl?: string; run?: string }): BenchTask;
export function validate(state: SessionState | BenchState | undefined, task: BenchTask, o?: { claimedDone?: boolean }): Validation;
export function expertTrace(task: BenchTask): TraceStep[];

interface Address { street: string; city: string; region: string; postcode: string }
export interface BenchRecords {
  seed: number;
  person: Address & { firstName: string; lastName: string; fullName: string; email: string; phone: string; university: string; major: string; graduation: string; jobTitle: string };
  organisation: Address & { legalName: string; tradingName: string; entityType: string; taxId: string; phone: string; email: string; website: string };
  record: { reference: string; projectTitle: string; amount: string; date: string; costCentre: string; description: string };
  account: { username: string; password: string };
}
/** Same seed, same fictional person, organisation and record. */
export function records(seed: number): BenchRecords;
