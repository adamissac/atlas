import type { Db } from "../db/client";

/**
 * Why a project's last run ended, in the owner's words, with the one thing worth doing about it. The run records a
 * sentence (`ai_runs.stop_reason`) and an event whose type says which kind of stop it was; the kind decides the
 * wording and the action, so "nothing left to find" never reads like an error and a real error never reads like
 * success. Raw error text stays in the technical view.
 */
export type StopKind = "goal_reached" | "nothing_left" | "step_limit" | "time_window" | "budget" | "usage_limit" | "disconnected"
  | "paused_by_you" | "all_paused" | "cancelled" | "no_web_search" | "error" | "check_interrupted" | "other";
export type StopAction = "resume" | "instructions" | "connections" | "settings" | "results" | null;
export interface StopView { kind: StopKind; tone: "ok" | "neutral" | "warn" | "err"; title: string; detail?: string; action: StopAction; go?: string }

const BY_EVENT: Record<string, StopKind> = {
  "run.completed": "goal_reached", "run.exhausted": "nothing_left", "run.limit": "step_limit", "run.window_ended": "time_window",
  "budget.reached": "budget", "provider.rate_limited": "usage_limit", "provider.disconnected": "disconnected", "project.paused": "paused_by_you",
  "run.cancelled": "cancelled", "run.blind": "no_web_search", "run.error": "error",
};
export const STOP_EVENTS = Object.keys(BY_EVENT);

/** The sentence after the first one, when the reason says more than its kind (e.g. "Of the others found: …"). */
function rest(reason: string) {
  const i = reason.search(/\.\s/);
  return i > 0 ? reason.slice(i + 2).trim() || undefined : undefined;
}

export function describeStop(run: { status: string; stop_reason: string | null }, eventType: string | null): StopView | null {
  const reason = (run.stop_reason ?? "").trim();
  if (!reason && !eventType) return null;
  let kind: StopKind = (eventType && BY_EVENT[eventType]) || "other";
  if (kind === "paused_by_you" && /All outreach is paused/i.test(reason)) kind = "all_paused";
  if (kind === "other" && /scheduled check stopped/i.test(reason)) kind = "check_interrupted";
  if (kind === "other" && run.status === "failed") kind = "error";
  switch (kind) {
    case "goal_reached": return { kind, tone: "ok", title: reason || "Done: what you asked for is ready.", action: "results", go: "See results" };
    case "nothing_left": return { kind, tone: "neutral", title: reason.split(/\.\s/)[0] + ".", detail: rest(reason), action: "instructions", go: "Widen the search" };
    case "step_limit": return { kind, tone: "neutral", title: "Stopped at this run's step limit. Everything found is kept.", detail: rest(reason.replace(/^Stopped at the step limit with /, "Ended with ")) ?? reason, action: "resume", go: "Continue" };
    case "time_window": return { kind, tone: "neutral", title: "This run's time ran out. Everything found is kept.", action: "resume", go: "Continue" };
    case "budget": return { kind, tone: "warn", title: "Stopped at your spending limit.", detail: reason, action: "settings", go: "Limits" };
    case "usage_limit": return { kind, tone: "warn", title: "Your AI plan's usage limit was reached. Progress is saved.", detail: "Continue once you have usage again. Atlas never switches to a paid AI by itself.", action: "resume", go: "Continue" };
    case "disconnected": return { kind, tone: "warn", title: /mailbox/i.test(reason) ? "The mailbox needs reconnecting." : "The AI needs reconnecting.", detail: /mailbox/i.test(reason) ? "Atlas never switches mailboxes by itself." : undefined, action: "connections", go: "Reconnect" };
    case "paused_by_you": return { kind, tone: "neutral", title: "Paused. Nothing more happens until you continue.", action: "resume", go: "Continue" };
    case "all_paused": return { kind, tone: "neutral", title: "Everything is paused (Settings › Stop everything).", action: "settings", go: "Settings" };
    case "cancelled": return { kind, tone: "neutral", title: "You stopped this run. Everything found is kept.", action: null };
    case "no_web_search": return { kind, tone: "warn", title: "The AI couldn't search the web, so nothing could be found. Nothing was lost.", action: "connections", go: "Check AI" };
    case "check_interrupted": return { kind, tone: "neutral", title: "The last scheduled check stopped early. It runs again at the next check.", action: null };
    case "error": return { kind, tone: "err", title: "Stopped after repeated errors. What was found is kept.", detail: "The exact error is under Activity › Technical details.", action: "resume", go: "Try again" };
    default: return { kind, tone: run.status === "completed" ? "ok" : "neutral", title: reason, action: null };
  }
}

/** A word or two for a project's status badge, so a list never shows "Paused" for a project that ran out of things to find. */
export function stopBadge(projectStatus: string, run: { status: string | null; stop_reason: string | null; stop_type: string | null }): { label: string; tone: "ok" | "neutral" | "warn" | "err" } | null {
  if (projectStatus !== "paused" || !run.status || ["queued", "running"].includes(run.status)) return null;
  const v = describeStop({ status: run.status, stop_reason: run.stop_reason }, run.stop_type);
  if (!v) return null;
  const label: Partial<Record<StopKind, string>> = { nothing_left: "Nothing more found", step_limit: "Stopped at its limit", time_window: "Stopped at its limit",
    budget: "Spending limit", usage_limit: "Usage limit", disconnected: "Needs reconnecting", no_web_search: "Couldn't search", error: "Stopped: errors", all_paused: "Paused" };
  return label[v.kind] ? { label: label[v.kind]!, tone: v.tone === "ok" ? "neutral" : v.tone } : null;
}

/** The kind of stop for a project's latest run: the newest stop event of that run. */
export async function stopEventType(sql: Db, workspaceId: string, runId: string): Promise<string | null> {
  const [e] = await sql<{ type: string }[]>`select type from agent_events where workspace_id = ${workspaceId} and run_id = ${runId} and type in ${sql(STOP_EVENTS)}
    order by id desc limit 1`;
  return e?.type ?? null;
}
