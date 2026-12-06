import { describe, expect, it } from "vitest";
import { plainText } from "./plainText.ts";

describe("plainText", () => {
  it("turns an answer's Markdown into preview text", () => {
    const md =
      "## Heads-up\n\nNorthwind had **101 engineers** in September [1], see [the report](https://x.test).\n\n- *Porto* opens in `March`\n\n| a | b |\n|---|---|\n| 1 | 2 |";
    const t = plainText(md).replace(/\s+/g, " ").trim();
    expect(t).toBe("Heads-up Northwind had 101 engineers in September, see the report. Porto opens in March a b 1 2");
  });
});
