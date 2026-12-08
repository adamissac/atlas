import { config } from "../config";
import { redact } from "../security/crypto";

/**
 * Web search for research, kept SEPARATE from any model: Atlas runs the searches itself and hands the results to the
 * model as data. The academic sources are official public APIs that need no key (OpenAlex: CC0 data; Crossref: public
 * pool). A general-web source (Brave Search API) is only ever called with a key the owner set.
 * Docs checked 2026-12-08: https://help.openalex.org/api-reference/authentication ,
 * https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/ ,
 * https://api-dashboard.search.brave.com/app/documentation/web-search/get-started
 */
export interface SearchResult { title: string; url: string; snippet: string; source: string; publishedAt?: string }
export interface SearchProvider {
  readonly id: string;
  search(query: string, o: { limit: number; signal?: AbortSignal }): Promise<SearchResult[]>;
}
export class SearchError extends Error {
  constructor(message: string, public retryAfterSeconds?: number) { super(message); }
}

export const SEARCH_TIMEOUT_MS = 12_000;
/** A 429 that asks for a longer wait than this fails the search instead of holding the step. */
export const SEARCH_MAX_RETRY_WAIT_S = 5;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 100;
/** Says what the client is and nothing about who runs it. */
const USER_AGENT = "Atlas/2.0 research client";

const cache = new Map<string, { at: number; results: SearchResult[] }>();
const lastCall = new Map<string, number>();
export function clearSearchCache() { cache.clear(); lastCall.clear(); }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Email addresses and phone numbers never go out in a search query. */
export function scrubQuery(q: string) {
  return q.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, " ").replace(/\+?\d[\d\s().-]{6,}\d/g, " ").replace(/\s+/g, " ").trim().slice(0, 150);
}

/** One GET to a search API: timeout, at most one request per `gapMs` to that source, and one short wait on 429. */
async function getJson(source: string, url: string, headers: Record<string, string>, signal: AbortSignal | undefined, gapMs = 0): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const wait = (lastCall.get(source) ?? 0) + gapMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall.set(source, Date.now());
    let r: Response;
    try {
      r = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...headers }, signal: AbortSignal.any([AbortSignal.timeout(SEARCH_TIMEOUT_MS), ...(signal ? [signal] : [])]) });
    } catch (e) {
      throw new SearchError(`${source} did not answer (${redact((e as Error).message)})`);
    }
    if (r.status === 429) {
      const after = Number(r.headers.get("retry-after")) || 60;
      await r.body?.cancel();
      if (attempt === 0 && after <= SEARCH_MAX_RETRY_WAIT_S) { await sleep(after * 1000); continue; }
      throw new SearchError(`${source} is limiting requests right now`, after);
    }
    if (!r.ok) { await r.body?.cancel(); throw new SearchError(`${source} answered ${r.status}`); }
    return r.json();
  }
}

function provider(id: string, run: (query: string, limit: number, signal?: AbortSignal) => Promise<SearchResult[]>): SearchProvider {
  return {
    id,
    async search(query, { limit, signal }) {
      const key = `${id}|${limit}|${query.toLowerCase()}`;
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.results;
      const results = (await run(query, limit, signal)).filter((r) => r.title && /^https:\/\//.test(r.url)).slice(0, limit);
      cache.set(key, { at: Date.now(), results });
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
      return results;
    },
  };
}

const strip = (s: unknown) => String(s ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
/** First two and last two authors: the people who did the work and the people who lead the group. */
const ends = <T>(xs: T[]) => (xs.length <= 4 ? xs : [...xs.slice(0, 2), ...xs.slice(-2)]);

type OAWork = {
  id: string; doi?: string | null; title?: string | null; publication_year?: number | null; publication_date?: string | null;
  authorships?: { author?: { id?: string; display_name?: string }; institutions?: { display_name?: string }[] }[];
  primary_location?: { source?: { display_name?: string } | null } | null; abstract_inverted_index?: Record<string, number[]> | null;
};
function abstractOf(ix?: Record<string, number[]> | null) {
  if (!ix) return "";
  const words: string[] = [];
  for (const [w, at] of Object.entries(ix)) for (const i of at) if (i < 400) words[i] = w;
  return words.join(" ").replace(/\s+/g, " ").trim();
}
/** OpenAlex works search. Without a key it shares a small free daily allowance per IP address; a free key of the owner's raises it. */
export function openAlexProvider(apiKey = ""): SearchProvider {
  return provider("openalex", async (query, limit, signal) => {
    const url = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${limit}&select=id,doi,title,publication_year,publication_date,authorships,primary_location,abstract_inverted_index`;
    const body = (await getJson("OpenAlex", url, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, signal)) as { results?: OAWork[] };
    return (body.results ?? []).map((w) => {
      const api = (id?: string, kind = "works") => `https://api.openalex.org/${kind}/${String(id ?? "").split("/").pop()}`;
      // The author's record is a public page that names them and their institution, so a claim about them can be checked there.
      const authors = ends(w.authorships ?? []).filter((a) => a.author?.display_name)
        .map((a) => `${a.author!.display_name} (${a.institutions?.[0]?.display_name ?? "institution not listed"}; ${api(a.author!.id, "authors")})`);
      const abstract = abstractOf(w.abstract_inverted_index);
      return {
        title: strip(w.title), url: w.doi || api(w.id), source: "openalex", publishedAt: w.publication_date ?? undefined,
        snippet: [`Authors: ${authors.join(", ") || "not listed"}.`, [w.primary_location?.source?.display_name, w.publication_year].filter(Boolean).join(", "), abstract && `Abstract: ${abstract}`].filter(Boolean).join(" "),
      };
    });
  });
}

type CRWork = { DOI?: string; title?: string[]; author?: { given?: string; family?: string; affiliation?: { name?: string }[] }[]; issued?: { "date-parts"?: number[][] }; "container-title"?: string[]; abstract?: string };
/** Crossref works search, public pool (no key, no contact details): one request a second, one at a time. */
export function crossrefProvider(): SearchProvider {
  return provider("crossref", async (query, limit, signal) => {
    const url = `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=${limit}&select=DOI,title,author,issued,container-title,abstract`;
    const body = (await getJson("Crossref", url, {}, signal, 1100)) as { message?: { items?: CRWork[] } };
    return (body.message?.items ?? []).filter((w) => w.DOI).map((w) => {
      const year = w.issued?.["date-parts"]?.[0]?.[0];
      const authors = ends(w.author ?? []).map((a) => `${[a.given, a.family].filter(Boolean).join(" ")}${a.affiliation?.[0]?.name ? ` (${a.affiliation[0].name})` : ""}`).filter(Boolean);
      return {
        title: strip(w.title?.[0]), url: `https://doi.org/${w.DOI!.toLowerCase()}`, source: "crossref", publishedAt: year ? String(year) : undefined,
        snippet: [`Authors: ${authors.join(", ") || "not listed"}.`, [w["container-title"]?.[0], year].filter(Boolean).join(", "), w.abstract && `Abstract: ${strip(w.abstract)}`].filter(Boolean).join(" "),
      };
    });
  });
}

/** Brave Search API: the general web. Paid, so it exists only when the owner set a key. */
export function braveProvider(apiKey: string): SearchProvider {
  return provider("brave", async (query, limit, signal) => {
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${Math.min(limit, 20)}`;
    const body = (await getJson("Brave Search", url, { "X-Subscription-Token": apiKey }, signal, 1100)) as { web?: { results?: { title?: string; url?: string; description?: string; page_age?: string }[] } };
    return (body.web?.results ?? []).map((r) => ({ title: strip(r.title), url: String(r.url ?? ""), snippet: strip(r.description), source: "brave", publishedAt: r.page_age }));
  });
}

/**
 * The search services this installation may use. None unless the owner turned search on:
 * ATLAS_SEARCH_PROVIDER=academic (OpenAlex + Crossref, no key) or =brave (needs ATLAS_SEARCH_API_KEY; adds the general web).
 */
export function defaultSearchProviders(): SearchProvider[] {
  const academic = () => [openAlexProvider(config.openAlexApiKey), crossrefProvider()];
  if (config.searchProvider === "academic") return academic();
  if (config.searchProvider === "brave" && config.searchApiKey) return [braveProvider(config.searchApiKey), ...academic()];
  return [];
}
