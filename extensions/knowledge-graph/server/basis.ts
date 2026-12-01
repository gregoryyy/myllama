// What deep research starts from (ROAD.md M17): a part of a knowledge graph, picked by what the
// research is for. A project keeps its default in knowledge-graph.yaml (graph, snapshot, entity
// types, predicates, files and how many steps around the entities a question names); a run can
// choose another. The part goes to the planner, which anchors sub-questions on its entities, and to
// the report, which cites its places like library passages.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { sourceUrl } from "./sources.ts";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { writeAtomic } from "@myllama/common/atomicWrite";
import { estimateTokens, type GraphSelection, type WebSource } from "@myllama/core";
import { namedIn } from "./context.ts";
import type { FileName } from "./outputs.ts";
import { normPredicate, type Entity, type GraphStore } from "./store.ts";

/** Steps around the named entities, and how many entities, when a selection doesn't say. */
export const DEFAULT_HOPS = 1;
export const DEFAULT_LIMIT = 30;
/** How long the part may be (tokens). */
const BUDGET = 2500;

export const Selection = z.looseObject({
  graph: z.string().max(80).nullable().optional(),
  snapshot: z.string().max(80).nullable().optional(),
  types: z.array(z.string().max(60)).max(50).optional(),
  predicates: z.array(z.string().max(60)).max(50).optional(),
  files: z.array(z.string().max(300)).max(50).optional(),
  hops: z.number().int().min(0).max(2).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

/** projects/<id>/knowledge-graph.yaml, relative to the myllama home. */
export const projectFile = (projectId: string) => `projects/${projectId}/knowledge-graph.yaml`;

/** A project's default (`research:` in its knowledge-graph.yaml); {} when it has none or the file can't be read. */
export function readProjectSelection(home: string, projectId: string): GraphSelection {
  const path = join(home, projectFile(projectId));
  if (!existsSync(path)) return {};
  try {
    const doc = (parse(readFileSync(path, "utf8")) ?? {}) as Record<string, unknown>;
    const r = Selection.safeParse(doc.research ?? {});
    return r.success ? clean(r.data) : {};
  } catch {
    return {};
  }
}

/** Save a project's default, keeping the rest of the file. */
export function writeProjectSelection(home: string, projectId: string, sel: GraphSelection): GraphSelection {
  const path = join(home, projectFile(projectId));
  let doc: Record<string, unknown> = {};
  try {
    if (existsSync(path)) doc = (parse(readFileSync(path, "utf8")) ?? {}) as Record<string, unknown>;
  } catch {
    // an unreadable file is replaced
  }
  const research = clean(sel);
  mkdirSync(dirname(path), { recursive: true });
  writeAtomic(
    path,
    `# The part of a knowledge graph deep research in this project starts from (myllama, ROAD.md M17).\n${stringify({ ...doc, research })}`,
  );
  return research;
}

/** Only what is set: no empty lists, no nulls. */
function clean(s: GraphSelection): GraphSelection {
  const out: GraphSelection = {};
  if (s.graph) out.graph = s.graph;
  if (s.snapshot) out.snapshot = s.snapshot;
  for (const k of ["types", "predicates", "files"] as const) {
    const v = [...new Set((s[k] ?? []).map((x) => x.trim()).filter(Boolean))];
    if (v.length) out[k] = v;
  }
  if (s.hops !== undefined && s.hops !== null) out.hops = Math.max(0, Math.min(2, Math.round(s.hops)));
  if (s.limit !== undefined && s.limit !== null) out.limit = Math.max(1, Math.min(200, Math.round(s.limit)));
  return out;
}

/** "**\/*.pdf", "deals/**", "*.md" → RegExp over library paths (as library roots' include globs). */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      re += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  // a folder name alone means everything in it
  return new RegExp(`^${re}${/[*?]/.test(glob) ? "" : "(?:/.*)?"}$`, "i");
}

export interface Basis {
  text: string;
  sources: WebSource[];
  entities: string[];
  relations: number;
}

/**
 * The part of a graph a question starts from: the entities it names (of the selected types, found in
 * the selected files), then those up to `hops` steps around them by the selected predicates. When the
 * question names none and the selection narrows the graph (types or files), the most mentioned of
 * what is left. Null when nothing fits.
 */
export function selectBasis(
  store: GraphStore,
  question: string,
  sel: GraphSelection,
  o: { fileName: FileName; files?: Set<number> | null; from: string },
): Basis | null {
  const limit = sel.limit ?? DEFAULT_LIMIT;
  const hops = sel.hops ?? DEFAULT_HOPS;
  const types = sel.types?.length ? new Set(sel.types.flatMap((t) => store.subtypes(t))) : null;
  const preds = sel.predicates?.length ? new Set(sel.predicates.map((p) => normPredicate(p))) : null;
  const files = o.files ?? null;
  const fits = (e: Entity) => (!types || types.has(e.type)) && (!files || store.fileIdsOf(e.id).some((f) => files.has(f)));

  const chosen = new Map<string, Entity>();
  let frontier = namedIn(store, question, limit).filter(fits);
  if (!frontier.length && (types || files))
    frontier = store
      .entities({ limit: 2000 })
      .filter(fits)
      .slice(0, Math.max(1, Math.ceil(limit / 2)));
  for (const e of frontier) chosen.set(e.id, e);
  for (let step = 0; step < hops && chosen.size < limit; step++) {
    const next: Entity[] = [];
    for (const e of frontier)
      for (const r of store.neighbors(e.id, 30).sort((a, b) => b.confidence - a.confidence)) {
        if (chosen.size >= limit) break;
        if ((preds && !preds.has(r.predicate)) || chosen.has(r.other.id) || !fits(r.other)) continue;
        chosen.set(r.other.id, r.other);
        next.push(r.other);
      }
    frontier = next;
  }
  if (!chosen.size) return null;

  const head = [
    "# From the knowledge graph",
    "",
    `What the ${o.from} says about the things this research is about: entities with their relations and where each was found. Cite the places with their numbers, like other sources.`,
    "",
    "",
  ].join("\n");
  const sources: WebSource[] = [];
  const cite = (fileId: number, page: number | null, quote: string): number => {
    const title = `${o.fileName(fileId)}${page ? `, p. ${page}` : ""}`;
    let n = sources.findIndex((x) => x.title === title) + 1;
    if (!n) n = sources.push({ title, url: sourceUrl(fileId, page, quote), snippet: quote });
    return n;
  };
  const placesOf = (id: string, max: number) => {
    const seen = new Set<string>();
    return store
      .mentionsOf(id, 50)
      .filter((m) => !files || files.has(m.fileId))
      .filter((m) => {
        const k = `${m.fileId}:${m.page ?? ""}`;
        return seen.has(k) ? false : (seen.add(k), true);
      })
      .slice(0, max);
  };
  const lines: string[] = [];
  const names: string[] = [];
  const relIds = new Set<string>();
  let used = estimateTokens(head);
  for (const e of chosen.values()) {
    const before = sources.length;
    const also = e.aliases.filter((a) => a.toLowerCase() !== e.label.toLowerCase());
    // relations to other chosen entities (each once, from its source), with where they were found
    const rels = store
      .neighbors(e.id, 50)
      .filter((r) => r.direction === "out" && chosen.has(r.other.id) && (!preds || preds.has(r.predicate)) && !relIds.has(r.id))
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, 6);
    const relText = rels.map((r) => {
      const at = placesOf(r.id, 1).map((m) => ` [[g${cite(m.fileId, m.page, m.quote)}]]`);
      return `${r.predicate.replace(/_/g, " ")} ${r.other.label}${at.join("")}`;
    });
    const at = placesOf(e.id, 2).map((m) => `${o.fileName(m.fileId)}${m.page ? `, p. ${m.page}` : ""} [[g${cite(m.fileId, m.page, m.quote)}]]`);
    const line =
      `- **${e.label}** (${e.type.replace(/_/g, " ")})${also.length ? `, also ${also.slice(0, 3).join(", ")}` : ""}` +
      `${e.description ? `: ${e.description.trim()}${/[.!?]$/.test(e.description.trim()) ? "" : "."}` : "."}` +
      `${relText.length ? ` Relations: ${relText.join("; ")}.` : ""}` +
      `${at.length ? ` Found in ${at.join("; ")}.` : ""}`;
    const t = estimateTokens(line);
    if (used + t > BUDGET) {
      sources.length = before;
      break;
    }
    used += t;
    lines.push(line);
    names.push(e.label);
    for (const r of rels) relIds.add(r.id);
  }
  return lines.length ? { text: `${head}${lines.join("\n")}`, sources, entities: names, relations: relIds.size } : null;
}
