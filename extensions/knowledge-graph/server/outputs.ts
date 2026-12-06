// What the graph is turned into (ROAD.md M15): a glossary and a taxonomy (Markdown canvas documents
// with sources), a graph snapshot for the `graph` canvas type, and exports (Turtle, JSON-LD, CSV,
// GraphML).
import { BROADER } from "./extract.ts";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { sourceTitle, sourceUrl } from "./sources.ts";
import type { Entity, GraphStore, Mention, Relation } from "./store.ts";

/** A library file's name for citations. */
export type FileName = (fileId: number) => string;

/** "report.pdf" for a library file id; a chat's or document's title for another source. */
export function fileNamer(ctx: Pick<ExtensionContext, "library">): FileName {
  const cache = new Map<number, string>();
  return (id) => {
    let n = cache.get(id);
    if (n === undefined) {
      const f = id >= 0 ? ctx.library.file(id) : null;
      n = sourceTitle(id) ?? (f ? (f.rel.split("/").pop() ?? f.rel) : `file ${id}`);
      cache.set(id, n);
    }
    return n;
  };
}

/** "[name, p. 3](/library/f/12?page=3&q=…)" for a mention: the link opens the file at the quote. */
export function sourceLink(m: Pick<Mention, "fileId" | "page" | "quote">, fileName: FileName): string {
  const name = fileName(m.fileId).replace(/[[\]]/g, "");
  return `[${name}${m.page ? `, p. ${m.page}` : ""}](${sourceUrl(m.fileId, m.page ?? undefined, m.quote)})`;
}

/** The distinct places (file and page) an entity or relation was found, at most `max`. */
export function places(store: GraphStore, id: string, max = 3): Mention[] {
  const seen = new Set<string>();
  return store
    .mentionsOf(id, 50)
    .filter((m) => {
      const k = `${m.fileId}:${m.page ?? ""}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, max);
}

/** The glossary: every term with a description, alphabetical, with its type, other names and sources. */
export function glossary(store: GraphStore, fileName: FileName, title = "Glossary"): string {
  const terms = store
    .entities()
    .filter((e) => e.description)
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
  const out = [`# ${title}`, "", `${terms.length} terms from ${store.stats().files} library files.`, ""];
  let letter = "";
  for (const e of terms) {
    const first = e.label[0]?.toUpperCase() ?? "";
    if (first !== letter && /\p{L}/u.test(first)) {
      letter = first;
      out.push(`## ${letter}`, "");
    }
    const aka = e.aliases.filter((a) => a !== e.label);
    const src = places(store, e.id).map((m) => sourceLink(m, fileName));
    out.push(
      `**${e.label}** *(${e.type.replace(/_/g, " ")})*${aka.length ? `, also ${aka.join(", ")}` : ""}: ${e.description}${src.length ? ` — ${src.join("; ")}` : ""}`,
      "",
    );
  }
  return out.join("\n");
}

/** broader → narrower links from is_a / part_of relations (each child under its first parent). */
function hierarchy(store: GraphStore): {
  children: Map<string, Array<{ id: string; partitive: boolean }>>;
  parent: Map<string, string>;
} {
  const children = new Map<string, Array<{ id: string; partitive: boolean }>>();
  const parent = new Map<string, string>();
  const rels = store
    .relations()
    .filter((r) => BROADER.has(r.predicate))
    .sort((a, b) => b.confidence - a.confidence || b.mentions - a.mentions);
  const ancestorOf = (a: string, b: string): boolean => {
    for (let p: string | undefined = b, n = 0; p && n < 100; p = parent.get(p), n++) if (p === a) return true;
    return false;
  };
  for (const r of rels) {
    if (parent.has(r.source) || ancestorOf(r.source, r.target)) continue; // one parent each, no cycles
    parent.set(r.source, r.target);
    children.set(r.target, [...(children.get(r.target) ?? []), { id: r.source, partitive: r.predicate === "part_of" }]);
  }
  return { children, parent };
}

/** The taxonomy as a nested list: broader terms with the narrower ones (kinds, and parts marked). */
export function taxonomy(store: GraphStore, fileName: FileName, title = "Taxonomy"): string {
  const { children, parent } = hierarchy(store);
  const byId = new Map(store.entities().map((e) => [e.id, e]));
  const out = [`# ${title}`, "", "Broader terms with the narrower ones under them, from the relations “is a” and “part of” (parts are marked).", ""];
  const line = (id: string, depth: number, partitive: boolean) => {
    const e = byId.get(id);
    if (!e || depth > 12) return;
    const src = places(store, id, 1).map((m) => sourceLink(m, fileName));
    out.push(
      `${"  ".repeat(depth)}- ${partitive ? "part: " : ""}**${e.label}**${e.description ? ` — ${e.description}` : ""}${src.length ? ` (${src[0]})` : ""}`,
    );
    for (const c of (children.get(id) ?? []).sort((a, b) => (byId.get(a.id)?.label ?? "").localeCompare(byId.get(b.id)?.label ?? "")))
      line(c.id, depth + 1, c.partitive);
  };
  const roots = [...children.keys()].filter((id) => !parent.has(id));
  // grouped by type of the root
  const byType = new Map<string, string[]>();
  for (const r of roots) {
    const t = byId.get(r)?.type ?? "concept";
    byType.set(t, [...(byType.get(t) ?? []), r]);
  }
  for (const [type, ids] of [...byType].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.push(`## ${type.replace(/_/g, " ")}`, "");
    for (const id of ids.sort((a, b) => (byId.get(a)?.label ?? "").localeCompare(byId.get(b)?.label ?? ""))) line(id, 0, false);
    out.push("");
  }
  if (!roots.length) out.push("No “is a” or “part of” relations were found yet.");
  out.push(...typeTree(store));
  return out.join("\n");
}

/** The schema's class hierarchy (M16), with how many entities each type has, the narrower ones counted in; empty without one. */
function typeTree(store: GraphStore): string[] {
  const classes = new Map(store.schema().flatMap((t) => (t.kind === "class" ? [[t.name, t] as const] : [])));
  if (![...classes.values()].some((c) => c.parent)) return [];
  const out = [
    "",
    "## Types",
    "",
    "The types of the schema, the narrower ones under the broader ones, with how many entities each has (the narrower ones counted in).",
    "",
  ];
  for (const t of store.typeTree()) {
    const c = classes.get(t.type);
    out.push(`${"  ".repeat(t.depth)}- **${c?.label ?? t.type.replace(/_/g, " ")}**${c?.description ? ` — ${c.description}` : ""} (${t.all})`);
  }
  return out;
}

export interface GraphNode {
  id: string;
  label: string;
  type: string;
  description: string | null;
  mentions: number;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  predicate: string;
  confidence: number;
}

/** The JSON a `graph` canvas document holds. */
export interface GraphDoc {
  version: 1;
  title: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const node = (e: Entity): GraphNode => ({
  id: e.id,
  label: e.label,
  type: e.type,
  description: e.description,
  mentions: e.mentions,
});
const edge = (r: Relation): GraphEdge => ({
  id: r.id,
  source: r.source,
  target: r.target,
  predicate: r.predicate,
  confidence: r.confidence,
});

/**
 * A snapshot for the canvas: the `limit` most mentioned entities (of the given types) and the
 * relations between them; around one entity, its neighbourhood instead.
 */
export function graphDoc(store: GraphStore, o: { title?: string; types?: string[]; limit?: number; around?: string } = {}): GraphDoc {
  let nodes: Entity[];
  if (o.around) {
    const center = store.entity(o.around);
    nodes = center ? [center, ...store.neighbors(center.id, o.limit ?? 60).map((n) => n.other)] : [];
  } else {
    nodes = store
      .entities()
      .filter((e) => !o.types?.length || o.types.includes(e.type))
      .slice(0, o.limit ?? 150);
  }
  const ids = new Set(nodes.map((n) => n.id));
  const uniq = [...new Map(nodes.map((n) => [n.id, n])).values()];
  return {
    version: 1,
    title: o.title ?? "Knowledge graph",
    nodes: uniq.map(node),
    edges: store
      .relations()
      .filter((r) => ids.has(r.source) && ids.has(r.target))
      .map(edge),
  };
}

// ---------- exports

const BASE = "urn:myllama:kg:";
const turtleString = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
const local = (s: string) => s.replace(/[^A-Za-z0-9_]/g, "_");

/**
 * RDF Turtle: the schema's classes and predicates (with rdfs:subClassOf / subPropertyOf), entities as
 * skos:Concept with labels and types, relations as properties, broader as skos:broader.
 */
export function toTurtle(store: GraphStore): string {
  const out = [
    `@prefix kg: <${BASE}> .`,
    `@prefix kgt: <${BASE}type:> .`,
    `@prefix kgp: <${BASE}p:> .`,
    "@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .",
    "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .",
    "@prefix skos: <http://www.w3.org/2004/02/skos/core#> .",
    "",
  ];
  // the schema's classes and predicates, with their broader ones (M16)
  for (const t of store.schema()) {
    const [pre, kind, sub] = t.kind === "class" ? ["kgt", "rdfs:Class", "rdfs:subClassOf"] : ["kgp", "rdf:Property", "rdfs:subPropertyOf"];
    const lines = [`${pre}:${local(t.name)} a ${kind}`, `  rdfs:label ${turtleString(t.label ?? t.name.replace(/_/g, " "))}`];
    if (t.description) lines.push(`  rdfs:comment ${turtleString(t.description)}`);
    if (t.parent) lines.push(`  ${sub} ${pre}:${local(t.parent)}`);
    out.push(`${lines.join(" ;\n")} .`);
  }
  if (store.schema().length) out.push("");
  for (const e of store.entities()) {
    const lines = [`kg:${e.id} a skos:Concept, kgt:${local(e.type)}`, `  skos:prefLabel ${turtleString(e.label)}`];
    for (const a of e.aliases.filter((a) => a !== e.label)) lines.push(`  skos:altLabel ${turtleString(a)}`);
    if (e.description) lines.push(`  skos:definition ${turtleString(e.description)}`);
    out.push(`${lines.join(" ;\n")} .`);
  }
  out.push("");
  for (const r of store.relations()) out.push(`kg:${r.source} ${BROADER.has(r.predicate) ? "skos:broader" : `kgp:${local(r.predicate)}`} kg:${r.target} .`);
  return `${out.join("\n")}\n`;
}

/** JSON-LD with the same vocabulary as the Turtle export. */
export function toJsonLd(store: GraphStore): string {
  const out = store.entities().map((e) => {
    const o: Record<string, unknown> = {
      "@id": `kg:${e.id}`,
      "@type": ["skos:Concept", `kgt:${local(e.type)}`],
      "skos:prefLabel": e.label,
    };
    const aka = e.aliases.filter((a) => a !== e.label);
    if (aka.length) o["skos:altLabel"] = aka;
    if (e.description) o["skos:definition"] = e.description;
    return o;
  });
  const byId = new Map(out.map((o) => [o["@id"] as string, o]));
  const schema = store.schema().map((t) => {
    const [pre, kind, sub] = t.kind === "class" ? ["kgt", "rdfs:Class", "rdfs:subClassOf"] : ["kgp", "rdf:Property", "rdfs:subPropertyOf"];
    return {
      "@id": `${pre}:${local(t.name)}`,
      "@type": kind,
      "rdfs:label": t.label ?? t.name.replace(/_/g, " "),
      ...(t.description ? { "rdfs:comment": t.description } : {}),
      ...(t.parent ? { [sub]: { "@id": `${pre}:${local(t.parent)}` } } : {}),
    };
  });
  for (const r of store.relations()) {
    const o = byId.get(`kg:${r.source}`);
    if (!o) continue;
    const p = BROADER.has(r.predicate) ? "skos:broader" : `kgp:${local(r.predicate)}`;
    o[p] = [...((o[p] as unknown[]) ?? []), { "@id": `kg:${r.target}` }];
  }
  return JSON.stringify(
    {
      "@context": {
        kg: BASE,
        kgt: `${BASE}type:`,
        kgp: `${BASE}p:`,
        skos: "http://www.w3.org/2004/02/skos/core#",
        rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
        rdfs: "http://www.w3.org/2000/01/rdf-schema#",
      },
      "@graph": [...schema, ...out],
    },
    null,
    2,
  );
}

const csvCell = (s: string | number | null) => {
  const v = s === null ? "" : String(s);
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

/** Two tables in one file: entities, then relations (by label). */
export function toCsv(store: GraphStore): {
  entities: string;
  relations: string;
} {
  const ents = store.entities();
  const label = new Map(ents.map((e) => [e.id, e.label]));
  return {
    entities: [
      ["id", "label", "type", "aliases", "description", "mentions"],
      ...ents.map((e) => [e.id, e.label, e.type, e.aliases.filter((a) => a !== e.label).join("; "), e.description, e.mentions]),
    ]
      .map((r) => r.map(csvCell).join(","))
      .join("\n"),
    relations: [
      ["source", "predicate", "target", "confidence", "mentions"],
      ...store.relations().map((r) => [label.get(r.source) ?? r.source, r.predicate, label.get(r.target) ?? r.target, r.confidence, r.mentions]),
    ]
      .map((r) => r.map(csvCell).join(","))
      .join("\n"),
  };
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** GraphML (yEd, Gephi, Cytoscape desktop). */
export function toGraphMl(store: GraphStore): string {
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
    '  <key id="label" for="node" attr.name="label" attr.type="string"/>',
    '  <key id="type" for="node" attr.name="type" attr.type="string"/>',
    '  <key id="description" for="node" attr.name="description" attr.type="string"/>',
    '  <key id="predicate" for="edge" attr.name="predicate" attr.type="string"/>',
    '  <key id="confidence" for="edge" attr.name="confidence" attr.type="double"/>',
    '  <graph id="kg" edgedefault="directed">',
  ];
  for (const e of store.entities())
    out.push(
      `    <node id="${e.id}"><data key="label">${xml(e.label)}</data><data key="type">${xml(e.type)}</data>${e.description ? `<data key="description">${xml(e.description)}</data>` : ""}</node>`,
    );
  for (const r of store.relations())
    out.push(
      `    <edge id="${r.id}" source="${r.source}" target="${r.target}"><data key="predicate">${xml(r.predicate)}</data><data key="confidence">${r.confidence}</data></edge>`,
    );
  out.push("  </graph>", "</graphml>");
  return `${out.join("\n")}\n`;
}
