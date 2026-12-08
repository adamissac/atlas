// No imports: used in the browser by the Home box as well as on the server.
/**
 * Where a rough request from the Home box goes. A project is ongoing work over many people or results ("find 20 profs",
 * "internships with deadlines", "check weekly"). Everything else (a question, one email, a rewrite, "remember", "remind
 * me") is answered by Ask Atlas without making a project nobody asked for. Rules, not a model: it decides instantly,
 * and when unsure it keeps today's behaviour (a project the user still has to start).
 */
export function routeRequest(text: string): "project" | "ask" {
  const t = text.trim().toLowerCase();
  if (!t) return "ask";
  const many = /\b(\d{1,3}|several|some|a few|more|all|every|list of|bunch of)\s+\w*\s*(profs?|professors|people|labs|companies|startups|investors|founders|internships?|jobs|roles|openings|scholarships|grants|apartments|options|vendors|leads|contacts|researchers|programs|schools|results)\b/.test(t)
    || /\b(profs|professors|labs|companies|startups|investors|founders|internships|jobs|openings|scholarships|apartments|vendors|leads|researchers|programs)\b/.test(t) && /\b(find|search|look for|research|source|discover|track|compare|list|get me|who are)\b/.test(t);
  const ongoing = /\b(every (day|week|month|morning)|weekly|daily|monthly|keep (an eye|checking|track)|monitor|watch for|tell me (when|if)|alert me)\b/.test(t);
  // Questions about the wider world that need many sources ("what do clinics say about…", "options for…") are research.
  const survey = /\bwhat do (\w+\s){0,4}(say|think|use|want|complain)\b|\b(landscape|market for|alternatives to|options for|survey of|literature on)\b/.test(t);
  if (many || ongoing || survey) return "project";
  const oneOff = /\?\s*$/.test(t)
    || /^(what|who|when|where|why|how|which|is|are|can|could|do|does|did|should|would|will|tell me|explain|summari[sz]e|remember|remind me|don'?t mention|never mention|make (it|this|that)|rewrite|reply|write (a|an|one|him|her|them|back|my)|(e-?mail|send) (a|an|my|him|her|them|back)\b|draft (a|an|one) (email|reply|note|message)|thank)\b/.test(t);
  return oneOff ? "ask" : "project";
}

/**
 * Is this a job for Tasks (work done in a browser: a form, an application, a portal)? Returns the first link in the text, or
 * "" when it names none. null: not a task. Rules, not a model; a request about emailing people is never a task.
 */
export function routeTask(text: string): { link: string } | null {
  const t = text.trim().toLowerCase();
  const link = /\bhttps?:\/\/[^\s<>"')]+/i.exec(text.trim())?.[0].replace(/[.,;]+$/, "") ?? "";
  const form = /\b(fill (in|out)|complete|submit|file)\b.{0,60}\b(form|application|registration|request|questionnaire)\b/.test(t)
    || /\b(apply (to|for|on)|register (as|for|on|with)|sign (me )?up (for|on))\b/.test(t) && (!!link || /\b(form|application|portal|site|website|online)\b/.test(t))
    || /\b(download|get|grab)\b.{0,40}\b(invoice|receipt|statement)\b.{0,60}\b(portal|site|website|account)\b/.test(t)
    || /\bupdate\b.{0,60}\b(crm|record|portal|listing)\b/.test(t);
  const web = !!link && /\b(fill|apply|submit|register|download|update|complete|book|enter|upload)\b/.test(t);
  return form || web ? { link } : null;
}
