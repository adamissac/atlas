/**
 * Reads the return date out of an out-of-office reply ("I'm away until 15 December", "back on Monday, Jan 5",
 * "returning 1/12"). Deterministic and conservative: a date it can't read is null, never a guess. The date is the
 * next one on or after the day the auto-reply arrived, and never more than 120 days later.
 */
const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6,
  aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};
const M = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");
const CUE = String.raw`(?:until|till|through|thru|back(?:\s+in\s+the\s+office)?\s+(?:on\s+)?|return(?:ing)?\s+(?:to\s+the\s+office\s+)?(?:on\s+)?|returns?\s+(?:on\s+)?|away\s+(?:until|till)|out\s+(?:of\s+(?:the\s+)?office\s+)?(?:until|till|through))`;
const WEEKDAY = String.raw`(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?,?\s+)?`;

export function awayUntil(text: string, receivedAt: Date): Date | null {
  const t = text.toLowerCase().replace(/\s+/g, " ");
  const patterns: [RegExp, (m: RegExpMatchArray) => [number, number, number | null]][] = [
    // until December 15(th)(, 2026)
    [new RegExp(String.raw`${CUE}\s*${WEEKDAY}(${M})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b`), (m) => [MONTHS[m[1]], Number(m[2]), m[3] ? Number(m[3]) : null]],
    // until 15(th) December(, 2026)
    [new RegExp(String.raw`${CUE}\s*${WEEKDAY}(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${M})\.?(?:,?\s+(\d{4}))?\b`), (m) => [MONTHS[m[2]], Number(m[1]), m[3] ? Number(m[3]) : null]],
    // until 12/15(/2026): month first, the usual US form in English auto-replies
    [new RegExp(String.raw`${CUE}\s*${WEEKDAY}(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?\b`), (m) => [Number(m[1]) - 1, Number(m[2]), m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : null]],
  ];
  for (const [re, read] of patterns) {
    const m = t.match(re);
    if (!m) continue;
    const [month, day, year] = read(m);
    if (!(month >= 0 && month <= 11 && day >= 1 && day <= 31)) continue;
    const from = new Date(Date.UTC(receivedAt.getUTCFullYear(), receivedAt.getUTCMonth(), receivedAt.getUTCDate()));
    let d = new Date(Date.UTC(year ?? from.getUTCFullYear(), month, day));
    if (d.getUTCMonth() !== month) continue; // 31 February
    if (year === null && d < from) d = new Date(Date.UTC(from.getUTCFullYear() + 1, month, day));
    const days = (d.getTime() - from.getTime()) / 86_400_000;
    if (days < 0 || days > 120) continue;
    return d;
  }
  return null;
}
