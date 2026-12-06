// RDF parsers for the knowledge graph's ontology import (ROAD.md M16), provided as the `rdf` contract
// so neither the core nor the knowledge graph depends on them: n3 for Turtle, N-Triples, TriG and
// N-Quads, rdfxml-streaming-parser for RDF/XML, jsonld for JSON-LD. Nothing is fetched from the web:
// JSON-LD documents that name a remote @context are refused.
import { defineExtension, type RdfFormat, type RdfParser, type RdfTerm, type RdfTriple } from "@myllama/extension-api/server";
import jsonld from "jsonld";
import { Parser, type Quad, type Term } from "n3";
import { RdfXmlParser } from "rdfxml-streaming-parser";

const FORMATS: RdfFormat[] = ["turtle", "ntriples", "trig", "nquads", "rdfxml", "jsonld"];
const N3_FORMAT: Partial<Record<RdfFormat, string>> = {
  turtle: "text/turtle",
  ntriples: "application/n-triples",
  trig: "application/trig",
  nquads: "application/n-quads",
};

/** At most this many triples from one file. */
const MAX_TRIPLES = 500_000;

function term(t: Pick<Term, "termType" | "value"> & { language?: string; datatype?: { value: string } }): RdfTerm {
  if (t.termType === "Literal") {
    const dt = t.datatype?.value;
    return {
      type: "literal",
      value: t.value,
      ...(t.language ? { lang: t.language } : {}),
      ...(dt && !dt.endsWith("#string") && !dt.endsWith("#langString") ? { datatype: dt } : {}),
    };
  }
  return t.termType === "BlankNode" ? { type: "blank", value: `_:${t.value}` } : { type: "iri", value: t.value };
}

function triple(q: Pick<Quad, "subject" | "predicate" | "object">): RdfTriple {
  return { s: term(q.subject as Term), p: q.predicate.value, o: term(q.object as Term & { language?: string; datatype?: { value: string } }) };
}

function capped(out: RdfTriple[]): void {
  if (out.length > MAX_TRIPLES) throw new Error(`the file has more than ${MAX_TRIPLES.toLocaleString("en")} triples`);
}

function parseN3(text: string, format: string, baseIri?: string): RdfTriple[] {
  const out: RdfTriple[] = [];
  for (const q of new Parser({ format, ...(baseIri ? { baseIRI: baseIri } : {}) }).parse(text)) {
    out.push(triple(q));
    capped(out);
  }
  return out;
}

function parseRdfXml(text: string, baseIri?: string): Promise<RdfTriple[]> {
  return new Promise((resolve, reject) => {
    const out: RdfTriple[] = [];
    const p = new RdfXmlParser({ baseIRI: baseIri ?? "urn:myllama:import" });
    p.on("data", (q: Quad) => {
      out.push(triple(q));
      if (out.length > MAX_TRIPLES) p.destroy(new Error(`the file has more than ${MAX_TRIPLES.toLocaleString("en")} triples`));
    });
    p.on("error", reject);
    p.on("end", () => resolve(out));
    p.write(text);
    p.end();
  });
}

async function parseJsonLd(text: string, baseIri?: string): Promise<RdfTriple[]> {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new Error(`not JSON: ${(e as Error).message}`);
  }
  // contexts are never loaded from the web: a document must carry its @context inline
  let refused: string | null = null;
  const noRemote = async (url: string): Promise<never> => {
    refused = url;
    throw new Error(`not fetched: ${url}`);
  };
  let nquads: string;
  try {
    nquads = (await jsonld.toRDF(doc as jsonld.JsonLdDocument, {
      format: "application/n-quads",
      documentLoader: noRemote as unknown as jsonld.Options.DocLoader["documentLoader"],
      ...(baseIri ? { base: baseIri } : {}),
    })) as unknown as string;
  } catch (e) {
    if (refused) throw new Error(`JSON-LD contexts aren't fetched from the web (${refused}); put the @context into the file`);
    throw e;
  }
  return parseN3(nquads, "application/n-quads");
}

export const rdf: RdfParser = {
  formats: FORMATS,
  async parse(text, format, baseIri) {
    if (format === "rdfxml") return parseRdfXml(text, baseIri);
    if (format === "jsonld") return parseJsonLd(text, baseIri);
    const f = N3_FORMAT[format];
    if (!f) throw new Error(`unknown RDF format "${format}"`);
    return parseN3(text, f, baseIri);
  },
};

export default defineExtension({
  init(ctx) {
    ctx.provide("rdf", rdf);
  },
});
