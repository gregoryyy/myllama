// Web search providers and selection (DESIGN.md §5.2). Free, key-less providers are preferred.
import { parseSearxngConfig, searxngSearch, type SearxngConfig } from "./searxng.ts";
export * from "./searxng.ts";

function searxngConfigOf(s: SearchSettings): SearxngConfig | null {
  if (s.searxng) return s.searxng.enabled ? s.searxng : null;
  return s.searxngUrl ? parseSearxngConfig({ url: s.searxngUrl }) : null;
}

export type Cost = "free" | "free-self-hosted" | "free-tier";

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchProviderInfo {
  id: SearchProviderId;
  name: string;
  cost: Cost;
  needsKey: boolean;
  /** needs a base URL (self-hosted) */
  needsUrl: boolean;
  description: string;
}

export type SearchProviderId = "duckduckgo" | "searxng" | "wikipedia" | "brave" | "tavily";

export interface SearchSettings {
  /** explicit choice; "auto" picks the best available */
  provider?: SearchProviderId | "auto";
  /** full SearXNG module config (see searxng.ts); takes precedence over searxngUrl */
  searxng?: SearxngConfig;
  /** shorthand: just the instance URL, defaults for everything else */
  searxngUrl?: string;
  keys?: Partial<Record<"brave" | "tavily", string | undefined>>;
}

/** Ordered by preference: free without key first, then self-hosted, then free tiers that need a key. */
export const SEARCH_PROVIDERS: readonly SearchProviderInfo[] = [
  {
    id: "searxng",
    name: "SearXNG",
    cost: "free-self-hosted",
    needsKey: false,
    needsUrl: true,
    description: "Self-hosted meta-search (e.g. Docker). Free, private, no key. JSON format must be enabled.",
  },
  {
    id: "duckduckgo",
    name: "DuckDuckGo",
    cost: "free",
    needsKey: false,
    needsUrl: false,
    description: "Free, no key. Best effort: DuckDuckGo may answer scripted requests with a bot check.",
  },
  {
    id: "wikipedia",
    name: "Wikipedia",
    cost: "free",
    needsKey: false,
    needsUrl: false,
    description: "Free, no key. Encyclopedia articles only, not general web.",
  },
  {
    id: "brave",
    name: "Brave Search API",
    cost: "free-tier",
    needsKey: true,
    needsUrl: false,
    description: "Good general web results. Free tier with an API key.",
  },
  {
    id: "tavily",
    name: "Tavily",
    cost: "free-tier",
    needsKey: true,
    needsUrl: false,
    description: "Search API built for LLMs. Free tier with an API key.",
  },
];

export interface Availability {
  info: SearchProviderInfo;
  available: boolean;
  reason?: string;
}

/** Every provider with whether it can be used under these settings. */
export function listSearchProviders(settings: SearchSettings = {}): Availability[] {
  return SEARCH_PROVIDERS.map((info) => {
    if (info.needsUrl && !searxngConfigOf(settings)) return { info, available: false, reason: "no SearXNG URL configured" };
    if (info.needsKey && !settings.keys?.[info.id as "brave" | "tavily"]) return { info, available: false, reason: "no API key" };
    return { info, available: true };
  });
}

/**
 * Pick the provider to use. An explicit, available choice wins; otherwise the first available in
 * preference order (free → self-hosted → free tier). Wikipedia is skipped in auto mode because it
 * isn't general web search, unless nothing else is available.
 */
export function selectSearchProvider(settings: SearchSettings = {}): SearchProviderInfo {
  return searchCandidates(settings)[0]!;
}

/**
 * Providers to try, in order. An explicit choice gives just that one. Auto mode: SearXNG (if set up),
 * then key-based free tiers (if a key is set), then DuckDuckGo (best effort: it may answer scripted
 * requests with a bot check), then Wikipedia as the last resort.
 */
export function searchCandidates(settings: SearchSettings = {}): SearchProviderInfo[] {
  const list = listSearchProviders(settings);
  if (settings.provider && settings.provider !== "auto") {
    const chosen = list.find((a) => a.info.id === settings.provider);
    if (!chosen) throw new Error(`unknown search provider "${settings.provider}"`);
    if (!chosen.available) throw new Error(`${chosen.info.name} is not usable: ${chosen.reason}`);
    return [chosen.info];
  }
  const order: SearchProviderId[] = ["searxng", "brave", "tavily", "duckduckgo", "wikipedia"];
  return order.map((id) => list.find((a) => a.info.id === id)!).filter((a) => a.available).map((a) => a.info);
}

// ---------- implementations ----------

type Fetch = typeof fetch;

const strip = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

async function json<T>(res: Response, name: string): Promise<T> {
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** DuckDuckGo result links are redirects (`//duckduckgo.com/l/?uddg=<url>`); unwrap them. */
function unwrapDdg(href: string): string {
  try {
    const u = new URL(href, "https://duckduckgo.com");
    return u.searchParams.get("uddg") ?? u.toString();
  } catch {
    return href;
  }
}

export function parseDuckDuckGoHtml(html: string, limit: number): SearchResult[] {
  const out: SearchResult[] = [];
  const re = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  for (const m of html.matchAll(re)) {
    const url = unwrapDdg(m[1]!.replace(/&amp;/g, "&"));
    if (url.includes("duckduckgo.com/y.js")) continue; // ads
    out.push({ url, title: strip(m[2]!), snippet: strip(m[3]!) });
    if (out.length >= limit) break;
  }
  return out;
}

export interface SearchOptions {
  limit?: number;
  fetch?: Fetch;
  signal?: AbortSignal;
}

/** Search with the selected provider; in auto mode, fall back to the next one on failure. */
export async function webSearch(
  query: string,
  settings: SearchSettings = {},
  opts: SearchOptions = {},
): Promise<{ provider: SearchProviderId; results: SearchResult[]; errors: string[] }> {
  const errors: string[] = [];
  for (const provider of searchCandidates(settings)) {
    try {
      return { provider: provider.id, results: await runProvider(provider, query, settings, opts), errors };
    } catch (err) {
      errors.push(`${provider.name}: ${(err as Error).message}`);
    }
  }
  throw new Error(`web search failed. ${errors.join("; ")}`);
}

async function runProvider(
  provider: SearchProviderInfo,
  query: string,
  settings: SearchSettings,
  opts: SearchOptions,
): Promise<SearchResult[]> {
  const f = opts.fetch ?? fetch;
  const limit = opts.limit ?? 8;
  const signal = opts.signal ?? AbortSignal.timeout(15_000);
  const q = encodeURIComponent(query);
  let results: SearchResult[];

  switch (provider.id) {
    case "duckduckgo": {
      const res = await f(`https://html.duckduckgo.com/html/?q=${q}`, {
        headers: { "user-agent": "Mozilla/5.0 (myllama)" },
        signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      if (/anomaly|challenge-form/i.test(html) && !html.includes("result__a")) {
        throw new Error("blocked by DuckDuckGo's bot check");
      }
      results = parseDuckDuckGoHtml(html, limit);
      break;
    }
    case "searxng": {
      results = await searxngSearch(searxngConfigOf(settings)!, query, { fetch: f, signal: opts.signal, limit });
      break;
    }
    case "wikipedia": {
      const data = await json<{ query?: { search: Array<{ title: string; snippet: string }> } }>(
        await f(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=${limit}&srsearch=${q}`, {
          signal,
        }),
        "Wikipedia",
      );
      results = (data.query?.search ?? []).map((r) => ({
        title: r.title,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
        snippet: strip(r.snippet),
      }));
      break;
    }
    case "brave": {
      const data = await json<{ web?: { results: Array<{ title: string; url: string; description?: string }> } }>(
        await f(`https://api.search.brave.com/res/v1/web/search?q=${q}&count=${limit}`, {
          headers: { accept: "application/json", "x-subscription-token": settings.keys!.brave! },
          signal,
        }),
        "Brave",
      );
      results = (data.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: strip(r.description ?? "") }));
      break;
    }
    case "tavily": {
      const data = await json<{ results: Array<{ title: string; url: string; content?: string }> }>(
        await f("https://api.tavily.com/search", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${settings.keys!.tavily!}` },
          body: JSON.stringify({ query, max_results: limit }),
          signal,
        }),
        "Tavily",
      );
      results = data.results.map((r) => ({ title: r.title, url: r.url, snippet: r.content ?? "" }));
      break;
    }
  }
  return results;
}
