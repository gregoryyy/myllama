import { describe, expect, it } from "vitest";
import { blocks, chunkMarkdown } from "./chunk.ts";

const doc = `<!-- page 1 -->

# **Northwind Report**

Intro paragraph about revenue.

## Revenue by region

|Region|Q1|
|---|---|
|Nordics|1,240|
|DACH|2,010|

<!-- page 2 -->

# Outlook

The board expects DACH to stabilise.`;

describe("chunker", () => {
  it("tracks pages and headings per block, tables whole", () => {
    const b = blocks(doc);
    const table = b.find((x) => x.table)!;
    // the heading stays with its table; all four rows in one block
    expect(table.text.split("\n").filter((l) => l.startsWith("|"))).toHaveLength(4);
    expect(table.text.startsWith("## Revenue by region")).toBe(true);
    expect(table.page).toBe(1);
    expect(table.headings).toEqual(["Northwind Report", "Revenue by region"]);
    expect(b.at(-1)!.page).toBe(2);
    expect(b.at(-1)!.headings).toEqual(["Outlook"]);
  });

  it("makes chunks with page ranges and heading paths", () => {
    const small = chunkMarkdown(doc, { size: 40, overlap: 6 });
    expect(small.length).toBeGreaterThan(1);
    expect(small[0]!.pageFrom).toBe(1);
    expect(small.at(-1)!.pageTo).toBe(2);
    expect(small.at(-1)!.heading).toBe("Outlook");
    // pages with real content are cited separately; a tiny page joins its neighbour
    const pages = chunkMarkdown(doc);
    expect(pages.map((c) => [c.pageFrom, c.pageTo])).toEqual([[1, 2]]);
    const big = chunkMarkdown(doc.replace("Intro paragraph about revenue.", "Intro paragraph about revenue. ".repeat(30)));
    expect(big.map((c) => [c.pageFrom, c.pageTo])).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });

  it("splits long text by sentences with overlap and never loses text", () => {
    const long = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} talks about topic ${i % 7}.`).join(" ");
    const chunks = chunkMarkdown(`# Long\n\n${long}`, { size: 120, overlap: 20 });
    expect(chunks.length).toBeGreaterThan(3);
    for (let i = 0; i < 60; i++) expect(chunks.some((c) => c.text.includes(`Sentence number ${i} `))).toBe(true);
    expect(Math.max(...chunks.map((c) => c.tokens))).toBeLessThanOrEqual(150);
  });
});
