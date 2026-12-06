// The knowledge graph in a chat turn (ROAD.md M42). With the chat's Library switch on, the things a
// message names (found by name or alias) come with what the graph knows about them: a short part of
// the context with descriptions, main relations and where each was found. Library searches also look
// for their other names, so "RRF" finds passages that only say "Reciprocal Rank Fusion".
import { estimateTokens, type WebSource } from "@myllama/core";
import { sourceUrl } from "./sources.ts";
import { places, type FileName } from "./outputs.ts";
import type { Entity, GraphStore } from "./store.ts";

/** Longest name looked up, in words. */
const MAX_WORDS = 5;
/** How much of a message is looked through. */
const MAX_CHARS = 2000;

/**
 * The entities a text names: each run of up to five words is looked up by name and alias, longest
 * first, so "hybrid search" wins over "search". Names of several words come first, then the ones the
 * library mentions most; at most `max`.
 */
export function namedIn(store: GraphStore, text: string, max = 8, maxChars = MAX_CHARS): Entity[] {
  return named(store, text, max, maxChars).map((x) => x.e);
}

/** namedIn, with the words of the text each entity was found as ("Zürich" for Zurich). */
function named(store: GraphStore, text: string, max: number, maxChars: number): Array<{ e: Entity; as: Set<string> }> {
  const words = [...text.slice(0, maxChars).matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.+&-]*/gu)].map((m) => m[0].replace(/[.'’+&-]+$/, ""));
  const found = new Map<string, { e: Entity; words: number; at: number; as: Set<string> }>();
  let i = 0;
  while (i < words.length) {
    let len = 0;
    for (let n = Math.min(MAX_WORDS, words.length - i); n >= 1; n--) {
      const phrase = words.slice(i, i + n).join(" ");
      if (phrase.length < 2) continue;
      const e = store.findByName(phrase);
      if (!e) continue;
      const had = found.get(e.id);
      if (!had || had.words < n) found.set(e.id, { e, words: n, at: had?.at ?? i, as: had?.as ?? new Set() });
      found.get(e.id)!.as.add(phrase);
      len = n;
      break;
    }
    i += len || 1;
  }
  return [...found.values()]
    .sort((a, b) => b.words - a.words || b.e.mentions - a.e.mentions || a.at - b.at)
    .slice(0, max)
    .map((x) => ({ e: x.e, as: x.as }));
}

/** What an answer's marks show for an entity it names (M43): enough for the card on hover. */
export interface Mark {
  id: string;
  label: string;
  type: string;
  description: string | null;
  /** the names to look for in the text (its name and other names) */
  names: string[];
  places: WebSource[];
  /** its closest relations, as "predicate → other" or "other → predicate" */
  related: Array<{ predicate: string; direction: "out" | "in"; other: string }>;
}

/** The entities an answer names, for marking them in it: whole answers, at most `max`. */
export function marksIn(store: GraphStore, text: string, fileName: (id: number) => string, max = 12): Mark[] {
  return named(store, text, max, 20_000).map(({ e, as }) => ({
    id: e.id,
    label: e.label,
    type: e.type,
    description: e.description,
    // as the text writes it first (another spelling, no accents), then its name and other names
    names: [...as, e.label, ...e.aliases].filter((n, i, all) => n.length >= 2 && all.findIndex((x) => x.toLowerCase() === n.toLowerCase()) === i),
    places: places(store, e.id, 3).map((m) => ({
      title: `${fileName(m.fileId)}${m.page ? `, p. ${m.page}` : ""}`,
      url: sourceUrl(m.fileId, m.page, m.quote),
      snippet: m.quote,
    })),
    related: store.neighbors(e.id, 5).map((r) => ({ predicate: r.predicate, direction: r.direction, other: r.other.label })),
  }));
}

/** Other names of what a search query names, that the query doesn't use already. */
export function otherNames(store: GraphStore, query: string): string[] {
  const q = query.toLowerCase();
  const out = new Set<string>();
  for (const e of namedIn(store, query, 5)) for (const n of [e.label, ...e.aliases]) if (n.length >= 2 && !q.includes(n.toLowerCase())) out.add(n);
  return [...out].slice(0, 8);
}

export interface GraphPart {
  text: string;
  items: Array<{ label: string; tokens: number }>;
  /** where the entities were found, cited in the text as [[g1]], [[g2]]… (the chat numbers them after its other sources) */
  sources: WebSource[];
  entities: string[];
}

const STOP = new Set(
  "what when where which who whom whose why how does did have has had with from into about there their them they then than this that these those will would could should shall may might must also some more most very much many just only your mine ours please tell know show give list next last week today tomorrow yesterday".split(
    " ",
  ),
);

/**
 * The entities a question is about (M45): the ones it names, then the ones its content words find in
 * the graph's names and descriptions (all words first, any of them as a fallback), at most `max`.
 */
export function aboutIn(store: GraphStore, text: string, max = 12): Entity[] {
  const out = namedIn(store, text, max);
  const words = (text.slice(0, MAX_CHARS).match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 4 && !STOP.has(w.toLowerCase()));
  if (words.length) for (const e of store.search(words.slice(0, 12).join(" "), { limit: max })) if (!out.some((x) => x.id === e.id)) out.push(e);
  return out.slice(0, max);
}

/** The context part: one line per entity, within `budget` tokens. Null when the message names nothing the graph knows. `head`: false for a part added under another heading (a project this one reads, M45). */
export function graphPart(store: GraphStore, entities: Entity[], fileName: FileName, budget = 800, withHead = true, quotes = false): GraphPart | null {
  if (!entities.length) return null;
  const head = withHead
    ? [
        "# From the knowledge graph",
        "",
        "What the knowledge graph built from the user's library says about things this message names. Use it where it helps, and cite the places with their numbers, like other sources ([1]). For details and quotes, search the library.",
        "",
        "",
      ].join("\n")
    : "";
  const lines: string[] = [];
  const items: Array<{ label: string; tokens: number }> = [];
  const sources: WebSource[] = [];
  // one source per file and page; its link opens at the first quote found there
  const cite = (title: string, url: string, quote: string): number => {
    let n = sources.findIndex((x) => x.title === title) + 1;
    if (!n) n = sources.push({ title, url, snippet: quote });
    return n;
  };
  let used = estimateTokens(head);
  for (const e of entities) {
    const also = e.aliases.filter((a) => a.toLowerCase() !== e.label.toLowerCase());
    const rels = store
      .neighbors(e.id, 8)
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, 4)
      .map((r) => {
        const p = r.predicate.replace(/_/g, " ");
        return r.direction === "out" ? `${p} ${r.other.label}` : `${r.other.label} ${p} ${e.label}`;
      });
    const before = sources.length;
    const src = places(store, e.id, 2).map((m) => {
      const title = `${fileName(m.fileId)}${m.page ? `, p. ${m.page}` : ""}`;
      const n = cite(title, sourceUrl(m.fileId, m.page, m.quote), m.quote);
      // the assistant (M45) gets what the source says too, so details the graph doesn't keep (amounts, dates) can be answered
      const q = quotes && m.quote ? `: “${m.quote.replace(/\s+/g, " ").trim().slice(0, 240)}”` : "";
      return `${title}${q} [[g${n}]]`;
    });
    const line =
      `- **${e.label}** (${e.type.replace(/_/g, " ")})${also.length ? `, also ${also.slice(0, 3).join(", ")}` : ""}` +
      `${e.description ? `: ${e.description.trim()}${/[.!?]$/.test(e.description.trim()) ? "" : "."}` : "."}` +
      `${rels.length ? ` Relations: ${rels.join("; ")}.` : ""}` +
      `${src.length ? ` Found in ${src.join("; ")}.` : ""}`;
    const t = estimateTokens(line);
    if (used + t > budget) {
      sources.length = before; // its places go with it
      break;
    }
    used += t;
    lines.push(line);
    items.push({ label: e.label, tokens: t });
  }
  return lines.length ? { text: `${head}${lines.join("\n")}`, items, sources, entities: items.map((i) => i.label) } : null;
}
