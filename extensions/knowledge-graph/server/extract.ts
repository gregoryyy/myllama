// Extraction (ROAD.md M15): a library file's text in pieces, one model pass per piece that names the
// entities and relations in it, and grounding: only what is found word for word in the piece is kept,
// with its character range in the file and its page.
import { firstJson } from "@myllama/common/jsonReply";
import type { SchemaTerm } from "./store.ts";

export interface Piece {
  /** character range in the file's text */
  start: number;
  end: number;
  text: string;
}

/** Entity types offered when no schema is given (GAPS.md G10: a starter set, extended by the model). */
export const STARTER_TYPES = ["person", "organization", "place", "concept", "method", "technology", "product", "standard", "document", "event", "metric"];

/** Predicates offered when no schema is given. is_a and part_of build the taxonomy. */
export const STARTER_PREDICATES = [
  "is_a",
  "part_of",
  "uses",
  "depends_on",
  "produces",
  "measures",
  "extends",
  "alternative_to",
  "created_by",
  "located_in",
  "related_to",
];

/** The predicates that make the taxonomy (SKOS broader: generic and partitive). */
export const BROADER = new Set(["is_a", "subclass_of", "instance_of", "type_of", "kind_of", "part_of", "broader"]);

const PAGE = /<!-- page (\d+) -->/g;

/** The page a character offset is on, from the <!-- page N --> markers before it (null: no markers). */
export function pageAt(text: string, offset: number): number | null {
  let page: number | null = null;
  for (const m of text.matchAll(PAGE)) {
    if (m.index > offset) break;
    page = Number(m[1]);
  }
  return page;
}

/** The text in pieces of about `size` characters, cut at paragraph breaks where it can be. */
export function pieces(text: string, size = 6000): Piece[] {
  const out: Piece[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const para = text.lastIndexOf("\n\n", end);
      const line = text.lastIndexOf("\n", end);
      const sentence = text.lastIndexOf(". ", end);
      end = para > start + size / 2 ? para : line > start + size / 2 ? line : sentence > start + size / 2 ? sentence + 1 : end;
    }
    const piece = text.slice(start, end);
    // page markers alone aren't worth a model call
    if (piece.replace(PAGE, "").trim().length > 40) out.push({ start, end, text: piece });
    start = end;
  }
  return out;
}

export interface Extracted {
  entities: Array<{
    name: string;
    type: string;
    description: string | null;
    aliases: string[];
  }>;
  relations: Array<{
    source: string;
    predicate: string;
    target: string;
    evidence: string | null;
  }>;
}

/**
 * The instructions for one piece. With a schema, only its classes and predicates are allowed; `known`
 * are terms of an imported vocabulary (M16) the piece names, whose names and types the model keeps.
 */
export function extractionPrompt(
  piece: string,
  schema: SchemaTerm[],
  title: string | null,
  known: Array<{ label: string; type: string; aliases: string[] }> = [],
): string {
  const classes = schema.filter((t) => t.kind === "class");
  const predicates = schema.filter((t) => t.kind === "predicate");
  const list = (ts: SchemaTerm[]) =>
    ts
      .map((t) => {
        const notes = [t.parent ? `a kind of ${t.parent}` : "", t.description ?? ""].filter(Boolean);
        return `${t.name}${notes.length ? ` (${notes.join("; ")})` : ""}`;
      })
      .join(", ");
  // with a hierarchy (M16): the narrowest type or predicate that fits
  const specific = (ts: SchemaTerm[]) => (ts.some((t) => t.parent) ? " Pick the most specific one that fits." : "");
  const types = classes.length
    ? `Use only these types: ${list(classes)}.${specific(classes)}`
    : `Types, for example: ${STARTER_TYPES.join(", ")}. Use another single word if none fits.`;
  const preds = predicates.length
    ? `Use only these predicates: ${list(predicates)}.${specific(predicates)}`
    : `Predicates in snake_case, for example: ${STARTER_PREDICATES.join(", ")}. Use is_a for "X is a kind of Y" and part_of for "X is part of Y".`;
  const vocab = known.length
    ? `\nTerms from the user's vocabulary that this text names. When the text means one of them, use its name and type exactly as given here:\n${known
        .map((k) => `- ${k.label} (${k.type})${k.aliases.length ? `, also ${k.aliases.slice(0, 4).join(", ")}` : ""}`)
        .join("\n")}\n`
    : "";
  return `Extract a knowledge graph from the text below${title ? `, part of the document "${title}"` : ""}.

Entities: the named things and the important terms the text talks about (people, organizations, places, concepts, methods, technologies, products…), not every noun. Use each entity's name exactly as it is written in the text. Give a one-sentence description taken from what the text says, or null. List other names the text uses for the same thing (abbreviations, short forms) as aliases.
${types}
${vocab}
Relations: facts the text states between two of your entities. "evidence" is a short quote, copied word for word from the text, that states the fact.
${preds}

Reply with JSON only:
{"entities":[{"name":"…","type":"…","description":"…","aliases":["…"]}],"relations":[{"source":"…","predicate":"…","target":"…","evidence":"…"}]}

Text:
"""
${piece.replace(PAGE, "")}
"""`;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** The entities and relations in a model's reply (empty when it isn't JSON of that shape). */
export function parseExtraction(reply: string): Extracted {
  const got = firstJson(reply, (v) => (v && typeof v === "object" && ("entities" in v || "relations" in v) ? (v as Record<string, unknown>) : undefined));
  const ents = Array.isArray(got?.entities) ? got.entities : [];
  const rels = Array.isArray(got?.relations) ? got.relations : [];
  return {
    entities: ents.flatMap((e: unknown) => {
      const o = (e ?? {}) as Record<string, unknown>;
      const name = str(o.name);
      if (!name || name.length > 200) return [];
      const description = str(o.description);
      return [
        {
          name,
          type: str(o.type) || "concept",
          description: description && description.toLowerCase() !== "null" ? description : null,
          aliases: Array.isArray(o.aliases) ? o.aliases.map(str).filter((a) => a && a !== name && a.length <= 200) : [],
        },
      ];
    }),
    relations: rels.flatMap((r: unknown) => {
      const o = (r ?? {}) as Record<string, unknown>;
      const source = str(o.source);
      const target = str(o.target);
      const predicate = str(o.predicate);
      return source && target && predicate ? [{ source, predicate, target, evidence: str(o.evidence) || null }] : [];
    }),
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a name occurs in a text as a whole word (case-insensitive; any whitespace between words). */
export function occurrences(text: string, name: string, max = 20): Array<{ start: number; end: number }> {
  const words = name.trim().split(/\s+/).map(escape);
  if (!words.length || !words[0]) return [];
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${words.join("\\s+")}(?![\\p{L}\\p{N}])`, "giu");
  const out: Array<{ start: number; end: number }> = [];
  for (const m of text.matchAll(re)) {
    out.push({ start: m.index, end: m.index + m[0].length });
    if (out.length >= max) break;
  }
  return out;
}

/** Where a quote occurs in a text, ignoring case, whitespace and quote marks (null: it doesn't). */
export function findQuote(text: string, quote: string): { start: number; end: number } | null {
  const q = quote.replace(/^["'“”‘’]+|["'“”‘’.…]+$/g, "").trim();
  if (q.length < 8) return null;
  const parts = q.split(/\s+/).map((w) => escapeRe(w).replace(/["'“”‘’]/g, "[\"'“”‘’]"));
  const m = new RegExp(parts.join("\\s+"), "iu").exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

/** A sentence-sized quote around a range (for a mention found by name). */
export function around(text: string, start: number, end: number, width = 160): string {
  const s = Math.max(0, start - width / 2);
  const e = Math.min(text.length, end + width / 2);
  return `${s > 0 ? "…" : ""}${text.slice(s, e).replace(PAGE, " ").replace(/\s+/g, " ").trim()}${e < text.length ? "…" : ""}`;
}
