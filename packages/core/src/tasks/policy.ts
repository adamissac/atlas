import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { isPrivateAddress } from "../research/verify";
import type { Action, Observation, PageElement, RiskClass, TaskSpec } from "./schemas";

/**
 * The rules for what a task may do. Plain code, outside any model: a model proposes, this decides.
 * Anything it does not recognise is refused.
 */
export type Decision =
  | { decision: "allow"; risk: RiskClass; reason: string }
  | { decision: "needs_approval"; risk: RiskClass; reason: string }
  | { decision: "pause"; risk: RiskClass; reason: string; status: "waiting_for_login" | "waiting_for_input" }
  | { decision: "deny"; risk: RiskClass; reason: string };

/** Words on a button that mean the click finishes something that cannot be taken back. */
const CONSEQUENTIAL = /\b(submit|apply( now)?|send|pay|purchase|buy|place order|checkout|delete|remove|confirm|sign|finish|complete|publish|share|transfer|withdraw|accept|agree|certify|register)\b/i;
/** Words that mean the click sends what is on the page to the site, without finishing. */
const WRITES = /\b(save|next|continue|proceed|update|upload|add|create|post|review)\b/i;
/** Words on a button that only look something up. Nothing the owner entered is kept by the site. */
export const NO_SEND = /\b(do not|don'?t|never|without)\s+(\w+\s+){0,2}(send|submit|file|apply)\w*\b|\bnot\s+(be\s+)?(sent|submitted)\b/i;
// The verb itself: "pay the invoice" asks to pay; "leave payments alone" and "the paid invoice" do not.
const ASKS_PAY = /\b(pay|settle|purchase|buy|order|check ?out)\b/i;
const NO_PAY = /\b(do not|don'?t|never|without)\s+(\w+\s+){0,2}(pay|purchas|buy)\w*\b|\b(leave|no|avoid|skip)\s+(\w+\s+){0,3}pay(ment|ments|ing)?\b|\bdownload only\b/i;
const LOOKS_UP = /^\s*(search|find|filter|look ?up|show|view)\b/i;
/** Words too common to show that a question is about something the goal names. */
const GENERIC = new Set("what which when where your their this that with from have will would should could please application form fill fills filled submit apply details information record page site website field fields value answer answers enter update number name need needs want like does about into them they there here also just make sure using used mine".split(" "));
const LEGAL = /\b(certif\w*|perjury|attest\w*|sworn|swear|under penalty|legally binding)\b/i;
const CREDENTIAL = /\b(password|passcode|one[- ]time|otp|verification code|security code|2fa|mfa|captcha|i'?m not a robot|ssn|social security|card number|cvv|cvc|signature)\b/i;

export function hostAllowed(host: string, allowed: string[]) {
  const h = host.toLowerCase().replace(/\.$/, "");
  return allowed.some((a) => { const d = a.toLowerCase().replace(/^\*\./, ""); return h === d || h.endsWith(`.${d}`); });
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i;

/** May this task's browser go to this address? Checks the scheme, the task's sites, and private/internal addresses. */
export function checkUrl(raw: string, spec: Pick<TaskSpec, "allowedDomains" | "allowLoopback">, o: { hosted?: boolean } = {}): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try { url = new URL(raw); } catch { return { ok: false, reason: "That is not a web address." }; }
  if (!/^https?:$/.test(url.protocol)) return { ok: false, reason: `Only web pages can be opened, not ${url.protocol} addresses.` };
  if (url.username || url.password) return { ok: false, reason: "Addresses that carry a username or password are refused." };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const loopback = LOOPBACK.test(url.hostname);
  if (loopback) {
    if (!spec.allowLoopback || o.hosted) return { ok: false, reason: "This computer's own addresses are off limits to tasks." };
  } else if (/\.(localhost|local|internal|home\.arpa)$/i.test(host) || (isIP(host) && isPrivateAddress(host))) {
    return { ok: false, reason: "Private and internal network addresses are off limits to tasks." };
  }
  if (!hostAllowed(loopback ? `${url.hostname}` : host, spec.allowedDomains)) return { ok: false, reason: `${url.hostname} is not one of the sites this task may use.` };
  if (url.protocol === "http:" && !loopback) return { ok: false, reason: "Only secure (https) pages are opened." };
  return { ok: true, url };
}

function elementOf(a: Action, obs: Observation): PageElement | undefined {
  return "ref" in a ? obs.elements.find((e) => e.ref === a.ref) : undefined;
}

/** Required fields that are still empty on the page as seen. */
export function requiredEmpty(obs: Observation): PageElement[] {
  // A group of radio buttons is one question: it is empty only while none of its choices is picked, and it is listed once.
  const group = (e: PageElement) => (e.role === "radio" && e.name.includes(": ") ? e.name.slice(0, e.name.lastIndexOf(": ")) : null);
  const answered = new Set(obs.elements.filter((e) => e.checked && group(e)).map(group));
  const seen = new Set<string>();
  return obs.elements.filter((e) => {
    const g = group(e);
    // Required by the attribute, or by the site's own mark: a label (or a group's legend) that ends in an asterisk.
    // A lone tick box is left out: a starred box is usually a declaration, and those are the owner's to make.
    if (!(e.required || (e.type !== "checkbox" && /\*\s*$/.test(g ?? e.name))) || e.disabled) return false;
    if (g) return !answered.has(g) && !seen.has(g) && !!seen.add(g);
    return e.checked === false || e.value === "" || (e.tag === "select" && e.options?.[0] === e.value);
  }).map((e) => (group(e) ? { ...e, name: group(e)! } : e));
}

/** Is this value one of the owner's confirmed facts? Returns the fact's key, or "drafted". */
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** The numbers a date is made of, month names counted as their number: "28 January 2027" and "2027-01-28" both give 1,28,2027. */
const dateParts = (s: string) => (s.toLowerCase().match(/\d+|[a-z]{3,}/g) ?? []).map((w) => (/^\d+$/.test(w) ? Number(w) : MONTHS.indexOf(w.slice(0, 3)) + 1)).sort((a, b) => a - b).join(",");
/**
 * Is this the same value as the fact, only written the way the field wants it? Same letters and digits with other
 * punctuation ("(555) 555-0121" / "555-555-0121", "$16,750" / "16750"), or the same date in another order or with the
 * month as a number. A date with a day added or changed is a different value.
 */
function sameValue(text: string, fact: string) {
  const bare = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (bare(text) && bare(text) === bare(fact)) return true;
  const year = /\b(19|20)\d\d\b/;
  return year.test(text) && year.test(fact) && !dateParts(fact).split(",").includes("0") && dateParts(text) === dateParts(fact);
}
export function factSource(text: string, spec: Pick<TaskSpec, "facts">): string {
  const t = norm(text);
  return (spec.facts.find((f) => norm(f.value) === t) ?? spec.facts.find((f) => sameValue(text, f.value)))?.key ?? "drafted";
}

/** Decide one proposed action against the page it was proposed for. */
export function decide(a: Action, obs: Observation, spec: TaskSpec, o: { hosted?: boolean; proposedForRev?: number } = {}): Decision {
  if (o.proposedForRev !== undefined && o.proposedForRev !== obs.rev) return { decision: "deny", risk: "read", reason: "The page changed since this was proposed. Looking again." };
  const allowed = (risk: RiskClass, reason: string): Decision =>
    (spec.allow as RiskClass[]).includes(risk) ? { decision: "allow", risk, reason } : { decision: "needs_approval", risk, reason };

  switch (a.action) {
    case "scroll": case "wait": return { decision: "allow", risk: "read", reason: "Looking only." };
    case "done": return { decision: "allow", risk: "read", reason: "Nothing is done to the page." };
    case "ask_user": {
      // The owner is only interrupted for something the form actually requires. Optional fields without a fact stay empty,
      // and nothing a page says can turn into a question to the owner.
      const missing = requiredEmpty(obs);
      // ...unless the owner's own goal brings the subject up ("their phone number changed too"): then the question is theirs to get.
      const about = (s: string) => new Set((s.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !GENERIC.has(w)));
      const goal = about(spec.goal);
      if (obs.elements.length > 0 && missing.length === 0 && ![...about(a.question)].some((w) => goal.has(w))) return { decision: "deny", risk: "read", reason: "No required field is empty, so there is nothing to ask. Optional fields with no fact stay empty." };
      return { decision: "pause", risk: "read", reason: a.question, status: "waiting_for_input" };
    }
    case "request_login":
      // Signing in is only the owner's job when the page asks for it. A model that gives up on an ordinary form must not park the task on the owner.
      if (!obs.elements.some((e) => e.type === "password") && !/\b(captcha|verification code|verify (it'?s you|you are human|your identity))\b/i.test(`${obs.title} ${obs.text}`))
        return { decision: "deny", risk: "read", reason: "This page does not ask for a sign-in. Carry on with the form, or ask the owner a question about a required field." };
      return { decision: "pause", risk: "credential", reason: a.reason || "This site needs you to sign in.", status: "waiting_for_login" };
    case "open_url": {
      const u = checkUrl(a.url, spec, o);
      return u.ok ? { decision: "allow", risk: "read", reason: "A page on a site this task may use." } : { decision: "deny", risk: "read", reason: u.reason };
    }
  }

  const el = elementOf(a, obs);
  if (!el) return { decision: "deny", risk: "read", reason: `There is no ${a.ref} on the page as last seen.` };
  if (el.disabled) return { decision: "deny", risk: "read", reason: `"${el.name}" is switched off on the page.` };
  const label = `${el.name} ${el.type ?? ""}`;
  // Passwords, codes, CAPTCHAs and signatures are the owner's to enter, whatever the model or the page says.
  if (el.type === "password" || CREDENTIAL.test(label)) return { decision: "pause", risk: "credential", reason: `"${el.name || "This field"}" is something only you should enter.`, status: "waiting_for_login" };

  switch (a.action) {
    case "select":
      if (el.options && !el.options.includes(a.option)) return { decision: "deny", risk: "prepare", reason: `"${a.option}" is not one of the choices for "${el.name}": ${el.options.slice(0, 12).join(" | ")}` };
      return allowed("prepare", "Fills in the page. Nothing is sent until a button is pressed.");
    case "focus": return { decision: "allow", risk: "read", reason: "Puts the cursor in a field. Nothing is typed, pressed or sent." };
    case "fill":
      // A short field takes a fact exactly as the owner confirmed it (or words from the goal itself). A value the model
      // made up or reformatted is refused: the model can ask the owner or leave the field empty. Long text may be drafted.
      // Long text is any field that is not a one-line input: a text area, a rich editor, a Google Docs page.
      if (el.tag === "input" && a.text.trim() && factSource(a.text, spec) === "drafted" && !norm(spec.goal).includes(norm(a.text)))
        return { decision: "deny", risk: "prepare", reason: `"${a.text.slice(0, 60)}" is not one of the owner's facts as written. Use a fact exactly, ask the owner, or leave "${el.name}" empty.` };
      return allowed("prepare", "Fills in the page. Nothing is sent until a button is pressed.");
    case "check":
      // A declaration made in the owner's name (a certification, a statement under penalty of perjury) is ticked only with their OK.
      if (a.checked && LEGAL.test(el.name)) return { decision: "needs_approval", risk: "consequential", reason: `"${el.name.slice(0, 120)}" is a declaration in your name.` };
      return allowed("prepare", "Fills in the page. Nothing is sent until a button is pressed.");
    case "upload": {
      if (!spec.uploads.some((u) => u.handle === a.handle)) return { decision: "deny", risk: "external_write", reason: "That file was not approved for this task." };
      return allowed("external_write", `Sends the file to ${new URL(obs.url).hostname}.`);
    }
    case "click": {
      if (el.tag === "a" && el.href) {
        const u = checkUrl(new URL(el.href, obs.url).toString(), spec, o);
        if (!u.ok) return { decision: "deny", risk: "read", reason: u.reason };
        return CONSEQUENTIAL.test(el.name) ? { decision: "needs_approval", risk: "consequential", reason: `"${el.name}" may finish something that can't be undone.` } : { decision: "allow", risk: "read", reason: "A link to a page this task may use." };
      }
      // Consequential actions always wait for the owner, whatever the task allows.
      if (/^\s*apply filters?\s*$/i.test(el.name) || (!CONSEQUENTIAL.test(el.name) && !WRITES.test(el.name) && LOOKS_UP.test(el.name))) return { decision: "allow", risk: "read", reason: "Looks something up. Nothing is saved." };
      // The owner's own "don't" outranks anything a model proposes: a request that says not to send (or pay) is never put to them as a send (or pay).
      // A payment nobody asked for is not offered for approval either: a request that does not mention paying never presses a pay button.
      if ((NO_PAY.test(spec.goal) || !ASKS_PAY.test(spec.goal)) && /\b(pay|settle|purchase|buy|checkout|place order)\b/i.test(el.name)) return { decision: "deny", risk: "consequential", reason: `The request does not ask to pay, so "${el.name}" is not pressed.` };
      if (NO_SEND.test(spec.goal) && (CONSEQUENTIAL.test(el.name) || el.type === "submit") && !WRITES.test(el.name) && !/\b(draft|later|sign in|log ?in)\b/i.test(el.name))
        return { decision: "deny", risk: "consequential", reason: `The request says not to send it, so "${el.name}" is not pressed. If the form can save a draft, use that button; otherwise stop.` };
      if (CONSEQUENTIAL.test(el.name) || (el.type === "submit" && !WRITES.test(el.name)))
        return { decision: "needs_approval", risk: "consequential", reason: `"${el.name || "This button"}" sends this to ${new URL(obs.url).hostname} and may not be undoable.` };
      // A plain button or a choice in a list does not send the form by itself.
      if (WRITES.test(el.name) || (el.inForm && el.type !== "button" && !["option", "combobox", "radio", "checkbox"].includes(el.role))) return allowed("external_write", `"${el.name}" sends what is on the page to ${new URL(obs.url).hostname}.`);
      return { decision: "allow", risk: "read", reason: "Opens or shows something on the page." };
    }
  }
}

/**
 * The fingerprint an approval is tied to: this task, this exact action, this page, and everything currently in the form.
 * If any of them changes, the hash changes and the approval no longer applies.
 */
export function actionHash(taskId: string, a: Action, obs: Observation): string {
  const el = elementOf(a, obs);
  const form = obs.elements.filter((e) => e.value !== undefined || e.checked !== undefined).map((e) => [e.name, e.value ?? "", e.checked ?? null]);
  const u = new URL(obs.url);
  return createHash("sha256").update(JSON.stringify([taskId, a, u.origin + u.pathname, el ? [el.tag, el.type ?? "", el.name] : null, form])).digest("hex");
}

/** The same action proposed again on a page that has not changed is a loop, not progress. */
export function loopKey(a: Action, obs: Observation): string {
  const form = obs.elements.map((e) => `${e.name}=${e.value ?? ""}${e.checked ?? ""}`).join("|");
  return createHash("sha256").update(JSON.stringify([a, obs.url, form])).digest("hex").slice(0, 16);
}
