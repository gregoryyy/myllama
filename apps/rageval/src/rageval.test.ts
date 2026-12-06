import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { answers, firstRight, summarize, type Question } from "./score.ts";

const gold = [{ file: "design/01-providers.md", heading: "1.3 Anthropic API", quote: "Prompt caching: `cache_control` on the stable prefix" }];

describe("retrieval eval (M31)", () => {
  it("counts a hit in the gold file holding the quote or under the heading", () => {
    expect(answers({ rel: "docs/design/01-providers.md", heading: "1. Endpoints › 1.3 Anthropic API", text: "…" }, gold)).toBe(true);
    expect(
      answers({ rel: "docs/design/01-providers.md", heading: "1. Endpoints", text: "- Prompt caching:  `cache_control` on the stable prefix (system…)" }, gold),
    ).toBe(true);
    expect(answers({ rel: "docs/design/01-providers.md", heading: "1. Endpoints › 1.4 OpenAI API", text: "Official openai SDK" }, gold)).toBe(false);
    expect(answers({ rel: "docs/user-guide.md", heading: "1.3 Anthropic API", text: "Prompt caching: `cache_control` on the stable prefix" }, gold)).toBe(
      false,
    );
  });

  it("ranks the first right hit and sums up recall and MRR", () => {
    const wrong = { rel: "docs/ROAD.md", heading: "x", text: "y" };
    const right = { rel: "docs/design/01-providers.md", heading: "1.3 Anthropic API", text: "" };
    expect(firstRight([wrong, wrong, right], gold)).toBe(3);
    expect(firstRight([wrong], gold)).toBeNull();
    const s = summarize([
      { id: "a", condition: "off", rank: 1, ms: 10 },
      { id: "b", condition: "off", rank: 3, ms: 20 },
      { id: "c", condition: "off", rank: null, ms: 30 },
      { id: "d", condition: "off", rank: 7, ms: 40 },
    ]);
    expect(s).toEqual({ n: 4, r1: 0.25, r5: 0.5, mrr: (1 + 1 / 3 + 1 / 7) / 4, ms: 25 });
  });

  it("has 30 questions, each with a gold section", () => {
    const qs = JSON.parse(readFileSync(new URL("./questions.json", import.meta.url), "utf8")) as Question[];
    expect(qs).toHaveLength(30);
    expect(qs.every((q) => q.gold.length && q.gold.every((g) => g.file && g.heading && g.quote))).toBe(true);
  });
});
