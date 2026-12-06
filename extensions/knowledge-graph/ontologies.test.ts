import { DatabaseSync } from "node:sqlite";
import type { RdfTriple } from "@myllama/extension-api/server";
import { describe, expect, it } from "vitest";
import { extractionPrompt } from "./server/extract.ts";
import { applyOntology, formatOf, fromCsv, fromTriples } from "./server/ontology.ts";
import { taxonomy, toTurtle } from "./server/outputs.ts";
import { GraphStore } from "./server/store.ts";

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const OWL = "http://www.w3.org/2002/07/owl#";
const SKOS = "http://www.w3.org/2004/02/skos/core#";
const EX = "http://example.org/";
const iri = (v: string) => ({ type: "iri" as const, value: v });
const lit = (v: string, lang?: string) => ({ type: "literal" as const, value: v, ...(lang ? { lang } : {}) });
const t = (s: string, p: string, o: RdfTriple["o"]): RdfTriple => ({ s: iri(s), p, o });

const TRIPLES: RdfTriple[] = [
  t(`${EX}Method`, `${RDF}type`, iri(`${OWL}Class`)),
  t(`${EX}Method`, `${RDFS}label`, lit("Method")),
  t(`${EX}usesMethod`, `${RDF}type`, iri(`${OWL}ObjectProperty`)),
  t(`${EX}usesMethod`, `${RDFS}comment`, lit("One thing uses another.")),
  t(`${EX}rrf`, `${RDF}type`, iri(`${SKOS}Concept`)),
  t(`${EX}rrf`, `${SKOS}prefLabel`, lit("Reziproke Rangfusion", "de")),
  t(`${EX}rrf`, `${SKOS}prefLabel`, lit("Reciprocal Rank Fusion", "en")),
  t(`${EX}rrf`, `${SKOS}altLabel`, lit("RRF")),
  t(`${EX}rrf`, `${SKOS}definition`, lit("Merges ranked lists by summing reciprocal ranks.")),
  t(`${EX}rrf`, `${SKOS}broader`, iri(`${EX}fusion`)),
  t(`${EX}fusion`, `${RDF}type`, iri(`${SKOS}Concept`)),
  t(`${EX}fusion`, `${SKOS}prefLabel`, lit("rank fusion")),
  t(`${EX}bm25`, `${RDF}type`, iri(`${EX}Method`)),
  t(`${EX}bm25`, `${RDFS}label`, lit("BM25")),
  t(`${EX}hybrid`, `${RDF}type`, iri(`${EX}Method`)),
  t(`${EX}hybrid`, `${RDFS}label`, lit("hybrid search")),
  t(`${EX}hybrid`, `${EX}usesMethod`, iri(`${EX}bm25`)),
];

describe("ontologies (M16)", () => {
  it("read classes, predicates, SKOS concepts and instances from triples", () => {
    const o = fromTriples(TRIPLES);
    expect(o.classes.map((c) => c.name)).toEqual(["method"]);
    expect(o.predicates).toEqual([{ kind: "predicate", name: "uses_method", label: "uses Method", description: "One thing uses another.", parent: null }]);
    const rrf = o.terms.find((x) => x.id === `${EX}rrf`)!;
    // the user's language first; the other labels become aliases
    expect(rrf).toMatchObject({ label: "Reciprocal Rank Fusion", type: "concept", description: "Merges ranked lists by summing reciprocal ranks." });
    expect(rrf.aliases.sort()).toEqual(["RRF", "Reziproke Rangfusion"]);
    expect(o.terms.find((x) => x.id === `${EX}bm25`)!.type).toBe("method");
    expect(o.links).toEqual(
      expect.arrayContaining([
        { s: `${EX}rrf`, p: "broader", o: `${EX}fusion` },
        { s: `${EX}hybrid`, p: "uses_method", o: `${EX}bm25` },
      ]),
    );
    expect(formatOf("fibo.owl")).toBe("rdfxml");
    expect(formatOf("terms.csv")).toBe("csv");
    expect(formatOf("notes.txt")).toBeNull();
  });

  it("read a CSV term list", () => {
    const o = fromCsv(
      'name,kind,type,description,aliases,broader\nMethod,class,,"A way, of doing",,\nuses,predicate,,,,\nBM25,term,method,A ranking function,Okapi BM25,ranking\nranking,term,concept,,,\n',
    );
    expect(o.classes[0]).toMatchObject({ name: "method", description: "A way, of doing" });
    expect(o.terms.find((x) => x.label === "BM25")).toMatchObject({ type: "method", aliases: ["Okapi BM25"] });
    expect(o.links).toEqual([{ s: "BM25", p: "broader", o: "ranking" }]);
    expect(() => fromCsv("label\nx")).toThrow(/name/);
  });

  it("put the ontology into a graph: kept without mentions, replaced by the next version, steering extraction", () => {
    const s = new GraphStore(new DatabaseSync(":memory:"));
    expect(applyOntology(s, fromTriples(TRIPLES))).toEqual({ entities: 4, relations: 2 });
    expect(s.schema().map((x) => x.name)).toEqual(["method", "uses_method"]);
    // nothing mentions them, and they stay
    s.prune();
    expect(s.findByName("RRF")).toMatchObject({ label: "Reciprocal Rank Fusion", imported: true });
    expect(taxonomy(s, () => "x")).toMatch(/rank fusion[\s\S]*Reciprocal Rank Fusion/);
    // the next version replaces what the last one brought in
    applyOntology(s, fromCsv("name,type\nBM25,method\n"));
    expect(s.findByName("RRF")).toBeNull();
    expect(s.findByName("BM25")).toMatchObject({ imported: true });
    expect(s.schema()).toEqual([]);
    // the extraction prompt names the vocabulary's terms a piece mentions
    const p = extractionPrompt("Okapi BM25 ranks documents.", [], null, [{ label: "BM25", type: "method", aliases: ["Okapi BM25"] }]);
    expect(p).toContain("- BM25 (method), also Okapi BM25");
  });

  it("keep class and property hierarchies: types give way to narrower ones, filters include them", () => {
    const o = fromTriples([
      ...TRIPLES,
      t(`${EX}Ranking`, `${RDF}type`, iri(`${OWL}Class`)),
      t(`${EX}Ranking`, `${RDFS}subClassOf`, iri(`${EX}Method`)),
      t(`${EX}Method`, `${RDFS}subClassOf`, iri(`${OWL}Thing`)),
      t(`${EX}ranks`, `${RDF}type`, iri(`${OWL}ObjectProperty`)),
      t(`${EX}ranks`, `${RDFS}subPropertyOf`, iri(`${EX}usesMethod`)),
      t(`${EX}okapi`, `${RDF}type`, iri(`${EX}Ranking`)),
      t(`${EX}okapi`, `${RDFS}label`, lit("Okapi")),
    ]);
    expect(o.classes.find((c) => c.name === "ranking")).toMatchObject({ parent: "method" });
    expect(o.classes.find((c) => c.name === "method")).toMatchObject({ parent: null }); // owl:Thing isn't a class of the file
    expect(o.predicates.find((c) => c.name === "ranks")).toMatchObject({ parent: "uses_method" });
    expect(fromCsv("name,kind,broader\nmethod,class,\nranking,class,method\n").classes[1]).toMatchObject({ name: "ranking", parent: "method" });

    const s = new GraphStore(new DatabaseSync(":memory:"));
    applyOntology(s, o);
    expect(s.ancestors("ranking")).toEqual(["method"]);
    expect(s.subtypes("method").sort()).toEqual(["method", "ranking"]);
    // a type gives way to a narrower one, never to a broader or unrelated one
    s.resolve("BM25", { type: "ranking" });
    expect(s.findByName("BM25")!.type).toBe("ranking");
    s.resolve("BM25", { type: "method" });
    s.resolve("BM25", { type: "person" });
    expect(s.findByName("BM25")!.type).toBe("ranking");
    // filtering by the broader type shows the narrower ones
    expect(
      s
        .entities({ type: "method" })
        .map((e) => e.label)
        .sort(),
    ).toEqual(["BM25", "Okapi", "hybrid search"]);
    expect(s.search("okapi", { type: "method" }).map((e) => e.label)).toEqual(["Okapi"]);
    expect(
      s
        .entities({ type: "ranking" })
        .map((e) => e.label)
        .sort(),
    ).toEqual(["BM25", "Okapi"]);
    // the filter's list: narrower types after their broader one, counted in
    expect(s.typeTree().filter((x) => ["method", "ranking"].includes(x.type))).toEqual([
      { type: "method", n: 1, all: 3, depth: 0 },
      { type: "ranking", n: 2, all: 2, depth: 1 },
    ]);
    // merging keeps the narrower type
    const hy = s.findByName("hybrid search")!;
    expect(s.merge(hy.id, s.findByName("Okapi")!.id).type).toBe("ranking");

    // the prompt, the taxonomy and the export show the hierarchy
    const p = extractionPrompt("x", s.schema(), null);
    expect(p).toContain("ranking (a kind of method)");
    expect(p).toContain("ranks (a kind of uses_method)");
    expect(p).toContain("Pick the most specific one that fits.");
    expect(taxonomy(s, () => "x")).toMatch(/## Types[\s\S]*- \*\*Method\*\*[\s\S]*\n {2}- \*\*Ranking\*\*/);
    const ttl = toTurtle(s);
    expect(ttl).toContain("rdfs:subClassOf kgt:method");
    expect(ttl).toContain("rdfs:subPropertyOf kgp:uses_method");

    // a hand-made schema: a broader term must exist, and cycles don't loop
    s.setSchema([
      { kind: "class", name: "a", label: null, description: null, parent: "b" },
      { kind: "class", name: "b", label: null, description: null, parent: "a" },
      { kind: "class", name: "c", label: null, description: null, parent: "nowhere" },
    ]);
    expect(s.ancestors("a")).toEqual(["b"]);
    expect(s.schema().find((x) => x.name === "c")!.parent).toBeNull();
  });
});
