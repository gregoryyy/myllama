import { describe, expect, it } from "vitest";
import katex from "katex";
describe("math blocks", () => {
  it("renders display math and reports bad TeX", () => {
    expect(katex.renderToString("\\frac{a}{b}", { displayMode: true })).toContain("katex-display");
    expect(() => katex.renderToString("\\frac{a", { throwOnError: true })).toThrow();
  });
});
