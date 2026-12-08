/** Deterministic text checks behind memory retrieval and draft review. No model is asked whether a model was right. */

const STOP = new Set(("a an and are as at be been but by can could did do does dont for from had has have her him his how i if in into is it its just me my n no not of on or our " +
  "pls please so some than that the their them then there these they this to too u up ur us was we were what when which who why will with would you your yall im ive id " +
  "about also any each more most much other should such very").split(" "));
/** Words that say what to do with a thing, not what the thing is ("never mention my GPA" is about "gpa"). */
const VERBS = new Set("mention mentions mentioning say saying talk talking include including bring use using write writing never ever again anymore stop avoid neither either nor anything something everything stuff thing things fact facts being having related regarding details info information".split(" "));
/** "…in this project", "…in future emails": where a rule applies, not what it is about. */
const SCOPE = /\b(in|from|for|on)\s+(this|the|these|those|future|all|any|my|our)?\s*(project|projects|emails?|messages?|drafts?|outreach)\b/gi;

export function words(text: string): string[] {
  // Apostrophes go first, so "don't" is one word ("dont", a stop word) and not "don" plus "t".
  return text.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9+#.\s-]/g, " ").split(/[\s-]+/).map((w) => w.replace(/^\.+|\.+$/g, "")).filter(Boolean);
}
/** Content words, in order, without repeats. */
export function keywords(text: string, max = 24): string[] {
  return [...new Set(words(text).filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, max);
}
/** Light stemming so a rule about "courses", "classes" or "my divorce" also catches "course", "class" and "divorced". Never shortens below three letters. */
const stem = (w: string) => {
  let s = w;
  for (const end of ["ing", "ed"]) if (s.endsWith(end) && s.length - end.length >= 3) { s = s.slice(0, -end.length); break; }
  if (/(ss|x|ch|sh)es$/.test(s)) s = s.slice(0, -2);
  else if (s.endsWith("s") && !s.endsWith("ss") && s.length > 3) s = s.slice(0, -1);
  if (s.endsWith("e") && s.length > 3) s = s.slice(0, -1);
  return s;
};

/** Sentences, without breaking at an abbreviation ("Ph.D. advisor", "U.S. citizenship") or at a line that merely wraps. */
function sentences(text: string): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    let from = 0;
    for (const m of para.matchAll(/(\S+)[.!?]+["”’)]*\s+(?=["“(]?[A-Z])/g)) {
      const word = m[1];
      if (word.includes(".") || word.replace(/[^A-Za-z]/g, "").length <= 3) continue; // an abbreviation or initial, not the end of a sentence
      out.push(para.slice(from, m.index! + m[0].length));
      from = m.index! + m[0].length;
    }
    out.push(para.slice(from));
  }
  return out.filter((t) => t.trim());
}

/** The things one "never mention" rule names. Usually one. "my GPA or my SAT score" is two; "that I work at Ernst and Young" is one. */
function ruleSubjects(rule: string): string[][] {
  const subject = (t: string) => {
    const all = keywords(t.replace(SCOPE, " ")).filter((w) => !VERBS.has(w));
    const named = all.filter((w) => !/^[\d.]+$/.test(w)); // "my 2.9 GPA" is about the GPA, whatever number the email gives
    return (named.length ? named : all).slice(0, 6).map(stem);
  };
  const lists = rule.split(/[,;/&]|\bor\b|\bnor\b/i).flatMap((part) => {
    // "and" joins a list only when both sides look alike ("GPA and SAT"); otherwise it is part of a name or phrase.
    const sides = part.split(/\band\b/i).map(subject);
    return sides.length > 1 && sides.every((x) => x.length > 0 && x.length === sides[0].length) ? sides : [subject(part)];
  });
  return lists.filter((x) => x.length > 0);
}

/**
 * Which "never mention" rules a text breaks. A rule is broken when every subject word of one of the things it names appears
 * in the same sentence. One sentence, so "my current job" is not triggered by "current" in one paragraph and "job" in another.
 * It errs toward flagging: a blocked email takes one edit to fix, a leaked one cannot be taken back.
 */
export function exclusionHits(body: string, exclusions: string[]): string[] {
  const have = sentences(body).map((t) => new Set(words(t).map(stem)));
  return exclusions.filter((rule) => ruleSubjects(rule).some((subject) => have.some((sentence) => subject.every((w) => sentence.has(w)))));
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

/** Word-level difference between two texts (longest common subsequence). Emails are a few hundred words, so the table is small. */
export function wordDiff(before: string, after: string): { kind: "same" | "added" | "removed"; text: string }[] {
  const a = before.split(/(\s+)/), b = after.split(/(\s+)/);
  const n = a.length, m = b.length;
  // The table has n×m cells. Past about four million (two texts of ~1,400 words each) it costs too much memory and time
  // for a page view, so the change is shown whole.
  if (n * m > 4_000_000) return [...(before ? [{ kind: "removed" as const, text: before }] : []), ...(after ? [{ kind: "added" as const, text: after }] : [])];
  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: { kind: "same" | "added" | "removed"; text: string }[] = [];
  const push = (kind: "same" | "added" | "removed", text: string) => { const last = out.at(-1); if (last?.kind === kind) last.text += text; else out.push({ kind, text }); };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { push("same", a[i]); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) push("removed", a[i++]);
    else push("added", b[j++]);
  }
  while (i < n) push("removed", a[i++]);
  while (j < m) push("added", b[j++]);
  return out;
}

/**
 * Checks the email's own sentences, not what the model says it used. Three things a reader would take as fact:
 *  - numbers about the sender (a GPA, years, a percentage, a count) that appear nowhere in their record;
 *  - things the sender says they did ("I built", "I published", "my internship at") whose words are not in their record;
 *  - statements about the recipient's work whose numbers are not in the sources, or whose "not/no/never" is the
 *    opposite of the source sentence it rests on (a reversed finding).
 * Deterministic and strict on numbers; looser on wording. It does not judge relevance or tone.
 */
const SELF = /\b(i|i'm|im|i've|ive|i'd|my|me|we|our)\b/i;
const DID = /\b(built|build|published|publish|developed|led|lead|worked|work|interned|intern|internship|researched|studied|completed|won|awarded|created|designed|founded|co-?founded|taught|wrote|authored|presented|managed|ran|trained|implemented)\b/i;
const THEIRS = /\b(your|you)\b/i;
const NEG = /\b(not|no|never|without|none|neither|nor|fails?|failed|cannot|can't|cant|didn't|didnt|doesn't|doesnt|isn't|isnt|wasn't|wasnt|unable)\b/i;
// Numbers that are part of the ask or the timing, not claims: "15-20 minutes", "3pm", "10:30", "Dec 12", "12/15".
const ASK_NUMBER = /\b\d+(?:\.\d+)?(?:\s*(?:-|–|to)\s*\d+(?:\.\d+)?)?\s*-?\s*(min|mins|minute|minutes|hour|hours|hr|hrs|day|days|week|weeks|month|months)\b/gi;
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const WHEN = new RegExp([
  "\\b\\d{1,2}(?::\\d{2})?\\s*(?:am|pm|a\\.m\\.|p\\.m\\.)",
  "\\b\\d{1,2}:\\d{2}\\b",
  `\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`,
  `\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}`,
  "\\b\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?\\b",
].join("|"), "gi");
const numbersIn = (s: string) => (s.replace(ASK_NUMBER, " ").replace(WHEN, " ").replace(/[“"][^”"]{3,200}[”"]/g, " ").match(/\b\d+(?:[.,]\d+)?%?/g) ?? []).map((n) => n.replace(/,/g, ""));
// B05: the unit a number is given in, so "12% better" is not passed by a source that says "12 ms". Only units that
// change what a number means; a plain count ("12 datasets") has none.
const UNIT: [RegExp, string][] = [[/^(%|percent\b|per cent\b|percentage points?\b)/i, "%"], [/^(x\b|×|times\b|fold\b)/i, "×"],
  [/^(ms\b|milliseconds?\b)/i, "ms"], [/^(s\b|secs?\b|seconds?\b)/i, "s"], [/^(k\b|thousand\b)/i, "thousand"], [/^(m\b|million\b|mn\b)/i, "million"],
  [/^(b\b|bn\b|billion\b)/i, "billion"], [/^(gb\b|gigabytes?\b)/i, "GB"], [/^(tb\b|terabytes?\b)/i, "TB"], [/^(mb\b|megabytes?\b)/i, "MB"],
  [/^(hours?\b|hrs?\b)/i, "hours"], [/^(days?\b)/i, "days"], [/^(years?\b|yrs?\b)/i, "years"]];
function unitsOf(n: string, sentence: string): string[] {
  const bare = n.replace(/%$/, "").replace(".", "\\.");
  const out: string[] = [];
  for (const m of sentence.replace(/,/g, "").matchAll(new RegExp(`(?:^|[^0-9.])${bare}(?![0-9])(%?)\\s*-?\\s*`, "g"))) {
    if (m[1]) { out.push("%"); continue; }
    const rest = sentence.replace(/,/g, "").slice((m.index ?? 0) + m[0].length);
    out.push(UNIT.find(([re]) => re.test(rest))?.[1] ?? "");
  }
  return out;
}
const hasNumber = (n: string, sources: string[]) => { const bare = n.replace(/%$/, ""); return sources.some((s) => new RegExp(`(^|[^0-9.])${bare.replace(".", "\\.")}(?![0-9])`).test(s.replace(/,/g, ""))); };

export function checkStatements(text: string, o: { aboutUser: string[]; sources: string[] }): { fail: string[]; warn: string[] } {
  const fail: string[] = [];
  const warn: string[] = [];
  const clip = (s: string) => `“${s.trim().replace(/\s+/g, " ").slice(0, 110)}”`;
  const lines = sentences(text).map((s) => s.trim()).filter((s) => s.length > 3);
  // The greeting and sign-off are not claims.
  const body = lines.filter((s) => !/^(hi|hello|dear|hey|best|thanks|thank you|sincerely|regards|cheers)\b[^.!?]{0,60}[,!.]?$/i.test(s));
  const srcSentences = o.sources.flatMap((s) => sentences(s));
  // How alike two sentences are, leaving the numbers out: the number being checked must not count as evidence for itself.
  const alike = (a: string, b: string) => support(a.replace(/\d+(?:[.,]\d+)?/g, " "), [b.replace(/\d+(?:[.,]\d+)?/g, " ")]);
  for (const s of body) {
    const self = SELF.test(s);
    const theirs = THEIRS.test(s) && !self;
    for (const n of numbersIn(s)) {
      if (/^(19|20)\d\d$/.test(n)) {
        // B05: a year. About the sender, it must be in their record; about their work, in a source sentence about the same thing.
        if (THEIRS.test(s)) {
          if (srcSentences.some((x) => x.includes(n) && alike(s, x) >= 0.2) || o.aboutUser.some((x) => x.includes(n))) continue;
          if (o.sources.some((x) => x.includes(n))) { warn.push(`${clip(s)}: ${n} is in the sources, but not for what this says`); continue; }
        } else if (o.aboutUser.some((x) => x.includes(n)) || (!self && o.sources.some((x) => x.includes(n)))) continue;
        else if (self && o.sources.some((x) => x.includes(n))) { warn.push(`${clip(s)}: ${n} is in the sources, not in your record`); continue; }
      }
      // A number has to be in the sender's record, or in a source sentence about the same thing: the same number
      // somewhere in a paper is not their GPA. (Quoted titles are taken out first, so "Study 2 of…" is not checked.)
      if (hasNumber(n, o.aboutUser)) continue;
      // Otherwise it has to be in a source sentence that says something like this one, not just anywhere in the sources.
      const about = srcSentences.filter((x) => hasNumber(n, [x]) && alike(s, x) >= 0.2);
      if (about.length) {
        // The same number in a sentence about the same thing, but in another unit ("12%" here, "12 ms" there): a warning.
        const mine = unitsOf(n, s)[0] ?? "";
        const theirsUnits = [...new Set(about.flatMap((x) => unitsOf(n, x)))];
        if (mine && !theirsUnits.includes(mine)) warn.push(`${clip(s)}: ${n.replace(/%$/, "")} ${mine === "%" ? "percent" : mine} here, but the source has ${theirsUnits.map((u) => u ? `${n.replace(/%$/, "")} ${u === "%" ? "percent" : u}` : `a plain ${n.replace(/%$/, "")}`).join(" or ")}`);
        continue;
      }
      if (self) fail.push(`${clip(s)}: ${n} is not in your record`);
      else warn.push(hasNumber(n, o.sources) ? `${clip(s)}: ${n} is in the sources, but not where they say this` : `${clip(s)}: ${n} is not in the sources`);
    }
    if (self && DID.test(s) && o.aboutUser.length && support(s, o.aboutUser) < 0.5) warn.push(`${clip(s)}: not found in your record`);
    if (theirs && srcSentences.length) {
      const best = srcSentences.map((x) => ({ x, sc: support(s, [x]) })).sort((a, b) => b.sc - a.sc)[0];
      if (best && best.sc >= 0.5 && NEG.test(s) !== NEG.test(best.x)) warn.push(`${clip(s)}: the source says the opposite (“${best.x.trim().slice(0, 90)}”)`);
    }
  }
  return { fail: [...new Set(fail)], warn: [...new Set(warn)] };
}

/**
 * The things a one-off request says to leave out ("make it nicer n dont mention my GPA" → ["my GPA"]), so the rewrite
 * is checked against them like a saved never-mention rule. Informal spelling is normal.
 */
export function exclusionsIn(request: string): string[] {
  const out: string[] = [];
  const re = /\b(?:don'?t|dont|do not|never|no need to|please don'?t|stop)\s+(?:mention(?:ing)?|bring(?:ing)? up|includ(?:e|ing)|talk(?:ing)? about|say(?:ing)? anything about|reference)\s+(.+?)(?=\s*(?:[,.;!\n]|\b(?:and|but|n|plus)\s+(?:make|add|keep|say|use|be|mention|ask|remove|cut)\b|$))/gi;
  for (const m of request.matchAll(re)) {
    const thing = m[1].replace(/^(anything about|the fact that|that)\s+/i, "").trim();
    if (thing && thing.split(/\s+/).length <= 8) out.push(thing);
  }
  return out;
}

/**
 * Which of the researched claims an email actually rests on (B06): the ones whose source it names (a paper's title) or
 * most of whose distinctive words it repeats. The recipient's address claim counts when the email goes to that address.
 * Used to record an email's evidence, and recomputed when the email is rewritten or edited.
 */
export function claimsUsed<T extends { id: string; claim: string; source_title?: string | null }>(email: { to?: string; subject: string; body: string }, claims: T[]): T[] {
  const text = ` ${words(`${email.subject} ${email.body}`).join(" ")} `;
  const have = new Set(words(`${email.subject} ${email.body}`).map(stem));
  return claims.filter((c) => {
    const addr = /^Professional email:\s*(\S+)/i.exec(c.claim)?.[1];
    if (addr) return !!email.to && addr.toLowerCase() === email.to.toLowerCase();
    const title = words(c.source_title ?? "").join(" ");
    if (title.split(" ").length >= 3 && text.includes(` ${title} `)) return true;
    const k = keywords(c.claim).filter((w) => w.length >= 4).map(stem);
    if (k.length < 2) return false;
    const hit = k.filter((w) => have.has(w)).length;
    return hit >= Math.min(3, k.length) && hit / k.length >= 0.5;
  });
}
