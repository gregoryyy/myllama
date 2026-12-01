import { describe, expect, it } from "vitest";
import { libraryUrl, quoteKey } from "@myllama/core";
import { locate, squash } from "./findQuote.ts";

describe("quotes in links", () => {
  it("keep the start of a quote without markup, cut at a word", () => {
    expect(quoteKey("<!-- page 2 -->\n**Hybrid search** uses `BM25` [1](x)")).toBe("Hybrid search uses BM25 1 x");
    expect(quoteKey("…ng evidence. Export the store…")).toBe("ng evidence. Export the store");
    const k = quoteKey("word ".repeat(40));
    expect(k.length).toBeLessThanOrEqual(100);
    expect(k.endsWith("word")).toBe(true);
    expect(libraryUrl(7, 2, "Hybrid search (HS) uses BM25")).toBe("/library/f/7?page=2&q=Hybrid+search+HS+uses+BM25");
    expect(libraryUrl(7)).toBe("/library/f/7");
  });

  it("are found in rendered text whatever the markup, spacing or case", () => {
    const page = squash("Retrieval\nHybrid search uses BM25 and vector search. Later: hybrid search uses BM25 again.");
    const hit = locate(page, "**Hybrid  search** uses BM25")!;
    expect(hit.start).toBe(page.indexOf("hybridsearch"));
    // after the page heading, the later occurrence wins
    expect(locate(page, "hybrid search uses BM25", page.indexOf("later"))!.start).toBe(page.lastIndexOf("hybridsearch"));
    // a long quote that the page renders differently is found by its start
    expect(locate(page, "Hybrid search uses BM25 and vector search, as a table: | a | b |" + "x".repeat(80))).not.toBeNull();
    expect(locate(page, "nothing of the kind is written here")).toBeNull();
  });
});
