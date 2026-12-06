import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { globToRegExp, readProjectSelection, selectBasis, writeProjectSelection } from "./server/basis.ts";
import { GraphStore } from "./server/store.ts";

/** A small deal-room graph: parties, a contract, obligations, and a method from another file. */
function graph() {
  const s = new GraphStore(new DatabaseSync(":memory:"));
  s.setSchema([
    { kind: "class", name: "party", label: null, description: null },
    { kind: "class", name: "company", label: null, description: null, parent: "party" },
    { kind: "class", name: "contract", label: null, description: null },
    { kind: "class", name: "obligation", label: null, description: null },
    { kind: "class", name: "method", label: null, description: null },
  ]);
  const e = (name: string, type: string, file: number, description: string | null = null, aliases: string[] = []) => {
    const x = s.resolve(name, { type, description, aliases });
    s.mention({ kind: "entity", targetId: x.id, fileId: file, start: 0, end: name.length, page: file === 2 ? 3 : null, quote: `${name} is here.` });
    return x;
  };
  const acme = e("Acme Corp", "company", 1, "A supplier", ["Acme"]);
  const beta = e("Beta GmbH", "party", 1);
  const supply = e("Supply Agreement", "contract", 2, "Signed in 2025");
  const deliver = e("monthly delivery", "obligation", 2);
  const bm25 = e("BM25", "method", 3);
  const r = (a: { id: string }, p: string, b: { id: string }, file: number) => {
    const rel = s.relate(a.id, p, b.id)!;
    s.mention({ kind: "relation", targetId: rel.id, fileId: file, start: 0, end: 5, page: null, quote: "states it" });
  };
  r(acme, "party_to", supply, 2);
  r(beta, "party_to", supply, 2);
  r(supply, "obliges", deliver, 2);
  r(acme, "uses", bm25, 3);
  return s;
}

const fileName = (id: number) => ["", "deal.md", "contract.pdf", "notes.md"][id]!;
const from = "knowledge graph “Deals”";

describe("the research basis (M17)", () => {
  it("starts from what the question names and the entities one step around them, citing their places", () => {
    const b = selectBasis(graph(), "What does Acme owe?", {}, { fileName, from })!;
    expect(b.entities).toEqual(["Acme Corp", "Supply Agreement", "BM25"]);
    expect(b.relations).toBe(2);
    expect(b.text).toContain(`What the ${from} says`);
    expect(b.text).toContain(
      "- **Acme Corp** (company), also Acme: A supplier. Relations: party to Supply Agreement [[g1]]; uses BM25 [[g2]]. Found in deal.md [[g3]].",
    );
    expect(b.sources.map((x) => x.title)).toEqual(["contract.pdf", "notes.md", "deal.md", "contract.pdf, p. 3"]);
    // two steps reach the obligation and the other party; none keeps only the named one
    expect(selectBasis(graph(), "What does Acme owe?", { hops: 2 }, { fileName, from })!.entities).toEqual(
      expect.arrayContaining(["Beta GmbH", "monthly delivery"]),
    );
    expect(selectBasis(graph(), "What does Acme owe?", { hops: 0 }, { fileName, from })!.entities).toEqual(["Acme Corp"]);
    // nothing named and nothing narrowing the graph: no basis
    expect(selectBasis(graph(), "What is new?", {}, { fileName, from })).toBeNull();
  });

  it("keeps to the selected types (with narrower ones), predicates and files", () => {
    const g = graph();
    // parties include companies; the method isn't a party
    expect(selectBasis(g, "Acme", { types: ["party", "contract"] }, { fileName, from })!.entities).toEqual(["Acme Corp", "Supply Agreement"]);
    expect(selectBasis(g, "Acme", { predicates: ["uses"] }, { fileName, from })!.entities).toEqual(["Acme Corp", "BM25"]);
    // only what was found in deal.md and contract.pdf: not the method from notes.md
    const inDeal = selectBasis(g, "Acme", { hops: 2 }, { fileName, from, files: new Set([1, 2]) })!;
    expect(inDeal.entities).not.toContain("BM25");
    expect(inDeal.sources.map((x) => x.title)).not.toContain("notes.md");
    // nothing named, but the selection narrows the graph: its most mentioned entities
    expect(selectBasis(g, "What are the risks?", { types: ["contract", "obligation"], hops: 0 }, { fileName, from })!.entities.sort()).toEqual([
      "Supply Agreement",
      "monthly delivery",
    ]);
    expect(selectBasis(g, "Acme", { limit: 1 }, { fileName, from })!.entities).toEqual(["Acme Corp"]);
  });

  it("keeps a project's default in its knowledge-graph.yaml, beside anything else there", () => {
    const home = mkdtempSync(join(tmpdir(), "kg-m17-"));
    expect(readProjectSelection(home, "deal")).toEqual({});
    writeProjectSelection(home, "deal", { graph: "deals", snapshot: null, types: ["party", " party", ""], predicates: [], files: ["deals/acme"], hops: 2 });
    const path = join(home, "projects/deal/knowledge-graph.yaml");
    expect(readProjectSelection(home, "deal")).toEqual({ graph: "deals", types: ["party"], files: ["deals/acme"], hops: 2 });
    writeFileSync(path, `${readFileSync(path, "utf8")}chats: deals\n`);
    writeProjectSelection(home, "deal", { graph: "deals", limit: 10 });
    expect(readFileSync(path, "utf8")).toContain("chats: deals");
    expect(readProjectSelection(home, "deal")).toEqual({ graph: "deals", limit: 10 });
    writeFileSync(path, "research: [not: a selection");
    expect(readProjectSelection(home, "deal")).toEqual({});
  });

  it("matches library paths by folder or glob", () => {
    expect(globToRegExp("deals/acme").test("deals/acme/contract.pdf")).toBe(true);
    expect(globToRegExp("deals/acme").test("deals/acmeX/contract.pdf")).toBe(false);
    expect(globToRegExp("**/*.pdf").test("a/b/c.pdf")).toBe(true);
    expect(globToRegExp("*.md").test("a/b.md")).toBe(false);
  });
});
