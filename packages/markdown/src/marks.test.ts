import { describe, expect, it } from "vitest";
import { assignMarks, markHref, namePattern, rehypeMarks, type Mark } from "./marks.tsx";

const mark = (key: string, ...names: string[]): Mark => ({ key, names, card: null });
const text = (value: string) => ({ type: "text", value });
const el = (tagName: string, ...children: unknown[]) => ({ type: "element", tagName, properties: {}, children });
type N = { type: string; value?: string; tagName?: string; properties?: { href?: string }; children?: N[] };
const flat = (n: N): string =>
  n.type === "text"
    ? n.value!
    : n.tagName === "a" && n.properties?.href?.startsWith("#mark-")
      ? `[${(n.children ?? []).map(flat).join("")}|${n.properties.href.slice(6)}]`
      : (n.children ?? []).map(flat).join("");

describe("marks", () => {
  it("match names as whole words, longest first, any case", () => {
    const re = namePattern(["RRF", "Reciprocal Rank Fusion", "x"])!;
    expect(re.exec("uses reciprocal rank fusion here")?.[0]).toBe("reciprocal rank fusion");
    expect(re.test("RRFs")).toBe(false);
    expect(namePattern(["a"])).toBeNull();
  });

  it("go in the first block that names them", () => {
    expect(assignMarks(["intro", "Acme bought Foo", "Acme again"], [mark("a", "Acme"), mark("f", "Foo"), mark("z", "Zed")])).toEqual([[], [0, 1], []]);
  });

  it("wrap the first occurrence once, never in code, links or math", () => {
    const marks = [mark("a", "Acme Corp", "Acme"), mark("b", "Basel")];
    const tree = el(
      "root",
      el("p", text("See "), el("code", text("Acme")), text(" and "), el("a", text("Basel")), text(".")),
      el("p", text("Acme moved to Basel; Acme stays.")),
      el("span", text("Basel")),
    ) as N;
    rehypeMarks(marks, [0, 1])()(tree as never);
    expect(flat(tree)).toBe("See Acme and Basel.[Acme|0] moved to [Basel|1]; Acme stays.Basel");
  });

  it("read their links back", () => {
    expect([markHref("#mark-3"), markHref("#cite-3"), markHref(undefined)]).toEqual([3, null, null]);
  });
});

describe("source links (M28)", () => {
  it("keeps web addresses and places in myllama, drops the rest", async () => {
    const { safeHref } = await import("./citations.tsx");
    expect(safeHref("https://example.com/a")).toBe("https://example.com/a");
    expect(safeHref("#c")).toBe("#c");
    expect(safeHref("/projects/1")).toBe("/projects/1");
    for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "//evil.example/x", "vbscript:x", ""])
      expect(safeHref(bad), bad).toBeUndefined();
  });
});
