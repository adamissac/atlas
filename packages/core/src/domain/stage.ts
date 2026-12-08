/**
 * F08: where one person in a project stands, decided in one place. The project list, its filters and counts, the
 * exports, the report and Ask Atlas all read this, so they can't disagree.
 *
 * A person is in exactly one stage. The stage comes from what actually happened (emails, sends, real replies), not
 * from a status someone forgot to update. Flags say things that hold alongside the stage.
 */
export type Stage =
  | "found" // found, not checked yet
  | "good_match" // checked and a fit, no email written yet
  | "no_address" // a fit, but no published address (Atlas never guesses one)
  | "already_in_touch" // the owner has emailed them before, so no cold first email
  | "not_a_fit" // left out on purpose (skipped, do not contact, turned down)
  | "ready" // an email passed its checks and waits for the owner's OK
  | "needs_fixing" // an email waits for the owner's OK but failed a check
  | "approved" // approved, not sent yet
  | "sending" // queued or being sent now
  | "send_problem" // the send failed, or Atlas is checking whether it went
  | "waiting" // sent, no real reply yet
  | "follow_up_due" // sent, no reply, and the planned follow-up date has come
  | "replied" // a real reply (never an auto-reply)
  | "declined" // they said no
  | "bounced"; // the address didn't work, and nothing real came back

export type StageTone = "accent" | "ok" | "warn" | "err" | "neutral";

/** The filters on the project's list. A stage can be in more than one ("sent" holds everyone an email reached). */
export const STAGE_FILTERS = [
  ["", "All"], ["review", "Needs you"], ["waiting", "Waiting for reply"], ["replied", "Replied"], ["followup", "Follow-up due"],
  ["sent", "Sent"], ["declined", "Declined"], ["bounced", "Bounced"], ["not_contacted", "Not emailed"],
] as const;
export type StageFilter = (typeof STAGE_FILTERS)[number][0];

const FILTER: Record<Exclude<StageFilter, "" | "sent">, Stage[]> = {
  review: ["ready", "needs_fixing", "approved", "send_problem", "sending"],
  waiting: ["waiting"],
  replied: ["replied"],
  followup: ["follow_up_due"],
  declined: ["declined"],
  bounced: ["bounced"],
  not_contacted: ["found", "good_match", "no_address", "already_in_touch", "not_a_fit"],
};

export type PersonStage = {
  stage: Stage;
  /** A few words for the badge. */
  label: string;
  tone: StageTone;
  /** Why they are here, when it isn't obvious from the label. */
  reason: string | null;
  /** What to do next, when the stage asks something of the owner. */
  next: string | null;
  /** An email from Atlas reached them (whatever came after). */
  sent: boolean;
  /** Holds alongside the stage. */
  flags: { addressConfirmed: boolean; noAddress: boolean; alreadyInTouch: boolean; needsFixing: boolean; followUpDue: boolean };
};

/** What personStage needs from a person's row (the tracker row has all of it). */
export type StageInput = {
  outreach_status: string;
  email: string | null;
  email_verified: boolean | null;
  draft_status: string | null;
  draft_passed?: boolean | null;
  draft_problems?: string | null;
  sent_date: Date | string | null;
  response_status: string | null;
  follow_up_date: Date | string | null;
  open_draft_kind: string | null;
  open_draft_status: string | null;
  open_draft_passed?: boolean | null;
  open_draft_problems?: string | null;
};

const REPLY: Record<string, string> = {
  positive_response: "interested", interview_invitation: "invited you to talk", meeting_invitation: "wants to meet", question: "asked a question",
  request_for_information: "asked for more", referral: "pointed you to someone", meeting_cancelled: "called off the meeting", other: "wrote back", unclassified: "wrote back",
};

export function personStage(r: StageInput, now = new Date()): PersonStage {
  const sent = !!r.sent_date;
  const due = sent && !!r.follow_up_date && new Date(r.follow_up_date) <= now;
  const flags = {
    addressConfirmed: !!r.email && !!r.email_verified, noAddress: !r.email, alreadyInTouch: r.outreach_status === "existing_relationship",
    needsFixing: false, followUpDue: due,
  };
  const out = (stage: Stage, label: string, tone: StageTone, reason: string | null = null, next: string | null = null): PersonStage => ({ stage, label, tone, reason, next, sent, flags });

  // An email still in play comes first: it is the next thing to do with them. A follow-up or a reply outranks the first email.
  const open = r.open_draft_status ? { what: r.open_draft_kind === "reply" ? "Reply" : "Follow-up", status: r.open_draft_status, passed: r.open_draft_passed, problems: r.open_draft_problems }
    : r.draft_status && !["sent", "rejected", "superseded"].includes(r.draft_status) ? { what: "", status: r.draft_status, passed: r.draft_passed, problems: r.draft_problems }
    : null;
  if (open) {
    const w = (s: string) => (open.what ? `${open.what} ${s.charAt(0).toLowerCase()}${s.slice(1)}` : s);
    if (open.status === "pending_approval") {
      if (open.passed === false) {
        flags.needsFixing = true;
        return out("needs_fixing", w("Needs fixing"), "warn", open.problems ? `Failed: ${open.problems}` : "It failed a check", "Fix the email, then approve it");
      }
      return out("ready", open.what ? `${open.what} needs your OK` : "Needs your OK", "accent", null, "Read it and approve it");
    }
    if (open.status === "approved") return out("approved", w("Ready to send"), "ok", "You approved it; it hasn't gone yet", "Send it");
    if (open.status === "queued" || open.status === "sending") return out("sending", w("Sending"), "neutral");
    if (open.status === "failed") return out("send_problem", open.what ? `${open.what} didn't send` : "Send failed", "warn", null, "Open it and try again");
    if (open.status === "uncertain") return out("send_problem", "Checking the send", "warn", "Atlas isn't sure it went; it checks your Sent mail before any retry", null);
  }
  if (r.response_status === "delivery_failure") return out("bounced", "Bounced", "err", "The address didn't work", "Find another address");
  if (r.response_status === "rejection") return out("declined", "Declined", "neutral");
  if (r.response_status && r.response_status !== "automatic_response") {
    return out("replied", `Replied: ${REPLY[r.response_status] ?? r.response_status.replace(/_/g, " ")}`, "ok", null, "Read and answer");
  }
  if (due) return out("follow_up_due", "Follow-up due", "warn", null, "Atlas writes the follow-up for your OK");
  if (sent) return out("waiting", "Waiting for reply", "neutral");
  if (flags.alreadyInTouch) return out("already_in_touch", "Already in touch", "neutral", "You've emailed them before, so Atlas wrote no first email");
  if (r.outreach_status === "do_not_contact") return out("not_a_fit", "Do not contact", "neutral");
  if (r.outreach_status === "skipped") return out("not_a_fit", "Skipped", "neutral");
  if (r.draft_status === "rejected") return out("not_a_fit", "You turned the email down", "neutral");
  if (r.outreach_status === "declined") return out("declined", "Declined", "neutral");
  if (r.outreach_status === "discovered") return out("found", "Found, not checked yet", "neutral");
  if (!r.email) return out("no_address", "No published address", "neutral", "Atlas found no address on an official page and never guesses one", "Add it if you know it");
  return out("good_match", "Good match, no email yet", "neutral");
}

export function inFilter(s: PersonStage, f: string): boolean {
  if (!f) return true;
  if (f === "sent") return s.sent;
  return (FILTER as Record<string, Stage[]>)[f]?.includes(s.stage) ?? false;
}
