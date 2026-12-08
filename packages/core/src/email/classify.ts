/** Deterministic reply classification (rules first; the UI shows the source as "rules"). */

export const CLASSIFICATIONS = [
  "interested", "positive_response", "interview_invitation", "meeting_invitation", "request_for_resume", "request_for_information",
  "referral", "application_instructions", "future_opportunity", "rejection", "no_positions", "meeting_cancelled", "delivery_failure",
  "automatic_response", "unsubscribe", "unclassified",
] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export const CLASSIFICATION_LABEL: Record<Classification, string> = {
  interested: "Interested", positive_response: "Positive response", interview_invitation: "Interview invitation",
  meeting_invitation: "Meeting invitation", request_for_resume: "Requested résumé", request_for_information: "Requested information",
  referral: "Referral", application_instructions: "Application instructions", future_opportunity: "Future opportunity",
  rejection: "Rejection", no_positions: "No positions", meeting_cancelled: "Called off the meeting", delivery_failure: "Delivery failure", automatic_response: "Auto-reply",
  unsubscribe: "Do not contact", unclassified: "Unclassified",
};

/**
 * Ways to answer a reply, by what it said: one click starts the message in Ask Atlas, which writes the reply for approval.
 * Nothing for an auto-reply, a bounce or a "don't contact me", and nothing when the reply couldn't be read.
 */
export const REPLY_IDEAS: Partial<Record<Classification, string[]>> = {
  meeting_invitation: ["Say yes and offer a few times that work for me", "Ask what they'd like me to prepare"],
  interview_invitation: ["Say yes and offer a few times that work for me", "Ask what the interview will cover"],
  request_for_resume: ["Reply with my résumé attached"],
  request_for_information: ["Answer their questions"],
  positive_response: ["Thank them and suggest a short call"],
  interested: ["Thank them and suggest a short call"],
  referral: ["Thank them for the introduction"],
  application_instructions: ["Thank them and say I'll apply"],
  future_opportunity: ["Thank them and ask if I can check back next semester"],
  rejection: ["Thank them for getting back to me"],
  no_positions: ["Thank them, and ask if they know anyone else I could ask"],
  meeting_cancelled: ["Say no problem and offer another time"],
};

export const POSITIVE: Classification[] = ["interested", "positive_response", "interview_invitation", "meeting_invitation", "request_for_resume", "request_for_information", "referral", "application_instructions"];

/** Remove quoted history so we classify only what the sender wrote. */
export function stripQuoted(body: string) {
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  for (const l of lines) {
    if (/^On .{5,200}wrote:\s*$/i.test(l.trim()) || /^-{2,}\s*Original Message/i.test(l.trim()) || /^From: .+/i.test(l.trim())) break;
    if (l.trim().startsWith(">")) continue;
    out.push(l);
  }
  return out.join("\n");
}

export function classifyMessage(m: { from: string; subject: string; body: string }): Classification {
  const from = m.from.toLowerCase();
  const subject = m.subject.toLowerCase();
  const body = stripQuoted(m.body).toLowerCase();
  const all = `${subject}\n${body}`;
  if (/mailer-daemon|postmaster/.test(from) || /undeliverable|delivery status notification|mail delivery (failed|subsystem)|returned mail|address not found/.test(subject)) return "delivery_failure";
  if (/automatic reply|auto(matic)?[- ]?reply|out of (the )?office|on leave|away from (my )?email/.test(subject) || /^\s*i am (currently )?(out of the office|away)/.test(body)) return "automatic_response";
  if (/\bunsubscribe\b|remove me from|do not (contact|email) me|stop (emailing|contacting)|please don'?t (contact|email)/.test(all)) return "unsubscribe";
  // A meeting called off. One that offers another time is still a yes ("can we do Thursday instead?").
  if (/\b(need|have|had|going) to (cancel|postpone|call off)|\b(cancel|cancell?ing|postpone|postponing|calling off)( our| the| this| my| tomorrow'?s| today'?s| friday'?s| monday'?s)? (call|meeting|chat|interview|zoom|appointment)|\b(won'?t|will not|can'?t|cannot) (be able to )?make (it|our|the|this) ?(call|meeting|chat|interview)?\b/.test(all)) {
    if (/\b(reschedule|another (time|day)|different (time|day)|instead\b|move (it|our|the)|push (it|our|the) (back|to)|later (this|next) week|next week)/.test(all)) return "meeting_invitation";
    return "meeting_cancelled";
  }
  if (/\breschedul(e|ing)\b/.test(all) && !/\b(can'?t|cannot|won'?t|not) reschedul/.test(all)) return "meeting_invitation";
  if (/\binterview\b/.test(all) && !/no interview/.test(all)) return "interview_invitation";
  if (/(schedule|set up|arrange|hop on|have) (a )?(quick )?(call|meeting|zoom|chat)|calendly\.com|when are you (free|available)|available (to|for) (meet|chat|a call)|let'?s (meet|chat|talk)/.test(all)) return "meeting_invitation";
  if (/(send|share|attach|forward)( me)?( over)?( your)? .{0,20}(cv|resume|résumé|transcript)/.test(all)) return "request_for_resume";
  if (/(apply|application)s? (through|via|at|on) |application portal|please (formally )?apply|submit an application/.test(all)) return "application_instructions";
  if (/(reach out to|contact|cc'?ing|cc'd|connect you with|introduc(e|ing) you to).{0,60}(student|postdoc|colleague|phd|lab manager)/.test(all)) return "referral";
  if (/(no|not have any|don'?t have any|do not have any) (open |available )?(positions|openings|spots|room|capacity)|lab is (currently )?full|not (currently )?(taking|accepting) (any )?(new )?(students|undergrad)/.test(all)) return "no_positions";
  if (/unfortunately|regret to|i'?m afraid|not able to (take|offer)|unable to (take|offer)|cannot (take|offer)/.test(all)) return "rejection";
  if (/(future|next (semester|term|year|summer)|check back|keep you in mind)/.test(all)) return "future_opportunity";
  if (/(very )?interested|would (love|be happy|be glad) to|happy to (chat|talk|help)|glad to|sounds (great|good)|thanks for reaching out/.test(all)) return "positive_response";
  if (/\?/.test(body) && /(could you|can you|would you|tell me more|what (are|is) your)/.test(body)) return "request_for_information";
  return "unclassified";
}
