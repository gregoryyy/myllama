// SearXNG as a configurable module: schema for the `search.searxng` config block, a query builder
// that applies it, and a health check that explains the common setup mistakes.
import { z } from "zod";
import type { SearchResult } from "./index.ts";

export const SearxngConfig = z.object({
  enabled: z.boolean().default(true),
  /** base URL of the instance, e.g. http://127.0.0.1:8888 */
  url: z.string().url(),
  /** restrict to these engines (SearXNG engine names), e.g. ["duckduckgo", "wikipedia", "brave"] */
  engines: z.array(z.string()).optional(),
  /** SearXNG categories, e.g. ["general"], ["science"], ["it"], ["news"] */
  categories: z.array(z.string()).default(["general"]),
  /** language code or "auto" */
  language: z.string().default("auto"),
  /** 0 off, 1 moderate, 2 strict */
  safesearch: z.union([z.literal(0), z.literal(1), z.literal(2)]).default(0),
  timeRange: z.enum(["day", "month", "year"]).optional(),
  maxResults: z.number().int().min(1).max(50).default(8),
  timeoutMs: z.number().int().min(1000).max(60_000).default(10_000),
  /** drop results from these hosts (and their subdomains) */
  blockedDomains: z.array(z.string()).default([]),
});
export type SearxngConfig = z.infer<typeof SearxngConfig>;

/** Validate a raw `search.searxng` block (e.g. from config.yaml); throws with readable messages. */
export function parseSearxngConfig(raw: unknown): SearxngConfig {
  const r = SearxngConfig.safeParse(raw);
  if (!r.success) throw new Error(`search.searxng: ${r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  return r.data;
}

export function searxngUrl(cfg: SearxngConfig, query: string, page = 1): string {
  const p = new URLSearchParams({ q: query, format: "json", pageno: String(page), safesearch: String(cfg.safesearch) });
  if (cfg.categories.length) p.set("categories", cfg.categories.join(","));
  if (cfg.engines?.length) p.set("engines", cfg.engines.join(","));
  if (cfg.language && cfg.language !== "auto") p.set("language", cfg.language);
  if (cfg.timeRange) p.set("time_range", cfg.timeRange);
  return `${cfg.url.replace(/\/+$/, "")}/search?${p}`;
}

/**
 * Drop results that can't serve as a citation: non-http(s) links, engine redirect stubs without a
 * real host (some engines return `http:///go/v1/…`), and blocked domains.
 */
function blocked(url: string, domains: string[]): boolean {
  if (!/^https?:\/\/[^/]/i.test(url)) return true;
  try {
    const u = new URL(url);
    const host = u.hostname;
    if (!host.includes(".") && !/^\[?[0-9a-f:.]+\]?$/i.test(host)) return true;
    return domains.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return true;
  }
}

interface SearxngResponse {
  results: Array<{ title: string; url: string; content?: string; engine?: string; engines?: string[] }>;
  unresponsive_engines?: Array<[string, string]>;
}

export async function searxngSearch(
  cfg: SearxngConfig,
  query: string,
  opts: { fetch?: typeof fetch; signal?: AbortSignal; limit?: number } = {},
): Promise<SearchResult[]> {
  if (!cfg.enabled) throw new Error("SearXNG is disabled in config");
  const res = await (opts.fetch ?? fetch)(searxngUrl(cfg, query), {
    headers: { accept: "application/json" },
    signal: opts.signal ?? AbortSignal.timeout(cfg.timeoutMs),
  });
  if (res.status === 403) throw new Error("SearXNG refused JSON output: add `json` to search.formats in its settings.yml");
  if (res.status === 429) throw new Error("SearXNG rate limiter blocked the request: set server.limiter: false for a private instance");
  if (!res.ok) throw new Error(`SearXNG: HTTP ${res.status}`);
  const data = (await res.json()) as SearxngResponse;
  const seen = new Set<string>();
  const out: SearchResult[] = [];
  for (const r of data.results) {
    if (seen.has(r.url) || blocked(r.url, cfg.blockedDomains)) continue;
    seen.add(r.url);
    out.push({ title: r.title, url: r.url, snippet: r.content ?? "" });
    if (out.length >= (opts.limit ?? cfg.maxResults)) break;
  }
  return out;
}

export interface SearxngHealth {
  ok: boolean;
  message: string;
  resultCount?: number;
  unresponsiveEngines?: string[];
}

/** For the Settings "Test" button. */
export async function checkSearxng(cfg: SearxngConfig, fetchImpl: typeof fetch = fetch): Promise<SearxngHealth> {
  try {
    const res = await fetchImpl(searxngUrl(cfg, "test"), { signal: AbortSignal.timeout(cfg.timeoutMs) });
    if (res.status === 403) return { ok: false, message: "Reachable, but JSON output is off: add `json` to search.formats in settings.yml." };
    if (res.status === 429) return { ok: false, message: "Reachable, but its rate limiter blocks requests: set server.limiter: false." };
    if (!res.ok) return { ok: false, message: `HTTP ${res.status}` };
    const data = (await res.json()) as SearxngResponse;
    const unresponsive = (data.unresponsive_engines ?? []).map(([e, why]) => `${e} (${why})`);
    return {
      ok: data.results.length > 0,
      message: data.results.length ? `OK: ${data.results.length} results` : "Reachable, but no results (all engines failing?)",
      resultCount: data.results.length,
      unresponsiveEngines: unresponsive,
    };
  } catch (err) {
    return { ok: false, message: `Cannot reach ${cfg.url}: ${(err as Error).message}. Is the container running?` };
  }
}
