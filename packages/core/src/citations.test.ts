import { describe, expect, it } from "vitest";
import { checkCitations, citedClaims, findCitations, quoteInSource } from "./citations.ts";

const nums = (text: string) => findCitations(text).map((m) => m.numbers);

describe("findCitations", () => {
  it("reads single, chained, listed and ranged markers", () => {
    expect(nums("A [1]. B [2][3]. C [1, 4]. D [2–4]. E [5-6].")).toEqual([[1], [2], [3], [1, 4], [2, 3, 4], [5, 6]]);
  });
  it("skips code, links, images, reference definitions and reference-style links", () => {
    expect(nums("`arr[1]` and\n```\nx = y[2]\n```\n[see](http://x) [3](http://y) ![4](a.png) [docs][5]\n[6]: http://z")).toEqual([]);
  });
  it("ignores implausible ranges and years", () => {
    expect(nums("in [2020] and [10-2]")).toEqual([]);
  });
});

describe("checkCitations", () => {
  it("separates valid, invalid and unused sources", () => {
    const r = checkCitations("X is true [1][7]. Y too [2, 9].", 4);
    expect(r.cited).toEqual([1, 2]);
    expect(r.invalid).toEqual([7, 9]);
    expect(r.uncited).toEqual([3, 4]);
  });
  it("treats markers as plain text when there are no sources", () => {
    expect(checkCitations("see [1]", 0)).toEqual({ markers: [], cited: [], invalid: [], uncited: [] });
  });
});

describe("citedClaims", () => {
  it("returns each citing sentence with its sources, markers stripped", () => {
    const text = "Paris is the capital of France [1]. It has **2.1 million** people. [2]\n\n- The Seine flows through it [1][3].\n\nUncited sentence.";
    expect(citedClaims(text, 3).map((c) => [c.claim, c.numbers])).toEqual([
      ["Paris is the capital of France.", [1]],
      ["It has 2.1 million people.", [2]],
      ["The Seine flows through it.", [1, 3]],
    ]);
  });
  it("drops out-of-range numbers", () => {
    expect(citedClaims("Alpha is true [1][9].", 2).map((c) => c.numbers)).toEqual([[1]]);
    expect(citedClaims("Alpha is true [9].", 2)).toEqual([]);
  });
});

describe("quoteInSource", () => {
  const src = "The city had a population of 2,102,650 residents in January 2023, according to INSEE’s “annual” estimate.";
  it("matches ignoring case, whitespace and typographic quotes", () => {
    expect(quoteInSource("population of 2,102,650   residents", src)).toBe(true);
    expect(quoteInSource('according to INSEE\'s "annual" estimate', src)).toBe(true);
  });
  it("allows ... elisions but keeps order", () => {
    expect(quoteInSource("population of 2,102,650 ... annual", src)).toBe(true);
    expect(quoteInSource("annual ... population", src)).toBe(false);
  });
  it("rejects text that isn't there", () => {
    expect(quoteInSource("population of 3 million", src)).toBe(false);
    expect(quoteInSource("", src)).toBe(false);
  });
});

import { citationBasis, findReferenceList } from "./citations.ts";

describe("citationBasis", () => {
  const stored = [
    { title: "Structurae", url: "https://structurae.net/a", snippet: "s1" },
    { title: "Britannica", url: "https://www.britannica.com/topic/eiffel-tower", snippet: "from search" },
  ];

  it("uses the answer's own numbered reference list when it ends with one", () => {
    const text =
      "Completed in 1889 [1][2]. It is 330 m tall [1].\n\n**Sources:**\n\n1. [Tower height](https://www.toureiffel.paris/en/height)\n2. [Eiffel Tower, Britannica](https://britannica.com/topic/eiffel-tower)\n";
    const b = citationBasis(text, stored);
    expect(b.fromAnswer).toBe(true);
    expect(b.body).toBe("Completed in 1889 [1][2]. It is 330 m tall [1].\n\n");
    expect(b.sources).toEqual([
      { title: "Tower height", url: "https://www.toureiffel.paris/en/height", snippet: "" },
      // same page as a stored result (ignoring www): its snippet is reused
      { title: "Eiffel Tower, Britannica", url: "https://britannica.com/topic/eiffel-tower", snippet: "from search" },
    ]);
  });

  it("reads [n] Title — url lines and bare URLs", () => {
    const list = findReferenceList("Text [2].\n\n[1] Alpha — https://a.example/x\n[2] \"Beta\": https://b.example/y.\n");
    expect(list?.entries).toEqual([
      { title: "Alpha", url: "https://a.example/x" },
      { title: "Beta", url: "https://b.example/y" },
    ]);
  });

  it("falls back to the stored sources when there is no usable list", () => {
    expect(citationBasis("Fact [1].", stored)).toMatchObject({ fromAnswer: false, body: "Fact [1].", listStart: null });
    // a list that can't explain the citations ([3] with two entries) isn't trusted
    expect(citationBasis("Fact [3].\n\n1. [a](https://a)\n2. [b](https://b)", stored).fromAnswer).toBe(false);
    // numbering must run 1, 2, …
    expect(findReferenceList("x\n\n2. [b](https://b)\n3. [c](https://c)")).toBeNull();
    // an ordinary numbered list without URLs isn't a reference list
    expect(findReferenceList("Steps:\n1. Open it\n2. Close it")).toBeNull();
  });
});
