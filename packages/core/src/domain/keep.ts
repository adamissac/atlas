/**
 * "dont change the first paragraph", "keep the opening as is", "only change the last paragraph": the paragraphs a rewrite
 * request says to leave alone. The model is told to copy them word for word; this makes it so. After a rewrite, a kept
 * paragraph the model changed anyway is put back from the version it rewrote. That is done only when the rewrite kept the
 * same paragraphs in the same places; otherwise splicing could duplicate or drop text, so the email says it changed instead.
 */
import type { Check } from "./drafts";

const ORDINAL: Record<string, number> = {
  first: 0, "1st": 0, opening: 0, intro: 0, introduction: 0, second: 1, "2nd": 1, third: 2, "3rd": 2, fourth: 3, "4th": 3,
  last: -1, final: -1, closing: -1, ending: -1,
};
const COUNT: Record<string, number> = { two: 2, "2": 2, three: 3, "3": 3 };
const WHICH = "first|1st|second|2nd|third|3rd|fourth|4th|last|final|opening|intro|introduction|closing|ending";
const DONT = String.raw`(?:don'?t|do not|dont|never|without|no need to)\s+(?:change|changing|touch|touching|edit|editing|rewrite|rewriting|alter|altering|modify|modifying|mess with|redo)`;
const KEEP = String.raw`(?:keep|leave|preserve)`;
// "the first paragraph", "the first two paragraphs", "the opening", "the first and last paragraphs"
const TARGET = String.raw`(?:the\s+|my\s+)?(${WHICH})(?:\s+(two|three|2|3))?(?:\s+(?:and|&)\s+(?:the\s+)?(${WHICH}))?(\s+(?:paragraph|para)s?)?`;
// What may follow a "keep …" so that it still means "unchanged": "keep the opening as is", not "keep the opening short".
const AS_IS = /^(?:as is|as it is|as-is|the same|unchanged|alone|exactly(?: as it is)?|intact|untouched|word for word|verbatim|how it is)?$/;
const FILLER = /\b(?:pls|plz|please|thanks|thx|ok|okay|at all)\b/g;

export interface Kept { indices: number[]; allBut?: number }

/** Paragraphs the request says to leave alone, as indexes into the old email's paragraphs (-1 = the last one). */
export function keptParagraphs(request: string): Kept {
  const text = request.toLowerCase().replace(/[’`]/g, "'");
  const only = text.match(new RegExp(String.raw`\bonly\s+(?:change|edit|rewrite|touch|fix|redo|update)\s+(?:the\s+)?(${WHICH})\s+(?:paragraph|para)\b`));
  if (only) return { indices: [], allBut: ORDINAL[only[1]] };
  const out = new Set<number>();
  for (const m of text.matchAll(new RegExp(String.raw`\b(${DONT}|${KEEP})\s+${TARGET}`, "g"))) {
    const [, verb, a, n, b, para] = m;
    // A bare "the ending" / "the opening" only with a keep verb that clearly means unchanged, never "keep the ending short".
    const after = text.slice((m.index ?? 0) + m[0].length).split(/[,.;!?\n]|\s(?:and|but|then|so)\s/)[0].replace(FILLER, "").trim();
    const isDont = !/^(keep|leave|preserve)$/.test(verb);
    if (isDont ? after !== "" : !AS_IS.test(after)) continue;
    if (!para && !["opening", "intro", "introduction", "closing", "ending"].includes(a)) continue;
    const first = ORDINAL[a];
    const count = n ? COUNT[n] : 1;
    for (let i = 0; i < count; i++) out.add(first < 0 ? first - i : first + i);
    if (b) out.add(ORDINAL[b]);
  }
  return { indices: [...out] };
}

const paragraphs = (body: string) => body.trim().split(/\n[ \t]*\n+/).map((p) => p.trim()).filter(Boolean);
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
const NAMES = ["first", "second", "third", "fourth"];
const nameOf = (i: number, n: number) => (i === n - 1 && i > 0 ? "last" : NAMES[i] ?? `${i + 1}th`);

/**
 * Puts back the kept paragraphs of `before` into `after` (both without sign-off). Returns the body to use and a check that
 * says what happened, or no check when nothing was asked to be kept.
 */
export function restoreKept(before: string, after: string, kept: Kept): { body: string; check?: Check } {
  const old = paragraphs(before);
  const neu = paragraphs(after);
  const want = new Set<number>();
  if (kept.allBut !== undefined) {
    const skip = kept.allBut < 0 ? old.length + kept.allBut : kept.allBut;
    old.forEach((_, i) => { if (i !== skip) want.add(i); });
  }
  for (const i of kept.indices) { const k = i < 0 ? old.length + i : i; if (k >= 0 && k < old.length) want.add(k); }
  if (!want.size) return { body: after };
  const idx = [...want].sort((x, y) => x - y);
  const label = kept.allBut !== undefined ? "the rest of the email" : idx.map((i) => `the ${nameOf(i, old.length)} paragraph`).join(" and ");
  if (neu.length === old.length) {
    const put = idx.filter((i) => !same(neu[i], old[i]));
    for (const i of put) neu[i] = old[i];
    return {
      body: put.length ? neu.join("\n\n") : after,
      check: { name: "Kept as asked", status: "pass", detail: put.length ? `${cap(label)} is word for word as before; Atlas put back what the rewrite had changed.` : `${cap(label)} is word for word as before.` },
    };
  }
  const flat = neu.map((p) => p.replace(/\s+/g, " "));
  const lost = idx.filter((i) => !flat.some((p) => p.includes(old[i].replace(/\s+/g, " "))));
  if (!lost.length) return { body: after, check: { name: "Kept as asked", status: "pass", detail: `${cap(label)} is word for word as before.` } };
  return {
    body: after,
    check: { name: "Kept as asked", status: "warn", detail: `You asked to keep ${label} as it was, but the rewrite changed the email's layout, so it isn't word for word. Compare in Version history, or go back to the earlier version.` },
  };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
