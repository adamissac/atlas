/** Normalization used for identity matching and duplicate prevention. */

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** A real day written YYYY-MM-DD ("2027-02-30" is not one). */
export function isCalendarDate(text: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const d = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

export function isValidEmail(email: string) {
  return EMAIL_RE.test(email.trim());
}

/**
 * Canonical form of an email for duplicate detection.
 * - lowercased, trimmed, angle brackets / display name removed
 * - gmail.com / googlemail.com: dots and +tags ignored (Gmail delivers them to the same inbox)
 * - other domains: +tags are NOT stripped (many institutions treat them as distinct)
 */
export function normalizeEmail(raw: string): string {
  let e = raw.trim();
  const angle = e.match(/<([^>]+)>/);
  if (angle) e = angle[1];
  e = e.replace(/^mailto:/i, "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 0) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1).replace(/\.$/, "");
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") {
    local = local.split("+")[0].replace(/\./g, "");
  }
  return `${local}@${domain}`;
}

const HONORIFICS = /\b(prof|professor|dr|mr|mrs|ms|mx|phd|ph\.d|md|jr|sr|ii|iii)\b\.?/g;

export function normalizeName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(HONORIFICS, " ")
    .replace(/[^a-z\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const ORG_ALIASES: Record<string, string> = {
  mit: "massachusetts institute of technology",
  cmu: "carnegie mellon university",
  "carnegie mellon": "carnegie mellon university",
  stanford: "stanford university",
  "georgia tech": "georgia institute of technology",
  gatech: "georgia institute of technology",
  "uc berkeley": "university of california berkeley",
  berkeley: "university of california berkeley",
  uiuc: "university of illinois urbana-champaign",
  "university of illinois at urbana-champaign": "university of illinois urbana-champaign",
  eth: "eth zurich",
  "eth zürich": "eth zurich",
  uw: "university of washington",
  ai2: "allen institute for ai",
};

export function normalizeOrg(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[,.]/g, " ")
    .replace(/\bthe\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return ORG_ALIASES[base] ?? base;
}

/** Domain of an email, used for organization-level outreach checks. */

/** Dedupe key for a source URL: https, host without www, no fragment or tracking parameters, no trailing slash. */
export function normalizeUrl(raw: string): string {
  const u = new URL(raw.trim());
  u.protocol = "https:";
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  u.hash = "";
  for (const k of Array.from(u.searchParams.keys())) if (/^(utm_|gclid$|fbclid$|ref$|source$)/i.test(k)) u.searchParams.delete(k);
  u.searchParams.sort();
  return u.toString().replace(/\/(?=$|\?)/, "");
}
