import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { findQuote, occurrences, pageAt, parseExtraction, pieces } from "./server/extract.ts";
import { graphTools } from "./server/index.ts";
import { graphPart, namedIn, otherNames } from "./server/context.ts";
import { ingest, pendingUpdates } from "./server/job.ts";
import { glossary, graphDoc, taxonomy, toCsv, toGraphMl, toJsonLd, toTurtle } from "./server/outputs.ts";
import { GraphStore, nameKey } from "./server/store.ts";

const TEXT = `<!-- page 1 -->
# Retrieval

Reciprocal Rank Fusion (RRF) is a method that merges ranked lists. BM25 is a ranking function used by search engines.

<!-- page 2 -->
Hybrid search uses BM25 and vector search. Vector search is a kind of retrieval method. RRF is part of hybrid search.`;

const REPLY = JSON.stringify({
  entities: [
    { name: "Reciprocal Rank Fusion", type: "Method", description: "Merges ranked lists.", aliases: ["RRF"] },
    { name: "BM25", type: "method", description: "A ranking function used by search engines.", aliases: [] },
    { name: "hybrid search", type: "method", description: "Search with BM25 and vectors.", aliases: [] },
    { name: "vector search", type: "method", description: null, aliases: [] },
    { name: "retrieval method", type: "concept", description: "A way to find passages.", aliases: [] },
    { name: "Quantum Annealing", type: "method", description: "Not in the text.", aliases: [] },
  ],
  relations: [
    { source: "Hybrid search", predicate: "uses", target: "BM25", evidence: "Hybrid search uses BM25 and vector search" },
    { source: "vector search", predicate: "is a", target: "retrieval method", evidence: "Vector search is a kind of retrieval method." },
    { source: "RRF", predicate: "part_of", target: "hybrid search", evidence: "a quote the model made up" },
    { source: "BM25", predicate: "uses", target: "Quantum Annealing", evidence: null },
  ],
});

function filled() {
  const store = new GraphStore(new DatabaseSync(":memory:"));
  const [piece] = pieces(TEXT);
  ingest(store, 7, TEXT, piece!, `Here it is:\n\`\`\`json\n${REPLY}\n\`\`\``, { classes: new Set(), predicates: new Set() });
  return store;
}

describe("extraction", () => {
  it("cuts text into pieces with their ranges, and finds pages and quotes", () => {
    const ps = pieces("a".repeat(50) + "\n\n" + "b".repeat(50), 60);
    expect(ps.map((p) => [p.start, p.end])).toEqual([
      [0, 50],
      [50, 102],
    ]);
    expect(pageAt(TEXT, TEXT.indexOf("Hybrid"))).toBe(2);
    expect(pageAt(TEXT, 3)).toBe(1);
    expect(occurrences(TEXT, "bm25").length).toBe(2);
    expect(occurrences(TEXT, "RR")).toEqual([]);
    const q = findQuote(TEXT, "“hybrid  search uses BM25”");
    expect(TEXT.slice(q!.start, q!.end)).toBe("Hybrid search uses BM25");
    expect(findQuote(TEXT, "something else entirely")).toBeNull();
    expect(parseExtraction("no json").entities).toEqual([]);
  });

  it("keeps only what the text names, merges an abbreviation, and marks relations without a quote", () => {
    const s = filled();
    expect(s.findByName("Quantum Annealing")).toBeNull();
    const rrf = s.findByName("RRF")!;
    expect(rrf.label).toBe("Reciprocal Rank Fusion");
    expect(rrf.type).toBe("method");
    const m = s.mentionsOf(rrf.id);
    expect(m.length).toBe(3);
    expect(m.every((x) => x.fileId === 7)).toBe(true);
    expect(m.find((x) => TEXT.slice(x.start, x.end) === "RRF" && x.page === 2)).toBeTruthy();
    const hybrid = s.findByName("Hybrid Search")!;
    const out = s.neighbors(hybrid.id);
    const uses = out.find((r) => r.predicate === "uses")!;
    expect(uses.other.label).toBe("BM25");
    expect(uses.confidence).toBe(1);
    expect(out.find((r) => r.predicate === "part_of")!.confidence).toBe(0.5);
    expect(s.relations().some((r) => r.predicate === "is_a")).toBe(true);
    expect(s.stats()).toMatchObject({ entities: 5, relations: 3 });
  });

  it("applies a schema: other types and predicates are dropped", () => {
    const store = new GraphStore(new DatabaseSync(":memory:"));
    const [piece] = pieces(TEXT);
    ingest(store, 1, TEXT, piece!, REPLY, { classes: new Set(["method"]), predicates: new Set(["uses"]) });
    expect(store.findByName("retrieval method")).toBeNull();
    expect(store.relations().map((r) => r.predicate)).toEqual(["uses"]);
  });
});

describe("store", () => {
  it("normalizes names", () => {
    expect(nameKey("The Knowledge Graphs")).toBe("knowledge graph");
    expect(nameKey("Analysis")).toBe("analysis");
    expect(nameKey("Café")).toBe("cafe");
  });

  it("suggests merges and folds one entity into another", () => {
    const s = new GraphStore(new DatabaseSync(":memory:"));
    const a = s.resolve("Large Language Model", { type: "concept", description: "A big model." });
    const b = s.resolve("LLM", { type: "concept" });
    const c = s.resolve("Transformer");
    s.relate(b.id, "uses", c.id);
    s.mention({ kind: "entity", targetId: a.id, fileId: 1, start: 0, end: 5, page: 1, quote: "x" });
    s.mention({ kind: "entity", targetId: b.id, fileId: 1, start: 10, end: 13, page: 1, quote: "y" });
    expect(s.suggestMerges()).toBe(1);
    const [m] = s.merges();
    expect(m!.reason).toMatch(/abbreviation/);
    const kept = s.decideMerge(m!.id, "merge")!;
    expect(kept.aliases).toContain("LLM");
    expect(kept.mentions).toBe(2);
    expect(s.findByName("llm")!.id).toBe(kept.id);
    expect(s.neighbors(kept.id)[0]!.other.label).toBe("Transformer");
    expect(s.suggestMerges()).toBe(0);
  });

  it("forgets a file with what only it mentioned", () => {
    const s = filled();
    s.beginFile(7, "abc", 1);
    s.forgetFile(7);
    expect(s.stats()).toMatchObject({ entities: 0, relations: 0, mentions: 0, files: 0 });
  });

  it("finds entities by name and description", () => {
    const s = filled();
    expect(s.search("search engines")[0]!.label).toBe("BM25");
    expect(s.search("ranking").map((e) => e.label)).toContain("BM25");
    expect(s.search("RRF")[0]!.label).toBe("Reciprocal Rank Fusion");
  });
});

describe("in a chat turn", () => {
  it("finds what a message names, longest name first, and says what the graph knows", () => {
    const s = filled();
    const found = namedIn(s, "How does RRF relate to hybrid search, and is BM25 part of it?");
    expect(found.map((e) => e.label)).toEqual(["hybrid search", "Reciprocal Rank Fusion", "BM25"]);
    expect(namedIn(s, "Nothing the graph knows about.")).toEqual([]);
    const part = graphPart(s, found, () => "notes.md")!;
    expect(part.text).toContain("# From the knowledge graph");
    expect(part.text).toContain("- **Reciprocal Rank Fusion** (method), also RRF: Merges ranked lists.");
    expect(part.text).toContain("Relations: uses BM25");
    // places are cited [[g1]]… and come back as sources, one per file and page, opening at the quote
    expect(part.text).toMatch(/Found in notes\.md, p\. [12] \[\[g1\]\]/);
    const marks = [...part.text.matchAll(/\[\[g(\d+)\]\]/g)].map((m) => Number(m[1]));
    expect(Math.max(...marks)).toBe(part.sources.length);
    expect(new Set(part.sources.map((x) => x.title)).size).toBe(part.sources.length);
    expect(part.sources[0]!.url).toMatch(/^\/library\/f\/7\?page=\d&q=/);
    expect(part.entities).toEqual(["hybrid search", "Reciprocal Rank Fusion", "BM25"]);
    expect(part.items.map((i) => i.label)).toEqual(["hybrid search", "Reciprocal Rank Fusion", "BM25"]);
    // a small budget keeps what fits
    expect(graphPart(s, found, () => "notes.md", 120)!.items.length).toBeLessThan(3);
  });

  it("gives a search the other names of what it asks about", () => {
    const s = filled();
    expect(otherNames(s, "how is RRF computed")).toEqual(["Reciprocal Rank Fusion"]);
    expect(otherNames(s, "Reciprocal Rank Fusion")).toEqual(["RRF"]);
    expect(otherNames(s, "the weather")).toEqual([]);
  });
});

describe("updates", () => {
  it("find changed, unfinished, removed and new library files", () => {
    const s = filled();
    const sha = (t: string) => createHash("sha256").update(t).digest("hex");
    s.beginFile(7, sha(TEXT), pieces(TEXT).length);
    s.pieceDone(7, 1);
    s.beginFile(8, sha("old text"), 1);
    s.pieceDone(8, 1);
    s.beginFile(9, sha("gone"), 1);
    s.beginFile(10, sha(TEXT), pieces(TEXT).length);
    const lib = {
      file: (id: number) => (id === 9 ? null : { id, status: "indexed" }),
      fileText: (id: number) => (id === 8 ? "new text" : TEXT),
      files: () => [7, 8, 10, 11].map((id) => ({ id })),
    } as never;
    expect(pendingUpdates(s, lib)).toEqual({ changed: [8], unfinished: [10], removed: [9], fresh: [11], current: [7], vault: [] });
  });
});

describe("outputs", () => {
  const name = () => "notes.md";
  it("writes a glossary and a taxonomy with sources", () => {
    const s = filled();
    const g = glossary(s, name);
    expect(g).toContain("**Reciprocal Rank Fusion** *(method)*, also RRF: Merges ranked lists.");
    expect(g).toMatch(/\[notes\.md, p\. 1\]\(\/library\/f\/7\?page=1&q=[^)\s]+\)/);
    const t = taxonomy(s, name);
    expect(t).toMatch(/- \*\*retrieval method\*\*[^\n]*\n {2}- \*\*vector search\*\*/);
    expect(t).toMatch(/- part: \*\*Reciprocal Rank Fusion\*\*/);
  });

  it("exports Turtle, JSON-LD, CSV, GraphML and a graph snapshot", () => {
    const s = filled();
    const ttl = toTurtle(s);
    expect(ttl).toContain('skos:prefLabel "Reciprocal Rank Fusion"');
    expect(ttl).toContain("skos:broader");
    expect(ttl).toContain("kgp:uses");
    const ld = JSON.parse(toJsonLd(s)) as { "@graph": unknown[] };
    expect(ld["@graph"].length).toBe(5);
    expect(toCsv(s).relations.split("\n")[0]).toBe("source,predicate,target,confidence,mentions");
    expect(toGraphMl(s)).toContain('<edge id="');
    const d = graphDoc(s, { types: ["method"] });
    expect(d.nodes.every((n) => n.type === "method")).toBe(true);
    expect(d.edges.every((e) => d.nodes.some((n) => n.id === e.source) && d.nodes.some((n) => n.id === e.target))).toBe(true);
    const around = graphDoc(s, { around: s.findByName("hybrid search")!.id });
    expect(around.nodes.length).toBe(3);
  });
});

describe("tools", () => {
  it("answer from the graph with numbered sources", async () => {
    const s = filled();
    const lib = { library: { file: () => ({ id: 7, rel: "docs/notes.md" }) } } as never;
    const [search, neighbors] = graphTools(lib, () => s);
    const sources: Array<{ title: string; url: string }> = [];
    const tc = { sources, signal: new AbortController().signal } as never;
    const r = await search!.run({ query: "fusion" }, tc);
    expect(r.content).toContain("Reciprocal Rank Fusion (method), also called RRF");
    expect(r.content).toMatch(/\[1\]/);
    expect(sources[0]!.url).toMatch(/^\/library\/f\/7/);
    const n = await neighbors!.run({ entity: "hybrid search" }, tc);
    expect(n.content).toContain("hybrid search uses BM25");
    expect(n.content).toContain("(no quote found)");
    expect((await neighbors!.run({ entity: "nothing like it" }, tc)).isError).toBe(true);
  });
});
