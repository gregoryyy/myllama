import { describe, expect, it } from "vitest";
import { globToRegExp } from "./glob.ts";

describe("path globs", () => {
  it("match across folders with ** and within one with *", () => {
    expect(globToRegExp("**/*.pdf").test("a/b/Report.PDF")).toBe(true);
    expect(globToRegExp("*.md").test("notes/a.md")).toBe(false);
    expect(globToRegExp("drafts/**").test("drafts/x/y.txt")).toBe(true);
  });
  it("take a plain folder name as everything in it only when asked", () => {
    expect(globToRegExp("deals").test("deals/q3.pdf")).toBe(false);
    expect(globToRegExp("deals", { folders: true }).test("deals/q3.pdf")).toBe(true);
    expect(globToRegExp("deals", { folders: true }).test("dealsx/q3.pdf")).toBe(false);
  });
});
