import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Independent, deterministic verification of AI-reported facts: Atlas itself fetches the cited page and
 * checks that the email address / name actually appears there. Results are stored per claim.
 */

export type VerificationResult = { status: "verified" | "partially_verified" | "unverified"; detail: string };

const cache = new Map<string, { at: number; text: string | null; error?: string }>();

export function isPrivateAddress(ip: string) {
  const v = ip.toLowerCase().replace(/^::ffff:/, ""); // IPv4-mapped IPv6
  return /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|192\.0\.0\.|198\.1[89]\.|22[4-9]\.|2[3-5]\d\.)/.test(v)
    || v === "::" || v === "::1" || /^(fc|fd|fe[89ab])/.test(v);
}

/** Throws unless every address the host resolves to is public. */
async function assertPublicHost(u: URL) {
  if (!/^https?:$/.test(u.protocol)) throw new Error("unsupported protocol");
  if (u.username || u.password) throw new Error("credentials in URL not allowed");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) throw new Error("private address blocked");
  const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (!addrs.length || addrs.some(isPrivateAddress)) throw new Error("private address blocked");
}

/** SSRF-safe fetch of public http(s) pages only, text up to 2 MB. Every redirect hop is re-validated. */
export async function fetchPublicPage(url: string, timeoutMs = 12_000): Promise<{ text: string | null; error?: string }> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
  let res: { text: string | null; error?: string };
  try {
    let u = new URL(url);
    const signal = AbortSignal.timeout(timeoutMs);
    let r: Response | null = null;
    for (let hop = 0; hop <= 5; hop++) {
      await assertPublicHost(u);
      r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0 (compatible; AtlasResearchVerifier/1.0)", Accept: "text/html,application/xhtml+xml,text/plain,application/pdf;q=0.5" }, redirect: "manual", signal });
      if (r.status < 300 || r.status >= 400) break;
      const loc = r.headers.get("location");
      if (!loc) break;
      if (hop === 5) throw new Error("too many redirects");
      u = new URL(loc, u);
    }
    if (!r || !r.ok) throw new Error(`HTTP ${r?.status ?? "?"}`);
    const type = r.headers.get("content-type") ?? "";
    if (!/text|html|xml|json/.test(type)) throw new Error(`non-text content (${type.split(";")[0]})`);
    const buf = Buffer.from(await r.arrayBuffer()).subarray(0, 2_000_000);
    res = { text: buf.toString("utf8") };
  } catch (e) {
    res = { text: null, error: (e as Error).message };
  }
  cache.set(url, { at: Date.now(), ...res });
  return res;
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

export async function verifyEmailOnPage(email: string, url: string | null): Promise<VerificationResult> {
  if (!url) return { status: "unverified", detail: "No source URL provided for the email address." };
  const p = await fetchPublicPage(url);
  if (!p.text) return { status: "partially_verified", detail: `Could not fetch source (${p.error}); verify manually.` };
  return pageContainsEmail(p.text, email)
    ? { status: "verified", detail: `Address found on ${new URL(url).hostname}.` }
    : { status: "unverified", detail: "Address NOT found on the cited page." };
}

export async function verifyNameOnPage(fullName: string, url: string): Promise<VerificationResult> {
  const p = await fetchPublicPage(url);
  if (!p.text) return { status: "partially_verified", detail: `Could not fetch (${p.error}).` };
  const last = fullName.trim().split(/\s+/).pop()!.toLowerCase();
  return p.text.toLowerCase().includes(last) ? { status: "verified", detail: "Name appears on the page." } : { status: "unverified", detail: "Name not found on the page." };
}
