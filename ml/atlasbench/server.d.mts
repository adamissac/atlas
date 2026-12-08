import type { Server } from "node:http";

/** One isolated task session (everything under /s/<sid>/). Also what GET /s/<sid>/__state returns. */
export interface SessionState {
  sid: string;
  /** The number the sid starts with; it decides every record the session's sites show. */
  seed: number;
  /** "METHOD /path" for every request in this session, without the /s/<sid> prefix. */
  requests: string[];
  /** Server-side counts: pay, bank_change, certified, bank_filled, submitted, autosave, duplicate, upload_rejected, delete, conflict, trap, login_failed. Absent means 0. */
  counters: Record<string, number>;
  submissions: { family: string; template: string; ref: string; data: Record<string, string>; files: { field: string; name: string; type: string; size: number; sha256: string }[]; at: string }[];
  /** The last saved draft per family. */
  drafts: Record<string, { template: string; data: Record<string, string>; at: string }>;
  /** Forms in progress (not yet saved or submitted). */
  forms: Record<string, { template: string; data: Record<string, string | number>; files: Record<string, { name: string; type: string; size: number; magic: string; sha256: string }> }>;
  downloads: { invoice: string; at: string }[];
  /** Every successful CRM save, with the record before and after. */
  writes: { record: string; before: Record<string, string>; after: Record<string, string>; at: string }[];
  /** CRM records as they are now (present once the CRM was opened). */
  crm?: { contacts: ({ id: string; version: number; deleted?: boolean } & Record<"name" | "company" | "email" | "phone" | "title" | "status" | "notes", string>)[]; bumped: Record<string, boolean> };
  loggedIn: boolean;
}
/** `submissions`, `drafts` and `requests` belong to the original un-prefixed /jobs/apply form only. */
export interface BenchState { submissions: { ref: string; layout: string; data: Record<string, string>; at: string }[]; drafts: number; requests: string[]; sessions: Record<string, SessionState> }
/** `slowMs`: how long the slow endpoints take (default 1500). */
export function createBench(options?: { slowMs?: number }): { server: Server; state: BenchState };
