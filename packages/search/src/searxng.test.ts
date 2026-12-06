import { describe, expect, it } from "vitest";
import { checkSearxng, parseSearxngConfig, searxngSearch, searxngUrl } from "./searxng.ts";
import { selectSearchProvider } from "./index.ts";

const fetchJson = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("SearXNG module", () => {
  it("applies defaults and validates", () => {
    const c = parseSearxngConfig({ url: "http://127.0.0.1:8888" });
    expect(c).toMatchObject({ enabled: true, categories: ["general"], safesearch: 0, maxResults: 8 });
    expect(() => parseSearxngConfig({ url: "not a url" })).toThrow(/search.searxng: url/);
  });

  it("builds the query from config", () => {
    const c = parseSearxngConfig({ url: "http://s/", engines: ["wikipedia", "brave"], language: "de", timeRange: "year", categories: ["science"] });
    const u = new URL(searxngUrl(c, "q"));
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      q: "q",
      format: "json",
      engines: "wikipedia,brave",
      language: "de",
      time_range: "year",
      categories: "science",
    });
  });

  it("dedupes, blocks domains and limits results", async () => {
    const c = parseSearxngConfig({ url: "http://s", blockedDomains: ["spam.com"], maxResults: 2 });
    const f = fetchJson({
      results: [
        { title: "a", url: "https://a.com" },
        { title: "a2", url: "https://a.com" },
        { title: "s", url: "https://x.spam.com/p" },
        { title: "stub", url: "http:///go/v1/ARy3CVN2" },
        { title: "ftp", url: "ftp://files.example.com/x" },
        { title: "b", url: "https://b.com" },
        { title: "c", url: "https://c.com" },
      ],
    });
    expect((await searxngSearch(c, "q", { fetch: f })).map((r) => r.title)).toEqual(["a", "b"]);
  });

  it("explains a disabled JSON format", async () => {
    const c = parseSearxngConfig({ url: "http://s" });
    await expect(searxngSearch(c, "q", { fetch: fetchJson({}, 403) })).rejects.toThrow(/search.formats/);
    expect((await checkSearxng(c, fetchJson({}, 403))).message).toMatch(/JSON output is off/);
  });

  it("a disabled module makes SearXNG unavailable in selection", () => {
    const c = parseSearxngConfig({ url: "http://s", enabled: false });
    expect(selectSearchProvider({ searxng: c }).id).not.toBe("searxng");
    expect(selectSearchProvider({ searxng: { ...c, enabled: true } }).id).toBe("searxng");
  });
});
