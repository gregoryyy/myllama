import { describe, expect, it } from "vitest";
import type { WebSource } from "@myllama/core";
import { answerApproval, calculate, findTool, requestApproval, selectPages, type ToolContext } from "./tools.ts";

describe("calculator", () => {
  it("returns exact large results", async () => {
    const out = await findTool("calculator")!.run({ expression: "12345 * 6789 + 17^3" }, {} as ToolContext);
    expect(out.content).toBe("83815118");
    expect((await findTool("calculator")!.run({ expression: "0.1 + 0.2" }, {} as ToolContext)).content).toBe("0.3");
  });

  it("evaluates arithmetic without eval", () => {
    expect(calculate("1234.5 * 987.65 + 17^3")).toBeCloseTo(1224166.925, 6);
    expect(calculate("15% * 2,340")).toBeCloseTo(351, 9);
    expect(calculate("10 % 3")).toBe(1);
    expect(calculate("-(2 + 3) * 2 ** 3")).toBe(-40);
    expect(calculate("round(sqrt(2), 3) + max(1, 5, 2)")).toBe(6.414);
    expect(calculate("2 × 3 ÷ 4")).toBe(1.5);
  });
  it("rejects anything else", () => {
    expect(() => calculate("process.exit(1)")).toThrow();
    expect(() => calculate("2 +")).toThrow();
    expect(() => calculate("1/0")).toThrow(/finite/);
  });
});

describe("selectPages", () => {
  const doc = "<!-- page 1 -->\nA\n<!-- page 2 -->\nB\n<!-- page 3 -->\nC\n";
  it("picks single pages, ranges and lists", () => {
    expect(selectPages(doc, "2").text).toBe("<!-- page 2 -->\nB");
    expect(selectPages(doc, "1-2, 3").pages).toEqual([1, 2, 3]);
    expect(selectPages(doc, "9").text).toBe("");
  });
});

describe("tools", () => {
  const ctx = (sources: WebSource[] = []): ToolContext => ({
    signal: new AbortController().signal,
    search: async () => ({
      provider: "test",
      results: [
        { title: "A", url: "https://a", snippet: "a" },
        { title: "B", url: "https://b", snippet: "b" },
      ],
    }),
    fetchPage: async (url) => ({ url, title: "T", text: "body" }),
    attachments: [{ sha: "s", name: "report.pdf", mime: "application/pdf", size: 1, kind: "document", pages: 2 }],
    readAttachment: () => "<!-- page 1 -->\none\n<!-- page 2 -->\ntwo",
    sources,
  });

  it("numbers web results across calls, so [n] maps to the answer's sources", async () => {
    const sources: WebSource[] = [{ title: "A", url: "https://a", snippet: "" }];
    const r = await findTool("web_search")!.run({ query: "x" }, ctx(sources));
    expect(r.content).toContain("[1] A");
    expect(r.content).toContain("[2] B");
    expect(sources.map((s) => s.url)).toEqual(["https://a", "https://b"]);
  });

  it("reads attachment pages and reports unknown files", async () => {
    const t = findTool("read_attachment")!;
    expect((await t.run({ name: "report.pdf", pages: "2" }, ctx())).content).toBe("<!-- page 2 -->\ntwo");
    expect((await t.run({ name: "other.pdf" }, ctx())).isError).toBe(true);
  });

  it("waits for approval and denies when the request stops", async () => {
    const ac = new AbortController();
    const a = requestApproval(ac.signal);
    expect(answerApproval(a.id, true)).toBe(true);
    expect(await a.decision).toBe(true);
    const b = requestApproval(ac.signal);
    ac.abort();
    expect(await b.decision).toBe(false);
    expect(answerApproval(b.id, true)).toBe(false);
  });

  it("a key asked for (M46) goes to its store only, and yes needs a key", async () => {
    const stored: string[] = [];
    const a = requestApproval(new AbortController().signal, 1000, (v) => stored.push(v));
    expect(answerApproval(a.id, true, false, "   ")).toBe(true);
    expect(await a.decision).toBe(false);
    const b = requestApproval(new AbortController().signal, 1000, (v) => stored.push(v));
    answerApproval(b.id, true, false, " k-9 ");
    expect(await b.decision).toBe(true);
    expect(stored).toEqual(["k-9"]);
  });
});
