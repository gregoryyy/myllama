import { describe, expect, it } from "vitest";
import { listSearchProviders, parseDuckDuckGoHtml, selectSearchProvider, webSearch } from "./index.ts";

describe("selectSearchProvider", () => {
  it("defaults to a free, key-less provider", () => {
    expect(selectSearchProvider().id).toBe("duckduckgo");
  });
  it("prefers self-hosted SearXNG when configured", () => {
    expect(selectSearchProvider({ searxngUrl: "http://127.0.0.1:8888" }).id).toBe("searxng");
  });
  it("honours an explicit choice and rejects unusable ones", () => {
    expect(selectSearchProvider({ provider: "wikipedia" }).id).toBe("wikipedia");
    expect(selectSearchProvider({ provider: "brave", keys: { brave: "k" } }).id).toBe("brave");
    expect(() => selectSearchProvider({ provider: "tavily" })).toThrow(/no API key/);
  });
  it("lists availability with reasons", () => {
    const l = listSearchProviders();
    expect(l.find((a) => a.info.id === "searxng")).toMatchObject({ available: false, reason: "no SearXNG URL configured" });
    expect(l.filter((a) => a.available).map((a) => a.info.id)).toEqual(["duckduckgo", "wikipedia"]);
  });
});

describe("providers", () => {
  it("parses DuckDuckGo HTML and unwraps redirect links", () => {
    const html = `<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=x">Example &amp; Co</a>
      <a class="result__snippet" href="#">An <b>example</b> page</a>`;
    expect(parseDuckDuckGoHtml(html, 5)).toEqual([{ title: "Example & Co", url: "https://example.com/a", snippet: "An example page" }]);
  });
  it("calls SearXNG's JSON API", async () => {
    let url = "";
    const f = (async (u: string) => {
      url = u;
      return new Response(JSON.stringify({ results: [{ title: "T", url: "https://t.example", content: "S" }] }));
    }) as unknown as typeof fetch;
    const r = await webSearch("a b", { searxngUrl: "http://s/" }, { fetch: f });
    expect(url).toBe("http://s/search?q=a+b&format=json&pageno=1&safesearch=0&categories=general");
    expect(r).toEqual({ provider: "searxng", results: [{ title: "T", url: "https://t.example", snippet: "S" }], errors: [] });
  });
});

describe("fallback", () => {
  it("auto mode falls back when DuckDuckGo shows its bot check", async () => {
    const f = (async (u: string) =>
      u.includes("duckduckgo")
        ? new Response("<html>anomaly challenge-form</html>")
        : new Response(JSON.stringify({ query: { search: [{ title: "Ollama", snippet: "x" }] } }))) as unknown as typeof fetch;
    const r = await webSearch("ollama", {}, { fetch: f });
    expect(r.provider).toBe("wikipedia");
    expect(r.errors).toEqual(["DuckDuckGo: blocked by DuckDuckGo's bot check"]);
  });
  it("prefers a keyed free tier over DuckDuckGo in auto mode", () => {
    expect(selectSearchProvider({ keys: { brave: "k" } }).id).toBe("brave");
  });
});
