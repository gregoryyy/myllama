import { describe, expect, it } from "vitest";
import { userMessage } from "./context/attachments.ts";
import { docSource, findSection, handlesBlock, outline, outlineText, retrievalTools, type RetrievalScope } from "@myllama/tools/retrieval";
import type { ToolContext } from "@myllama/tools/tools";

const CONTRACT = [
  "<!-- page 1 -->",
  "# Share purchase agreement",
  "Between Acme GmbH and Northwind AG.",
  "## 1 Parties",
  "Acme GmbH (seller), Northwind AG (buyer).",
  "<!-- page 2 -->",
  "## 2 Price",
  "The price is EUR 4,200,000, paid in two parts.",
  "## 3 Change of control",
  "If control of the buyer changes, the seller may terminate within 30 days.",
].join("\n");

describe("retrieval by handles", () => {
  it("outlines a document by its headings, with sizes and pages", () => {
    const o = outline(CONTRACT);
    expect(o.map((s) => [s.n, s.level, s.title, s.pages])).toEqual([
      [1, 1, "(before the first heading)", [1, 1]],
      [2, 1, "Share purchase agreement", [1, 2]],
      [3, 2, "1 Parties", [1, 1]],
      [4, 2, "2 Price", [2, 2]],
      [5, 2, "3 Change of control", [2, 2]],
    ]);
    expect(outlineText(o)).toContain("  §4 2 Price · ≈");
    expect(findSection(o, "§5")?.title).toBe("3 Change of control");
    expect(findSection(o, "3")?.title).toBe("3 Change of control");
    expect(findSection(o, "Section 2")?.title).toBe("2 Price");
    expect(findSection(o, "9")).toBeUndefined();
    expect(findSection(o, "change of control")?.n).toBe(5);
    expect(findSection(o, "nothing")).toBeUndefined();
    expect(outline("plain text, no headings").map((s) => s.title)).toEqual(["(whole document)"]);
  });

  it("lists, outlines and reads documents within the turn's budget", async () => {
    const source = docSource({
      library: {
        docList: () => [{ id: 7, rel: "deals/acme/spa.md", root: "/data/deals", pages: 2, tokens: 80 }],
        fileText: (id) => (id === 7 ? CONTRACT : null),
        roots: () => [{ path: "/data/deals", name: "Deal room" }],
      },
      projectDocs: [{ file: "checklist.md", title: "DD checklist", text: "# Checklist\n- change of control\n- price" }],
      attachments: [],
      attachmentText: () => null,
    });
    const scope: RetrievalScope = { mode: "lazy", source, budget: { used: 0, limit: 100 } };
    const ctx = { retrieval: scope, signal: AbortSignal.timeout(1000) } as unknown as ToolContext;
    const [list, out, section, pages] = retrievalTools();
    const listed = await list!.run({ folder: "deals" }, ctx);
    expect(listed.content).toContain("lib:7  deals/acme/spa.md · library · Deal room");
    expect(listed.content).not.toContain("checklist");
    expect((await out!.run({ document: "lib:7" }, ctx)).content).toContain("§5 3 Change of control");
    const s = await section!.run({ document: "lib:7", section: "change of control" }, ctx);
    expect(s.content).toContain("the seller may terminate within 30 days");
    expect(s.pulled).toBeGreaterThan(0);
    expect(scope.budget.used).toBe(s.pulled);
    const p = await pages!.run({ document: "lib:7", pages: "2" }, ctx);
    expect(p.content).toContain("EUR 4,200,000");
    // the budget runs out
    const again = await pages!.run({ document: "lib:7", pages: "1-2" }, ctx);
    expect(again.isError).toBe(true);
    expect(again.content).toMatch(/reading budget for this answer is used up/);
    expect((await section!.run({ document: "lib:99", section: "1" }, ctx)).isError).toBe(true);
  });

  it("lists documents by handle in the prompt, and turns big attachments into handles", () => {
    expect(handlesBlock([{ id: "doc:a.md", title: "A", where: "project documents", tokens: 5000 }])).toContain(
      "- doc:a.md  A · project documents · ≈5,000 tokens",
    );
    expect(handlesBlock([])).toBeNull();
    const att = { sha: "abcdef0123456789", name: "spa.pdf", mime: "application/pdf", size: 1, kind: "document" as const, pages: 2 };
    const files = { text: () => CONTRACT, image: () => null };
    const lazy = userMessage("What about change of control?", [att], { files, handleOver: 0 });
    expect(lazy.message.content).toContain('document="att:abcdef012345"');
    expect(lazy.message.content).not.toContain("terminate");
    const eager = userMessage("q", [att], { files });
    expect(eager.message.content).toContain("terminate within 30 days");
  });
});
