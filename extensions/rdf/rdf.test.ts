import { describe, expect, it } from "vitest";
import { rdf } from "./server/index.ts";

const SKOS = "http://www.w3.org/2004/02/skos/core#";

describe("rdf parsers", () => {
  it("read Turtle, with labels and languages", async () => {
    const t = await rdf.parse(
      `@prefix skos: <${SKOS}> . @prefix ex: <http://example.org/> .
       ex:rrf a skos:Concept ; skos:prefLabel "Reciprocal Rank Fusion"@en ; skos:altLabel "RRF" ; skos:broader ex:fusion .`,
      "turtle",
    );
    expect(t).toHaveLength(4);
    expect(t.find((x) => x.p === `${SKOS}prefLabel`)!.o).toEqual({ type: "literal", value: "Reciprocal Rank Fusion", lang: "en" });
    expect(t.find((x) => x.p === `${SKOS}broader`)!.o).toEqual({ type: "iri", value: "http://example.org/fusion" });
  });

  it("read RDF/XML", async () => {
    const t = await rdf.parse(
      `<?xml version="1.0"?>
       <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:rdfs="http://www.w3.org/2000/01/rdf-schema#" xmlns:owl="http://www.w3.org/2002/07/owl#">
         <owl:Class rdf:about="http://example.org/Method"><rdfs:label>Method</rdfs:label></owl:Class>
       </rdf:RDF>`,
      "rdfxml",
    );
    expect(t.map((x) => x.o.value).sort()).toEqual(["Method", "http://www.w3.org/2002/07/owl#Class"]);
  });

  it("read JSON-LD with an inline context, and never fetch one from the web", async () => {
    const t = await rdf.parse(
      JSON.stringify({ "@context": { skos: SKOS }, "@id": "http://example.org/bm25", "@type": "skos:Concept", "skos:prefLabel": "BM25" }),
      "jsonld",
    );
    expect(t).toHaveLength(2);
    await expect(rdf.parse(JSON.stringify({ "@context": "https://example.org/context.jsonld", "@id": "x" }), "jsonld")).rejects.toThrow(
      /aren't fetched from the web/,
    );
  });

  it("says what's wrong with a broken file", async () => {
    await expect(rdf.parse("this is not turtle .", "turtle")).rejects.toThrow();
    await expect(rdf.parse("{", "jsonld")).rejects.toThrow(/not JSON/);
  });
});
