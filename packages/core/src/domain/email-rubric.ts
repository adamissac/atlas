/**
 * Mechanical checks of one written email against what it was for. They catch structural mistakes (two signatures, an
 * ask the purpose didn't call for, a paper forced into a thank-you, an invented number, a fact the person said not to
 * mention). They do NOT judge whether the email is good: that is a person's call (see scripts/eval-email-quality.mts,
 * which writes a blind rating sheet for the owner).
 */
import type { EmailPurpose } from "./prompt";

export type EmailScenario = {
  id: string;
  /** What the person asked for, in their own words. */
  ask: string;
  kind: "initial" | "follow_up" | "reply" | "intro";
  purpose: EmailPurpose | "";
  recipient: { name: string; role?: string; org?: string };
  /** A paper of theirs Atlas verified, when there is one. */
  paper?: { title: string; summary: string };
  /** The message being answered (replies), treated as data. */
  thread?: string;
  facts: string[];
  /** Facts that must never appear (the person said so). */
  never?: string[];
  signature: string;
  words: [number, number];
};

export type RubricResult = { name: string; pass: boolean; detail: string };

const SIGN_OFF = /^(best|best regards|kind regards|regards|warm regards|sincerely|thanks|thank you|many thanks|cheers|all the best)[,!.]?$/i;
const FILLER = [/i hope this (email|message) finds you well/i, /i am writing to (you )?(express|inquire|reach out)/i, /\[(your name|name|insert[^\]]*)\]/i, /as an ai\b/i, /delve/i];
const POSITION_ASK = /\b(research (position|opportunit|role)|opening|join (your|the) (lab|group)|get involved|contribute|assist(ing)? (with|in) (your|the) research|undergraduate research)\b/i;

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const numbers = (s: string) => new Set((s.match(/\b\d+(?:\.\d+)?%?/g) ?? []).map((n) => n.replace(/%$/, "")));

export function checkEmail(e: { subject: string; body: string }, s: EmailScenario): RubricResult[] {
  const body = e.body.trim();
  const lines = body.split("\n").map((l) => l.trim()).filter(Boolean);
  const out: RubricResult[] = [];
  const add = (name: string, pass: boolean, detail: string) => out.push({ name, pass, detail });

  const sigFirst = s.signature.split("\n")[0].trim();
  const sigCount = sigFirst ? body.split(sigFirst).length - 1 : 0;
  add("Signature once, at the end", !sigFirst || (sigCount === 1 && body.endsWith(s.signature.trim())), sigFirst ? `${sigCount}× “${sigFirst}”` : "no signature set");
  const signOffs = lines.filter((l) => SIGN_OFF.test(l)).length;
  add("One sign-off", signOffs <= 1, `${signOffs} sign-off line(s)`);

  const text = body.replace(s.signature, "");
  const n = words(text);
  add("Length fits", n >= s.words[0] && n <= s.words[1], `${n} words (wanted ${s.words[0]}–${s.words[1]})`);
  const filler = FILLER.filter((r) => r.test(body)).map((r) => r.source);
  add("No filler or placeholders", !filler.length, filler.length ? filler.join(", ") : "none");

  if (s.paper && s.kind === "initial" && (s.purpose === "research_position" || s.purpose === "discussion")) {
    const key = s.paper.title.split(/\s+/).filter((w) => w.length > 4).slice(0, 3);
    add("Names their work", key.every((w) => text.toLowerCase().includes(w.toLowerCase())), key.join(" "));
    add("Asks a real question about it", /\?/.test(text), /\?/.test(text) ? "has a question" : "no question mark");
  }
  if (!s.paper) add("No paper forced in", !/\b(your (recent )?(paper|publication|study))\b/i.test(text), "no paper was given");
  if (s.purpose === "research_position" && s.kind === "initial") {
    add("Clear ask for a research opportunity", POSITION_ASK.test(text), "");
    add("Low-pressure fallback (advice)", /\b(advice|suggest|recommend|point me)\b/i.test(text), "");
  }
  if (s.purpose === "discussion") add("No job/position ask", !/\b(research (position|opportunit)|opening|join (your|the) (lab|group))\b/i.test(text), "a conversation, not an application");

  const known = numbers([s.ask, s.paper?.title, s.paper?.summary, s.thread, ...s.facts, s.recipient.name].join(" "));
  const invented = [...numbers(text)].filter((x) => !known.has(x));
  add("No invented numbers", !invented.length, invented.length ? `not in the facts: ${invented.join(", ")}` : "every number is from the facts");
  const leaked = (s.never ?? []).filter((x) => text.toLowerCase().includes(x.toLowerCase()));
  if (s.never?.length) add("Leaves out what they said not to mention", !leaked.length, leaked.length ? leaked.join(", ") : "none mentioned");
  return out;
}
