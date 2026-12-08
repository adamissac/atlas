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
  return obs.elements.filter((e) => e.required && !e.disabled && (e.checked === false || e.value === "" || (e.tag === "select" && e.options?.[0] === e.value)));
}

/** Is this value one of the owner's confirmed facts? Returns the fact's key, or "drafted". */
export function factSource(text: string, spec: Pick<TaskSpec, "facts">): string {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const t = norm(text);
  return spec.facts.find((f) => norm(f.value) === t)?.key ?? "drafted";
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
      if (obs.elements.length > 0 && missing.length === 0) return { decision: "deny", risk: "read", reason: "No required field is empty, so there is nothing to ask. Optional fields with no fact stay empty." };
      return { decision: "pause", risk: "read", reason: a.question, status: "waiting_for_input" };
    }
    case "request_login": return { decision: "pause", risk: "credential", reason: a.reason || "This site needs you to sign in.", status: "waiting_for_login" };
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
    case "fill": case "check":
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
      if (CONSEQUENTIAL.test(el.name) || (el.type === "submit" && !WRITES.test(el.name)))
        return { decision: "needs_approval", risk: "consequential", reason: `"${el.name || "This button"}" sends this to ${new URL(obs.url).hostname} and may not be undoable.` };
      if (WRITES.test(el.name) || el.inForm) return allowed("external_write", `"${el.name}" sends what is on the page to ${new URL(obs.url).hostname}.`);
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
