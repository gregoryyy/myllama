import { describe, expect, it } from "vitest";
import { normalizeMath, repairPartial, splitBlocks } from "./prepare.ts";

describe("normalizeMath", () => {
  it("converts \\( \\) and \\[ \\] to dollars outside code", () => {
    expect(normalizeMath("a \\(x^2\\) b")).toBe("a $x^2$ b");
    expect(normalizeMath("\\[\n\\int f\n\\]")).toBe("$$\n\\int f\n$$");
    expect(normalizeMath("`\\(x\\)` and \\(y\\)")).toBe("`\\(x\\)` and $y$");
    expect(normalizeMath("```\n\\(x\\)\n```\n\\(y\\)")).toBe("```\n\\(x\\)\n```\n$y$");
  });
  it("escapes currency so prices aren't typeset as math", () => {
    expect(normalizeMath("a $5 monthly credit, then $5 per 1,000")).toBe("a \\$5 monthly credit, then \\$5 per 1,000");
    expect(normalizeMath("costs $1,250.50.")).toBe("costs \\$1,250.50.");
    expect(normalizeMath("($5k budget)")).toBe("(\\$5k budget)");
    expect(normalizeMath("solve $2x+1=3$ now")).toBe("solve $2x+1=3$ now");
    expect(normalizeMath("$x = 5$ and `$5 code`")).toBe("$x = 5$ and `$5 code`");
  });
  it("turns a line holding only $$…$$ into a display block", () => {
    expect(normalizeMath("a\n\n$$x = 1$$\n\nb")).toBe("a\n\n$$\nx = 1\n$$\n\nb");
    expect(normalizeMath("inline $$x$$ stays")).toBe("inline $$x$$ stays");
    expect(normalizeMath("```\n$$x$$\n```")).toBe("```\n$$x$$\n```");
  });
});

describe("repairPartial", () => {
  it("closes an open code fence", () => {
    expect(repairPartial("text\n```ts\nconst a = 1")).toBe("text\n```ts\nconst a = 1\n```");
    expect(repairPartial("~~~~\nx\n")).toBe("~~~~\nx\n~~~~");
  });
  it("leaves closed fences alone", () => {
    const t = "```\na\n```\nmore";
    expect(repairPartial(t)).toBe(t);
  });
  it("closes open display math", () => {
    expect(repairPartial("$$\nx = 1")).toBe("$$\nx = 1$$");
    expect(repairPartial("`$$` is fine")).toBe("`$$` is fine");
  });
});

describe("splitBlocks", () => {
  it("splits top-level blocks and keeps the raw text intact", () => {
    const text = "# Title\n\nPara one.\n\n- a\n- b\n\n```js\nx()\n```\n";
    const blocks = splitBlocks(text);
    expect(blocks.length).toBe(4);
    expect(blocks.join("")).toBe(text);
  });
  it("keeps display math with blank lines in one block", () => {
    const text = "Intro\n\n$$\na\n\nb\n$$\n\nAfter";
    const blocks = splitBlocks(text);
    expect(blocks.join("")).toBe(text);
    expect(blocks.some((b) => b.includes("$$\na\n\nb\n$$"))).toBe(true);
  });
  it("falls back to one block for footnotes and reference links", () => {
    expect(splitBlocks("See [^1].\n\n[^1]: note")).toHaveLength(1);
    expect(splitBlocks("A [link][x]\n\n[x]: http://e.com")).toHaveLength(1);
  });
});
