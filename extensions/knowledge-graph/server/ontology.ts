// Ontologies and vocabularies for the knowledge graph (ROAD.md M16). An imported file becomes the
// graph's schema (its classes and predicates steer extraction) and its terms become entities the
// graph keeps even where no file mentions them, so extraction finds them under your names. RDF files
// are read through the `rdf` contract (the rdf extension); CSV term lists are read here.
import type { RdfFormat, RdfTerm, RdfTriple } from "@myllama/extension-api/server";
import { normPredicate, normType, type GraphStore, type SchemaTerm } from "./store.ts";

export interface OntologyTerm {
  /** the IRI (or, from a CSV, the name) that links to it */
  id: string;
  label: string;
  aliases: string[];
  type: string;
  description: string | null;
}

export interface Ontology {
  classes: SchemaTerm[];
  predicates: SchemaTerm[];
  terms: OntologyTerm[];
  /** relations between terms, by their ids, with a predicate name */
  links: Array<{ s: string; p: string; o: string }>;
}

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const OWL = "http://www.w3.org/2002/07/owl#";
const SKOS = "http://www.w3.org/2004/02/skos/core#";
const DC = ["http://purl.org/dc/terms/", "http://purl.org/dc/elements/1.1/"];

const LABEL = [`${SKOS}prefLabel`, `${RDFS}label`, ...DC.map((d) => `${d}title`), "http://schema.org/name", "https://schema.org/name"];
const ALT = [`${SKOS}altLabel`, `${SKOS}hiddenLabel`];
const DEFINITION = [`${SKOS}definition`, `${RDFS}comment`, ...DC.map((d) => `${d}description`), `${SKOS}scopeNote`];
const CLASS = [`${OWL}Class`, `${RDFS}Class`];
const PROPERTY = [`${OWL}ObjectProperty`, `${RDF}Property`];
/** never imported as terms: the vocabulary's own machinery */
const SKIP_TYPES = new Set([
  ...CLASS,
  ...PROPERTY,
  `${OWL}DatatypeProperty`,
  `${OWL}AnnotationProperty`,
  `${OWL}Ontology`,
  `${SKOS}ConceptScheme`,
  `${OWL}Restriction`,
]);

/** A file's format from its name (or null: not one we read). */
export function formatOf(fileName: string): RdfFormat | "csv" | null {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  const by: Record<string, RdfFormat | "csv"> = {
    ttl: "turtle",
    turtle: "turtle",
    n3: "turtle",
    nt: "ntriples",
    trig: "trig",
    nq: "nquads",
    rdf: "rdfxml",
    owl: "rdfxml",
    xml: "rdfxml",
    jsonld: "jsonld",
    json: "jsonld",
    csv: "csv",
  };
  return by[ext] ?? null;
}

/** "http://example.org/onto#hasPart" → "hasPart" */
function localName(iri: string): string {
  return decodeURIComponent(iri.replace(/[#/]$/, "").split(/[#/]/).pop() ?? iri);
}

/** "hasPart" → "has Part"; "has_part" → "has part" */
function words(s: string): string {
  return s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
}

/**
 * The ontology in a list of triples: OWL and RDFS classes and properties (with their broader ones,
 * rdfs:subClassOf and subPropertyOf), SKOS concepts and instances of the classes.
 */
export function fromTriples(triples: RdfTriple[], lang = "en"): Ontology {
  const by = new Map<string, RdfTriple[]>();
  for (const t of triples) if (t.s.type !== "literal") by.set(t.s.value, [...(by.get(t.s.value) ?? []), t]);
  const types = (s: string) => (by.get(s) ?? []).filter((t) => t.p === `${RDF}type` && t.o.type === "iri").map((t) => t.o.value);
  const literals = (s: string, ps: string[]) => {
    type Lit = { l: Extract<RdfTerm, { type: "literal" }>; p: number };
    const all: Lit[] = (by.get(s) ?? []).filter((t) => ps.includes(t.p) && t.o.type === "literal").map((t) => ({ l: t.o as Lit["l"], p: ps.indexOf(t.p) }));
    // the user's language first, then none, then any; within that, the predicates in the order given
    const rank = (x: Lit) => (x.l.lang?.toLowerCase().startsWith(lang) ? 0 : !x.l.lang ? 1 : 2);
    return all.sort((a, b) => rank(a) - rank(b) || a.p - b.p).map((x) => x.l.value.trim());
  };
  const label = (s: string) => literals(s, LABEL)[0] ?? words(localName(s));
  const describe = (s: string) => literals(s, DEFINITION)[0] ?? null;

  const classIris = new Set([...by.keys()].filter((s) => types(s).some((t) => CLASS.includes(t)) && s !== `${OWL}Thing`));
  const propIris = new Set([...by.keys()].filter((s) => types(s).some((t) => PROPERTY.includes(t))));
  // the broader class or property, when it is in the file too (the first by name, when there are several)
  const parentOf = (s: string, p: string, among: Set<string>) =>
    (by.get(s) ?? [])
      .filter((t) => t.p === p && t.o.type === "iri" && among.has(t.o.value) && t.o.value !== s)
      .map((t) => t.o.value)
      .sort()[0];
  const classes: SchemaTerm[] = [...classIris].map((c) => {
    const p = parentOf(c, `${RDFS}subClassOf`, classIris);
    return { kind: "class", name: normType(label(c)), label: label(c), description: describe(c), parent: p ? normType(label(p)) : null };
  });
  const predicates: SchemaTerm[] = [...propIris].map((x) => {
    const p = parentOf(x, `${RDFS}subPropertyOf`, propIris);
    return { kind: "predicate", name: normPredicate(label(x)), label: label(x), description: describe(x), parent: p ? normPredicate(label(p)) : null };
  });
  const predName = new Map([...propIris].map((p) => [p, normPredicate(label(p))]));

  // terms: SKOS concepts and instances of the imported classes
  const terms: OntologyTerm[] = [];
  for (const s of by.keys()) {
    if (classIris.has(s) || propIris.has(s)) continue;
    const ts = types(s);
    if (ts.some((t) => SKIP_TYPES.has(t))) continue;
    const ofClass = ts.find((t) => classIris.has(t));
    const concept = ts.includes(`${SKOS}Concept`);
    if (!ofClass && !concept) continue;
    const name = label(s);
    terms.push({
      id: s,
      label: name,
      aliases: [...new Set([...literals(s, LABEL).slice(1), ...literals(s, ALT)])].filter((a) => a.toLowerCase() !== name.toLowerCase()),
      type: ofClass ? normType(label(ofClass)) : "concept",
      description: describe(s),
    });
  }
  const known = new Set(terms.map((t) => t.id));
  const links: Ontology["links"] = [];
  for (const t of triples) {
    if (t.o.type === "literal" || !known.has(t.s.value) || !known.has(t.o.value)) continue;
    if (t.p === `${SKOS}broader` || t.p === `${SKOS}broaderTransitive`) links.push({ s: t.s.value, p: "broader", o: t.o.value });
    else if (t.p === `${SKOS}narrower` || t.p === `${SKOS}narrowerTransitive`) links.push({ s: t.o.value, p: "broader", o: t.s.value });
    else if (t.p === `${SKOS}related`) links.push({ s: t.s.value, p: "related_to", o: t.o.value });
    else if (predName.has(t.p)) links.push({ s: t.s.value, p: predName.get(t.p)!, o: t.o.value });
  }
  return { classes, predicates, terms, links };
}

/** One CSV line into cells (quotes and doubled quotes). */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === "," || c === ";" || c === "\t") {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/**
 * A CSV term list. Columns by header: `name` (required), `kind` (class, predicate or term; default
 * term), `type` (a term's class), `description`, `aliases` (separated by |), `broader` (a term's
 * broader term, or a class's or predicate's broader one, by name).
 */
export function fromCsv(text: string): Ontology {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#"));
  const head = cells(lines[0] ?? "").map((h) => h.toLowerCase());
  const col = (row: string[], name: string) => {
    const i = head.indexOf(name);
    return i >= 0 ? (row[i] ?? "").trim() : "";
  };
  if (!head.includes("name")) throw new Error("the CSV needs a header row with a `name` column (and optionally kind, type, description, aliases, broader)");
  const o: Ontology = { classes: [], predicates: [], terms: [], links: [] };
  for (const line of lines.slice(1)) {
    const row = cells(line);
    const name = col(row, "name");
    if (!name) continue;
    const kind = col(row, "kind").toLowerCase() || "term";
    const description = col(row, "description") || null;
    const broader = col(row, "broader");
    if (kind === "class") o.classes.push({ kind: "class", name: normType(name), label: name, description, parent: broader ? normType(broader) : null });
    else if (kind === "predicate")
      o.predicates.push({ kind: "predicate", name: normPredicate(name), label: name, description, parent: broader ? normPredicate(broader) : null });
    else {
      o.terms.push({
        id: name,
        label: name,
        aliases: col(row, "aliases")
          .split("|")
          .map((a) => a.trim())
          .filter(Boolean),
        type: normType(col(row, "type") || "concept"),
        description,
      });
      if (broader) o.links.push({ s: name, p: "broader", o: broader });
    }
  }
  const ids = new Set(o.terms.map((t) => t.id));
  o.links = o.links.filter((l) => ids.has(l.o));
  return o;
}

/**
 * Put an ontology into a graph: its classes and predicates become the schema, its terms entities the
 * graph keeps, its links their relations. What an earlier ontology brought in and no file mentions goes.
 */
export function applyOntology(store: GraphStore, o: Ontology): { entities: number; relations: number } {
  return store.tx(() => {
    store.clearImported();
    store.setSchema([...o.classes, ...o.predicates]);
    const ids = new Map<string, string>();
    for (const t of o.terms) {
      const e = store.resolve(t.label, { type: t.type, description: t.description, aliases: t.aliases });
      store.markImported(e.id);
      ids.set(t.id, e.id);
    }
    let relations = 0;
    for (const l of o.links) {
      const s = ids.get(l.s);
      const t = ids.get(l.o);
      if (!s || !t) continue;
      const r = store.relate(s, l.p, t, 1);
      if (r) {
        store.markImported(r.id);
        relations++;
      }
    }
    return { entities: ids.size, relations };
  });
}
