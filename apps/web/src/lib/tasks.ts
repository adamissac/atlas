import type { TaskStatus } from "@atlas/core";
import type { Tone } from "@/components/ui";

/** One plain label and color per task state, used everywhere a task is shown. */
export const TASK_STATE: Record<TaskStatus, { label: string; tone: Tone; group: "needs" | "active" | "done" }> = {
  queued: { label: "Waiting to start", tone: "neutral", group: "active" },
  planning: { label: "Starting", tone: "accent", group: "active" },
  running: { label: "Working", tone: "accent", group: "active" },
  verifying: { label: "Checking the result", tone: "accent", group: "active" },
  waiting_for_input: { label: "Needs an answer", tone: "warn", group: "needs" },
  waiting_for_login: { label: "Needs you to sign in", tone: "warn", group: "needs" },
  waiting_for_approval: { label: "Needs your OK", tone: "warn", group: "needs" },
  paused: { label: "Paused", tone: "warn", group: "needs" },
  prepared: { label: "Prepared, not submitted", tone: "ok", group: "done" },
  completed: { label: "Submitted, confirmed by the site", tone: "ok", group: "done" },
  partial: { label: "Partly done", tone: "warn", group: "done" },
  blocked: { label: "Stopped", tone: "warn", group: "done" },
  uncertain: { label: "Not sure it went through", tone: "warn", group: "done" },
  failed: { label: "Failed", tone: "err", group: "done" },
  cancelled: { label: "Cancelled", tone: "neutral", group: "done" },
};

/** One readable line for a step of a task's activity. */
export function stepLine(p: { step?: { action?: string; text?: string; option?: string; url?: string; question?: string; summary?: string; checked?: boolean } } | null, target: string | null): string {
  const s = p?.step;
  if (!s?.action) return "Checked the page";
  const t = target ? `"${target}"` : "the page";
  switch (s.action) {
    case "fill": return `Typed "${s.text}" into ${t}`;
    case "select": return `Chose "${s.option}" for ${t}`;
    case "check": return `${s.checked ? "Ticked" : "Unticked"} ${t}`;
    case "click": return `Pressed ${t}`;
    case "upload": return `Attached a file to ${t}`;
    case "open_url": return `Opened ${s.url}`;
    case "scroll": return "Scrolled";
    case "wait": return "Waited";
    case "ask_user": return `Asked you: ${s.question}`;
    case "request_login": return "Asked you to sign in";
    case "done": return `Said it was finished: ${s.summary}`;
    default: return s.action;
  }
}
