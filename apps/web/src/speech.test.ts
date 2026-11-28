import { describe, expect, it } from "vitest";
import { chunks, guessLanguage, speakable } from "./speech.ts";

describe("read aloud", () => {
  it("leaves out code, tables, links and markers, and pauses after headings and items", () => {
    const md = [
      "## Why the sky is blue",
      "",
      "Sunlight is **scattered** by air [1]. See [the article](https://example.com/a_(b)) or https://x.org.",
      "",
      "- shorter wavelengths scatter more",
      "- 1. `blue` wins",
      "",
      "```python",
      "print('hi')",
      "```",
      "",
      "| a | b |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "Done.",
    ].join("\n");
    const t = speakable(md);
    expect(t).toContain("Why the sky is blue.");
    expect(t).toContain("Sunlight is scattered by air. See the article or.");
    expect(t).toContain("shorter wavelengths scatter more.");
    expect(t).not.toMatch(/print|\||```|\*\*|\[1\]|https/);
    expect(t).toMatch(/Done\.$/);
  });

  it("splits long text into short pieces at sentences and commas", () => {
    const long = `${"This is a sentence that goes on. ".repeat(12)}\n\nNext paragraph, with a clause, and another clause.`;
    const c = chunks(long, 100);
    expect(c.every((p) => p.length <= 110)).toBe(true);
    expect(c.at(-1)).toBe("Next paragraph, with a clause, and another clause.");
    expect(chunks("")).toEqual([]);
  });

  it("guesses the answer's language", () => {
    expect(guessLanguage("The weather in Paris is sunny and warm for the whole week.")).toBe("en");
    expect(guessLanguage("Das Wetter in Paris ist die ganze Woche sonnig und nicht zu warm.")).toBe("de");
    expect(guessLanguage("ok")).toBeNull();
  });
});
