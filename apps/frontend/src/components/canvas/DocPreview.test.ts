import { describe, expect, it } from "vitest";
import { sandboxedHtml } from "./DocPreview.tsx";

describe("the HTML preview's policy (M28)", () => {
  it("comes before anything of the page's, wherever its tags are", () => {
    for (const page of [
      "<p>hi</p>",
      "<script>steal()</script><header>x</header>",
      "<!-- <head> --><script>steal()</script>",
      "<!doctype html><html><head><title>t</title></head><body><script>x()</script></body></html>",
    ]) {
      const out = sandboxedHtml(page);
      expect(out.indexOf("Content-Security-Policy")).toBeLessThan(out.indexOf(page));
      expect(out.startsWith('<!doctype html><html><head><meta http-equiv="Content-Security-Policy"')).toBe(true);
    }
  });
});
