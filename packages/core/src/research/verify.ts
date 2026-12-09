import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { normalizeName, normalizeOrg } from "../domain/normalize";
import { support } from "../domain/quality";
import { defaultSearchProviders, scrubQuery } from "./search";

/**
 * Independent, deterministic verification of AI-reported facts. Atlas fetches the cited pages itself and checks
 * that the person, their affiliation, their email address and their papers actually appear there. The model's
 * own claims are never taken as verification.
 */

export type VerificationResult = { status: "verified" | "partially_verified" | "unverified"; detail: string; /** the page could not be loaded; worth retrying later */ unreachable?: boolean; /** publications: whether the summary's content is on the cited page */ summarySupported?: boolean; /** people: which of the claimed interests appear on the profile page */ interestsOnPage?: string[]; /** publications: the title is on the page and so is the person, but not as its author (likely their lab's work) */ labOnly?: boolean };

const MAX_BYTES = 2_000_000;
const CACHE_MAX = 200;
const CACHE_TTL = 10 * 60_000;
const cache = new Map<string, { at: number; text: string | null; error?: string }>();

export function isPrivateAddress(ip: string) {
  const v = ip.toLowerCase().replace(/^::ffff:/, ""); // IPv4-mapped IPv6
  return /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|192\.0\.0\.|198\.1[89]\.|22[4-9]\.|2[3-5]\d\.)/.test(v)
    || v === "::" || v === "::1" || /^(fc|fd|fe[89ab])/.test(v) || /^64:ff9b:/.test(v);
}

function assertPublicUrl(u: URL) {
  if (!/^https?:$/.test(u.protocol)) throw new Error("unsupported protocol");
  if (u.username || u.password) throw new Error("credentials in URL not allowed");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^localhost$|\.localhost$|\.local$|\.internal$|\.home\.arpa$/i.test(host)) throw new Error("private address blocked");
  if (isIP(host) && isPrivateAddress(host)) throw new Error("private address blocked");
}

/**
 * DNS lookup used for the actual socket connection. Every resolved address is checked, and the socket connects
 * to exactly the address that was checked, so DNS rebinding between "check" and "connect" is impossible.
 */
export function safeLookup(hostname: string, options: object, cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void) {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, "");
    const list = addresses as LookupAddress[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) {
      return cb(Object.assign(new Error("private address blocked"), { code: "EPRIVATE" }), "");
    }
    if ((options as { all?: boolean }).all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

function proxyConfigured() {
  return !!(process.env.HTTPS_PROXY || process.env.https_proxy);
}

type Fetched = { status: number; location: string | null; type: string; body: Buffer };

/** Reads at most MAX_BYTES and then stops the download. */
async function readBounded(chunks: AsyncIterable<Uint8Array>, onLimit: () => void) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of chunks) {
    const b = Buffer.from(c);
    parts.push(b.subarray(0, Math.max(0, MAX_BYTES - size)));
    size += b.length;
    if (size >= MAX_BYTES) { onLimit(); break; }
  }
  return Buffer.concat(parts);
}

const HEADERS = { "User-Agent": "Mozilla/5.0 (compatible; AtlasResearchVerifier/1.0)", Accept: "text/html,application/xhtml+xml,text/plain,application/xml;q=0.9" };

/** Direct connection with the address pinned by safeLookup. Used on a normal machine (no proxy). */
function fetchPinned(u: URL, signal: AbortSignal): Promise<Fetched> {
  return new Promise((resolve, reject) => {
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(u, { method: "GET", headers: HEADERS, lookup: safeLookup as never, signal }, (res: IncomingMessage) => {
      const status = res.statusCode ?? 0;
      const type = String(res.headers["content-type"] ?? "");
      if (status >= 300 && status < 400) { res.resume(); return resolve({ status, location: res.headers.location ?? null, type, body: Buffer.alloc(0) }); }
      if (!/text|html|xml|json/.test(type)) { res.destroy(); return resolve({ status, location: null, type, body: Buffer.alloc(0) }); }
      readBounded(res, () => res.destroy()).then((body) => resolve({ status, location: null, type, body }), reject);
    });
    req.on("error", reject);
    req.end();
  });
}

/**
 * Through an explicitly configured egress proxy (e.g. a sandbox whose only network path is a proxy). The proxy
 * resolves DNS, so the address can't be pinned here; the URL is still checked and the body still bounded.
 */
async function fetchViaProxy(u: URL, signal: AbortSignal): Promise<Fetched> {
  const r = await fetch(u, { headers: HEADERS, redirect: "manual", signal });
  const type = r.headers.get("content-type") ?? "";
  if (r.status >= 300 && r.status < 400) return { status: r.status, location: r.headers.get("location"), type, body: Buffer.alloc(0) };
  if (!r.body || !/text|html|xml|json/.test(type)) { await r.body?.cancel(); return { status: r.status, location: null, type, body: Buffer.alloc(0) }; }
  const reader = r.body as unknown as AsyncIterable<Uint8Array>;
  return { status: r.status, location: null, type, body: await readBounded(reader, () => void r.body?.cancel().catch(() => {})) };
}

function remember(url: string, v: { text: string | null; error?: string }) {
  cache.delete(url);
  cache.set(url, { at: Date.now(), ...v });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return v;
}

/** SSRF-safe fetch of public http(s) pages only, text up to 2 MB. Every redirect hop is re-validated. */
export async function fetchPublicPage(url: string, timeoutMs = 12_000): Promise<{ text: string | null; error?: string }> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit;
  try {
    let u = new URL(url);
    const signal = AbortSignal.timeout(timeoutMs);
    const get = proxyConfigured() ? fetchViaProxy : fetchPinned;
    for (let hop = 0; hop <= 5; hop++) {
      assertPublicUrl(u);
      const r = await get(u, signal);
      if (r.status >= 300 && r.status < 400 && r.location) {
        if (hop === 5) throw new Error("too many redirects");
        u = new URL(r.location, u);
        continue;
      }
      if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
      if (!/text|html|xml|json/.test(r.type)) throw new Error(`non-text content (${r.type.split(";")[0]})`);
      return remember(url, { text: r.body.toString("utf8") });
    }
    throw new Error("too many redirects");
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { cause?: { code?: string; message?: string } };
    const raw = err.cause?.message ?? err.message;
    // Through an egress proxy, a refused host surfaces as a bare "Request was cancelled"; say what actually happened.
    const msg = err.code === "EPRIVATE" || err.cause?.code === "EPRIVATE" ? "private address blocked"
      : proxyConfigured() && /request was cancel/i.test(raw) ? `this computer's network proxy did not allow ${new URL(url).hostname}`
      : raw;
    return remember(url, { text: null, error: msg });
  }
}

/** Visible text of an HTML page, lowercased, accents removed, whitespace collapsed. */
export function pageText(html: string) {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/** Recognise common obfuscations: "name [at] dept [dot] edu", HTML entities, mailto. */
export function pageContainsEmail(html: string, email: string) {
  const e = email.toLowerCase();
  const [local, domain] = e.split("@");
  const decoded = html
    .toLowerCase()
    .replace(/&#64;|&#x40;|&commat;/g, "@")
    .replace(/&#46;|&#x2e;|&period;/g, ".");
  if (decoded.includes(e)) return true; // includes mailto: attributes
  const text = decoded.replace(/<[^>]+>/g, " ");
  const at = String.raw`\s*(?:@|\[at\]|\(at\)|\{at\}|\sat\s)\s*`;
  const dot = String.raw`\s*(?:\.|\[dot\]|\(dot\)|\{dot\}|\sdot\s)\s*`;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(esc(local) + at + domain.split(".").map(esc).join(dot), "i");
  return re.test(text);
}

/** "jane q. doe" → first "jane", last "doe". Initials and honorifics are ignored. */
function nameParts(fullName: string) {
  const tokens = normalizeName(fullName).split(/[\s-]+/).filter((t) => t.length > 1);
  return { first: tokens[0] ?? "", last: tokens[tokens.length - 1] ?? "" };
}

/** Full name match: first and last name both present, close together, in either order ("Doe, Jane"). */
export function textMentionsPerson(text: string, fullName: string) {
  const { first, last } = nameParts(fullName);
  if (!first || !last || first === last) return { full: false, lastOnly: !!last && new RegExp(`\\b${last}\\b`).test(text) };
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const near = new RegExp(`\\b${esc(first)}\\b.{0,40}?\\b${esc(last)}\\b|\\b${esc(last)}\\b,?.{0,5}?\\b${esc(first)}\\b`);
  return { full: near.test(text), lastOnly: new RegExp(`\\b${esc(last)}\\b`).test(text) };
}

/** Registrable-ish domain ("cc.gatech.edu" → "gatech.edu"). Good enough for .edu/.com/.org and ac.uk style. */
export function baseDomain(host: string) {
  const parts = host.toLowerCase().replace(/^www\./, "").split(".");
  const n = /^(ac|co|edu|gov|org)$/.test(parts[parts.length - 2] ?? "") && parts.length > 2 ? 3 : 2;
  return parts.slice(-n).join(".");
}

function mentionsOrg(text: string, org: string) {
  const n = normalizeOrg(org);
  if (n && text.includes(n)) return true;
  const raw = org.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  return raw.length > 2 && text.includes(raw);
}

/**
 * Person verification: the cited profile page must show the full name AND the affiliation (named on the page,
 * or the page is on the same institutional domain as the person's published email).
 */
export async function verifyPerson(c: { fullName: string; organization: string; profileUrl: string; email?: string | null; interests?: string[] }): Promise<VerificationResult> {
  const p = await fetchPublicPage(c.profileUrl);
  if (!p.text) return { status: "unverified", detail: `Could not open the profile page (${p.error}).`, unreachable: true };
  const text = pageText(p.text);
  const name = textMentionsPerson(text, c.fullName);
  const host = baseDomain(new URL(c.profileUrl).hostname);
  const affiliation = mentionsOrg(text, c.organization) || (!!c.email && baseDomain(c.email.split("@")[1] ?? "") === host);
  // What the model says they work on is a claim like any other: keep only the interests whose words are on their own page.
  const interestsOnPage = c.interests?.filter((i) => support(i, [text]) >= 0.5);
  if (name.full && affiliation) return { status: "verified", detail: `Name and affiliation found on ${new URL(c.profileUrl).hostname}.`, interestsOnPage };
  if (name.full) return { status: "partially_verified", detail: `Name found on ${host}, but the affiliation “${c.organization}” was not confirmed.` };
  if (name.lastOnly) return { status: "partially_verified", detail: "Only the last name appears on the page." };
  return { status: "unverified", detail: "Name not found on the cited page." };
}

/** Email verification: the address must be published on the cited page (or on the profile page). */
/**
 * The one address written on a page that is plainly this person's: its part before the @ holds their first or last name.
 * Two different such addresses, or none, give null: Atlas never guesses between addresses or builds one from a name.
 */
export function emailOnPageFor(html: string, fullName: string): string | null {
  const raw = html.toLowerCase().replace(/&#64;|&#x40;|&commat;/g, "@").replace(/&#46;|&#x2e;|&period;/g, ".");
  // Tags are scanned too (mailto: links), then the visible text with its obfuscations undone.
  const text = raw.replace(/mailto:/g, " ") + " " + raw.replace(/<[^>]+>/g, " ")
    .replace(/\s*(?:\[at\]|\(at\)|\{at\})\s*/g, "@").replace(/\s*(?:\[dot\]|\(dot\)|\{dot\})\s*/g, ".");
  const names = fullName.toLowerCase().normalize("NFD").replace(/[^a-z\s-]/g, "").split(/[\s-]+/).filter((w) => w.length >= 3 && !["dr", "prof", "professor", "iii"].includes(w));
  const mine = new Set((text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []).map((e) => e.replace(/\.$/, "")).filter((e) => names.some((n) => e.split("@")[0].includes(n))));
  return mine.size === 1 ? [...mine][0] : null;
}

/** Pages opened from the one contact search. */
const CONTACT_PAGES = 4;
/**
 * Finds the person's published address when the model reported none: first on their own page, then (only if Atlas has its
 * own web search) on the first results of one search for them. A search result counts only if the page names the person
 * in full. The caller still verifies the address on the returned page.
 */
export async function findEmailOnPage(fullName: string, profileUrl: string, organization = ""): Promise<{ email: string; url: string } | null> {
  const own = await fetchPublicPage(profileUrl);
  const first = own.text ? emailOnPageFor(own.text, fullName) : null;
  if (first) return { email: first, url: profileUrl };
  const web = defaultSearchProviders().find((p) => p.id === "brave");
  if (!web) return null;
  const hits = await web.search(scrubQuery(`${fullName} ${organization} email contact`), { limit: CONTACT_PAGES }).catch(() => []);
  for (const h of hits.slice(0, CONTACT_PAGES)) {
    const p = await fetchPublicPage(h.url);
    if (!p.text || !p.text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").toLowerCase().includes(fullName.toLowerCase())) continue;
    const e = emailOnPageFor(p.text, fullName);
    if (e) return { email: e, url: h.url };
  }
  return null;
}

export async function verifyEmailOnPage(email: string, url: string | null, profileUrl?: string | null): Promise<VerificationResult> {
  const urls = [...new Set([url, profileUrl].filter(Boolean) as string[])];
  if (!urls.length) return { status: "unverified", detail: "No source URL provided for the email address." };
  const errors: string[] = [];
  for (const u of urls) {
    const p = await fetchPublicPage(u);
    if (!p.text) { errors.push(String(p.error)); continue; }
    if (pageContainsEmail(p.text, email)) return { status: "verified", detail: `Address found on ${new URL(u).hostname}.` };
  }
  return errors.length === urls.length
    ? { status: "unverified", detail: `Could not open the source (${errors[0]}); not verified.` }
    : { status: "unverified", detail: "Address NOT found on the cited page." };
}

/** Publication verification: the cited page must show the paper's title and the person's last name. */
/** How far around a title its author line is looked for, in characters of page text. */
const AUTHOR_BEFORE = 300;
const AUTHOR_AFTER = 600;

export async function verifyPublication(p: { title: string; url: string; summary?: string }, authorName: string): Promise<VerificationResult> {
  const page = await fetchPublicPage(p.url);
  if (!page.text) return { status: "unverified", detail: `Could not open (${page.error}).` };
  const text = pageText(page.text);
  const title = pageText(p.title).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const flat = text.replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ");
  const head = title.split(" ").slice(0, 8).join(" ");
  const at = head ? flat.indexOf(head) : -1;
  if (at < 0) return { status: "unverified", detail: "Title not found on the cited page." };
  // B05: their name must be with this title (the author line sits right around it), not just somewhere on the page. A lab's
  // publication list names the lab's head in its heading over papers by others in the lab.
  const near = textMentionsPerson(flat.slice(Math.max(0, at - AUTHOR_BEFORE), at + title.length + AUTHOR_AFTER), authorName);
  if (near.full || near.lastOnly) {
    // The title being real says nothing about the model's summary of the paper: most of its content words must be on the page too.
    const summarySupported = p.summary ? support(p.summary, [flat]) >= 0.6 : undefined;
    return { status: "verified", detail: `Title and author found together on ${new URL(p.url).hostname}${summarySupported === false ? "; the summary could not be confirmed there" : ""}.`, summarySupported };
  }
  const anywhere = textMentionsPerson(flat, authorName);
  if (anywhere.full || anywhere.lastOnly) {
    return { status: "partially_verified", labOnly: true, detail: "Title found, and their name is on the page, but not with this title: it may be their lab's work rather than their own." };
  }
  return { status: "partially_verified", detail: "Title found, author not confirmed." };
}

/**
 * Result verification (Research / Opportunities projects): the cited page must load and contain the quoted
 * evidence (its first words, normalized) or the result's title. The model's own claim never counts.
 */
export async function verifyFinding(f: { url: string; title: string; evidence: string }): Promise<VerificationResult> {
  const page = await fetchPublicPage(f.url);
  if (!page.text) return { status: "unverified", detail: `Could not open the source (${page.error}).`, unreachable: true };
  return findingOnPage(page.text, f);
}

/** The page-matching part of verifyFinding: quote first, then title. */
export function findingOnPage(html: string, f: { url: string; title: string; evidence: string }): VerificationResult {
  const flat = (t: string) => pageText(t).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const text = flat(html);
  const head = (t: string, n: number) => flat(t).split(" ").slice(0, n).join(" ");
  const quote = head(f.evidence, 12);
  const title = head(f.title, 8);
  const quoteFound = quote.split(" ").length >= 4 && text.includes(quote);
  const titleFound = title.split(" ").length >= 2 && text.includes(title);
  const host = new URL(f.url).hostname;
  if (quoteFound) return { status: "verified", detail: `Quoted evidence found on ${host}.` };
  if (titleFound) return { status: "partially_verified", detail: `Title found on ${host}, quote not found.` };
  return { status: "unverified", detail: `Neither the quote nor the title was found on ${host}.` };
}

/** Kept for callers that only need a name check. */
/** Test helpers. */
export function clearPageCache() {
  cache.clear();
}
export function pageCacheSize() {
  return cache.size;
}
