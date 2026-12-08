// No imports: used in the browser by the Home box as well as in tests.
/**
 * A few short questions shown under the Home box after Continue, before Atlas starts: things a person often doesn't think
 * to say ("which of your projects should they hear about?") but would want in the email once asked. All optional; Skip
 * goes straight on. Rules, not a model: they appear at once, even with the Mac asleep. A question the request already
 * answers is not asked, and a request that writes no email (a question, a reminder) gets none, or one about the search.
 */
export interface FollowUpQuestion {
  id: string;
  question: string;
  /** "text": a short answer; "yesno": two buttons. */
  kind: "text" | "yesno";
  placeholder?: string;
  /** How an answer is added to the request, so Atlas reads it like the rest of what they wrote. */
  phrase: (answer: string) => string;
}

const WRITES_EMAIL = /\b(e-?mails?|write|draft|message|reach out|contact|reply|respond|thank|send|outreach|cold)\b/;
const RESEARCH = /\b(profs?|professors?|labs?|research(ers?)?|phd|faculty|papers?|scientists?)\b/;
const SEARCH = /\b(internships?|jobs|roles|openings|scholarships|grants|apartments|programs|options|vendors|companies|startups|events|conferences)\b/;

const ASKED_FOR = /\b(call|meet(ing)?|chat|coffee|position|spot|join|intern(ship)?|advice|opening|opportunit\w*|refer\w*|intro\w*|job|role|feedback|collaborat\w*|mentor\w*|shadow\w*|recommendation)\b/;
const SAID_EXPERIENCE = /\b(i (built|made|worked|did|led|wrote|took|have|am|was|started|founded|interned|research)|my (projects?|experience|class(es)?|course(work)?|internship|research|work|background|major|thesis|startup|skills))\b|\bi'?m (a|an|in|studying|majoring)\b/;
const SAID_PAPER = /\b(papers?|their work|topics?|specifically|articles?|publications?|stud(y|ies))\b/;
const SAID_RESUME = /\b(resume|résumé|cv)\b/;
const SAID_EXCLUSION = /\b(don'?t|dont|do not|never|no|without)\s+(mention\w*|includ\w*|say\w*|talk\w*|bring\w* up)\b/;
const SAID_LIMIT = /\b(near|around|remote|onsite|on-site|deadline|before|paid|unpaid|summer|fall|spring|winter|full[- ]time|part[- ]time|\d{4})\b/;
const SAID_DETAILS = /\b(\d{1,2}(:\d{2})?\s*(am|pm)|\d{1,2}\/\d{1,2}|mon|tue|wed|thu|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|next week|deadline|due)\b/;

export function followUpQuestions(request: string, o: { route: "project" | "ask"; hasFiles?: boolean }): FollowUpQuestion[] {
  const t = request.trim().toLowerCase().replace(/[’`]/g, "'");
  // Not an email to write: a note to remember, a reminder or a question.
  const notWriting = /^(remember|remind|don'?t mention|never mention|what|who|when|where|why|how|which|is|are|can|could|do|does|did|should|tell me|explain)\b/.test(t) || /\?\s*$/.test(t);
  if (t.length < 8 || !WRITES_EMAIL.test(t) || (o.route === "ask" && notWriting)) {
    // No email: a search for things (internships, apartments) may still be missing the limit that rules results out.
    if (o.route === "project" && SEARCH.test(t) && !SAID_LIMIT.test(t)) {
      return [{ id: "limits", kind: "text", question: "Anything that rules a result out?", placeholder: "e.g. paid only, in Boston, deadline after March",
        phrase: (a) => `Only results that fit this: ${a}.` }];
    }
    return [];
  }
  const out: FollowUpQuestion[] = [];
  if (o.route === "project") {
    if (!ASKED_FOR.test(t)) out.push({ id: "ask", kind: "text", question: "What would you like from them?", placeholder: "e.g. a spot in their lab this summer, a short call, advice",
      phrase: (a) => `What I'd like from them: ${a}.` });
    if (RESEARCH.test(t) && !SAID_PAPER.test(t)) out.push({ id: "topic", kind: "text", question: "Is there a topic you're most curious about in their work?", placeholder: "e.g. how they train small models cheaply",
      phrase: (a) => `What I'm most curious about in their work: ${a}.` });
    if (!SAID_EXPERIENCE.test(t)) out.push({ id: "experience", kind: "text", question: "Which of your experiences should they hear about?", placeholder: "e.g. the robot arm I built, my ML class project",
      phrase: (a) => `Experience of mine worth mentioning: ${a}.` });
    if (!SAID_RESUME.test(t) && !o.hasFiles) out.push({ id: "resume", kind: "yesno", question: "Attach your résumé?",
      phrase: (a) => (a === "yes" ? "Attach my resume." : "Don't attach my resume.") });
    if (!SAID_EXCLUSION.test(t)) out.push({ id: "leave_out", kind: "text", question: "Anything to leave out?", placeholder: "e.g. my GPA",
      phrase: (a) => `Don't mention ${a.replace(/^(don'?t mention|leave out|no)\s+/i, "")}.` });
    return out.slice(0, 3);
  }
  // One email to one person.
  if (/\bthank/.test(t) && !/\bthank\w*\b.*\bfor\b\s+\S+/.test(t)) {
    return [{ id: "thanks_for", kind: "text", question: "What are you thanking them for, specifically?", placeholder: "e.g. staying late to help with my lab report",
      phrase: (a) => `What I'm thanking them for: ${a}.` }];
  }
  if (!/\bthank/.test(t) && !/^(reply|respond)\b/.test(t)) {
    if (/\b(extension|meeting|meet|recommendation|letter|reschedule|appointment|interview|office hours)\b/.test(t) && !SAID_DETAILS.test(t)) {
      out.push({ id: "details", kind: "text", question: "Any dates or details they need?", placeholder: "e.g. the essay due Friday, two extra days",
        phrase: (a) => `Details: ${a}.` });
    }
  }
  out.push({ id: "include", kind: "text", question: "Anything you want to make sure is in it?", placeholder: "e.g. that I really enjoyed their class",
    phrase: (a) => `Make sure the email says: ${a}.` });
  return out.slice(0, 2);
}

/** The request with the answers added under it. Unanswered questions add nothing. */
export function withAnswers(request: string, questions: FollowUpQuestion[], answers: Record<string, string>) {
  const lines = questions.map((q) => ({ q, a: (answers[q.id] ?? "").trim() })).filter((x) => x.a).map((x) => x.q.phrase(x.a));
  return lines.length ? `${request.trim()}\n\n${lines.join("\n")}` : request.trim();
}
