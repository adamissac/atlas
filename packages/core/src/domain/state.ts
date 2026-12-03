/** Explicit state machines. Every status change in the app goes through `assertTransition`. */

export const ProjectTransitions = {
  draft: ["active", "archived"],
  active: ["paused", "completed", "failed", "archived"],
  paused: ["active", "completed", "archived"],
  completed: ["active", "archived"],
  failed: ["active", "archived"],
  archived: ["draft", "paused"],
} as const;

export const RunTransitions = {
  queued: ["running", "cancelled", "paused"],
  running: ["paused", "completed", "failed", "cancelled"],
  paused: ["running", "queued", "cancelled"],
  completed: [],
  failed: [],
  cancelled: [],
} as const;

export const DraftTransitions = {
  pending_approval: ["approved", "rejected", "superseded", "pending_approval"],
  approved: ["queued", "pending_approval", "rejected", "superseded"],
  queued: ["sending", "approved", "failed"],
  sending: ["sent", "uncertain", "failed"],
  uncertain: ["sent", "failed", "sending"],
  failed: ["pending_approval", "superseded"],
  rejected: ["pending_approval"],
  sent: [],
  superseded: [],
} as const;

export const OutboxTransitions = {
  pending: ["in_progress", "cancelled"],
  in_progress: ["succeeded", "uncertain", "failed", "pending"],
  uncertain: ["succeeded", "failed", "in_progress"],
  succeeded: [],
  failed: [],
  cancelled: [],
} as const;

export const JobTransitions = {
  queued: ["running", "cancelled"],
  running: ["succeeded", "failed", "queued", "cancelled"],
  succeeded: [],
  failed: ["queued"],
  cancelled: [],
} as const;

type Machine = Record<string, readonly string[]>;

export class InvalidTransitionError extends Error {
  constructor(public machine: string, public from: string, public to: string) {
    super(`Invalid ${machine} transition: ${from} → ${to}`);
  }
}

export function canTransition(m: Machine, from: string, to: string) {
  return (m[from] ?? []).includes(to);
}

export function assertTransition(name: string, m: Machine, from: string, to: string) {
  if (!canTransition(m, from, to)) throw new InvalidTransitionError(name, from, to);
}
