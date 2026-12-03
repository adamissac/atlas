/** Deterministic text checks behind memory retrieval and draft review. No model is asked whether a model was right. */

const STOP = new Set(("a an and are as at be been but by can could did do does dont for from had has have her him his how i if in into is it its just me my n no not of on or our " +
  "pls please so some than that the their them then there these they this to too u up ur us was we were what when which who why will with would you your yall im ive id " +
  "about also any each more most much other should such very").split(" "));
/** Words that say what to do with a thing, not what the thing is ("never mention my GPA" is about "gpa"). */
const VERBS = new Set("mention mentions mentioning say saying talk talking include including bring use using write writing email emails never ever again anymore stop avoid future project".split(" "));

export function words(text: string): string[] {
  // Apostrophes go first, so "don't" is one word ("dont", a stop word) and not "don" plus "t".
  return text.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9+#.\s-]/g, " ").split(/[\s-]+/).map((w) => w.replace(/^\.+|\.+$/g, "")).filter(Boolean);
}
/** Content words, in order, without repeats. */
export function keywords(text: string, max = 24): string[] {
  return [...new Set(words(text).filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, max);
}
/** Light stemming so "classes" matches "class" and "emails" matches "email". Never shortens a word below three letters. */
const stem = (w: string) => {
  let s = w.replace(/(ing|ed)$/, (m) => (w.length - m.length >= 3 ? "" : m));
  if (/(s|x|z|ch|sh)es$/.test(s)) s = s.slice(0, -2);
  else if (s.endsWith("s") && !s.endsWith("ss") && s.length > 3) s = s.slice(0, -1);
  return s;
};

/**
 * Which "never mention" rules a text breaks. A rule may list several things ("my GPA or my SAT score"); it is broken when
 * every subject word of any one of them appears in the same sentence. One sentence, so "my current job" is not triggered
 * by "current" in one paragraph and "job" in another.
 */
export function exclusionHits(body: string, exclusions: string[]): string[] {
  const sentences = body.split(/(?<=[.!?])\s+|\n+/).map((t) => new Set(words(t).map(stem)));
  return exclusions.filter((rule) =>
    rule.split(/[,;]|\bor\b|\band\b/i).some((part) => {
      const subject = keywords(part).filter((w) => !VERBS.has(w)).slice(0, 4).map(stem);
      return subject.length > 0 && sentences.some((have) => subject.every((w) => have.has(w)));
    }));
}

/** Share of a claim's content words found in the best-matching source text (0..1). */
export function support(claim: string, sources: string[]): number {
  const want = keywords(claim).map(stem);
  if (!want.length) return 1;
  let best = 0;
  for (const s of sources) {
    const have = new Set(words(s).map(stem));
    best = Math.max(best, want.filter((w) => have.has(w)).length / want.length);
    if (best === 1) break;
  }
  return best;
}

/** How alike two emails are: shared three-word runs over all three-word runs (0..1). Greetings and sign-offs count too, so 0.6+ means the middle is the same. */
export function similarity(a: string, b: string): number {
  const grams = (t: string) => { const w = words(t); return new Set(w.slice(0, -2).map((_, i) => `${w[i]} ${w[i + 1]} ${w[i + 2]}`)); };
  const x = grams(a), y = grams(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const g of x) if (y.has(g)) both++;
  return both / (x.size + y.size - both);
}

/** The parts of a long document that matter for one task: its opening (who this is) plus the passages sharing the most words with the focus. */
export function relevantPassages(text: string, focus: string, budget = 4000): string {
  if (text.length <= budget) return text;
  const want = new Set(keywords(focus, 60).map(stem));
  const blocks = text.split(/\n\s*\n|\n(?=[A-Z][A-Za-z &/]{2,30}\n)/).map((b) => b.trim()).filter(Boolean);
  // A résumé without blank lines is one block: fall back to fixed windows of lines.
  const parts = blocks.length > 3 ? blocks : (text.match(/(?:[^\n]*\n?){1,8}/g) ?? [text]).map((b) => b.trim()).filter(Boolean);
  const head = parts[0].slice(0, 600);
  const ranked = parts.slice(1).map((p, i) => ({ p, i, score: words(p).map(stem).filter((w) => want.has(w)).length / Math.sqrt(words(p).length + 1) }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const keep: typeof ranked = [];
  let used = head.length;
  for (const r of ranked) {
    if (used + r.p.length > budget) continue;
    keep.push(r);
    used += r.p.length;
  }
  return [head, ...keep.sort((a, b) => a.i - b.i).map((r) => r.p)].join("\n\n");
}
