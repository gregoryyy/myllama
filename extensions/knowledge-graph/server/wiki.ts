// The model-kept wiki (ROAD.md M44): a Markdown page for each important thing in a graph, kept as a
// canvas document (versions, diff and editing come with it). A page belongs to a graph and an
// entity: the entities found in at least two sources get one (at most 25 per graph), and you can add
// or remove a page for any entity. After an extraction adds mentions (library files, a chat's
// documents, confirmed chat facts), the pages of the things they mention gain cited paragraphs, as
// new versions; a page's own text is never rewritten (wikiText.ts).
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ExtensionContext } from "@myllama/extension-api/server";
import { askText, modelCall, type ModelCall } from "./ask.ts";
import { sourceUrl } from "./sources.ts";
import type { Entity, GraphStore, Mention } from "./store.ts";
import { addToPage, newPage, parseParagraphs, wholeSentences, wikiPrompt, type Excerpt } from "./wikiText.ts";
import { migrate } from "@myllama/extension-api/migrate";

/** pages a graph gets on its own */
export const WIKI_PAGES = 25;
/** sources an entity is found in before it gets a page on its own */
export const WIKI_SOURCES = 2;
/** excerpts one update reads at most (the rest wait for the next) */
const PER_UPDATE = 12;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kg_wiki (
  graph TEXT NOT NULL, entity_id TEXT NOT NULL, document_id TEXT,
  state INTEGER NOT NULL DEFAULT 0, covered TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL,
  PRIMARY KEY (graph, entity_id));
`;

/** 0: a page because the entity is important; 1: you added it; -1: you removed it */
type State = 0 | 1 | -1;

interface Row {
  graph: string;
  entityId: string;
  documentId: string | null;
  state: State;
  /** the excerpts already offered for this page */
  covered: string[];
  updatedAt: string;
}

export interface WikiEntry {
  entityId: string;
  label: string;
  type: string;
  documentId: string | null;
  /** you added it (else it's there because the entity is important) */
  added: boolean;
  sources: number;
  /** excerpts not read for the page yet */
  waiting: number;
  updatedAt: string | null;
}

export interface WikiStatus {
  status: "idle" | "running" | "done" | "stopped" | "error";
  graph: string | null;
  page: string | null;
  done: number;
  total: number;
  written: number;
  errors: string[];
  note: string | null;
}

const IDLE: WikiStatus = { status: "idle", graph: null, page: null, done: 0, total: 0, written: 0, errors: [], note: null };

/** One excerpt as the same text from the same source, whatever its id. */
export const excerptKey = (m: Pick<Mention, "fileId" | "quote">) =>
  `${m.fileId}:${createHash("sha1").update(m.quote.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 12)}`;

/** The word triples of a quote, to tell two windows on one passage. */
const triples = (q: string) => {
  const w = q
    .replace(/…/g, " ")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  return new Set(w.slice(2).map((_, i) => `${w[i]} ${w[i + 1]} ${w[i + 2]}`));
};

/** Two quotes from one source that are mostly the same passage. */
function samePassage(a: Set<string>, b: Set<string>): boolean {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  if (!small.size) return false;
  let n = 0;
  for (const t of small) if (big.has(t)) n++;
  return n / small.size >= 0.5;
}

/**
 * What a page can be written from: the entity's mentions and its relations', once each. Windows on
 * the same passage of a source count once (the longest is kept), so a page doesn't cite one sentence
 * three times.
 */
export function excerptsOf(store: GraphStore, id: string): Mention[] {
  const all = [...store.mentionsOf(id, 200), ...store.neighbors(id, 30).flatMap((r) => store.mentionsOf(r.id, 5))].sort(
    (a, b) => b.quote.length - a.quote.length,
  );
  const kept: Array<{ m: Mention; t: Set<string> }> = [];
  const keys = new Set<string>();
  for (const m of all) {
    const k = excerptKey(m);
    const t = triples(m.quote);
    if (keys.has(k) || kept.some((x) => x.m.fileId === m.fileId && samePassage(x.t, t))) continue;
    keys.add(k);
    kept.push({ m, t });
  }
  return kept.map((x) => x.m).sort((a, b) => a.fileId - b.fileId || a.start - b.start);
}

export interface WikiDeps {
  /** a graph's current store (never a snapshot), or null when it doesn't exist */
  open: (graph: string) => GraphStore | null;
  /** the model a graph's pages are written with */
  model: (graph: string) => Promise<string | null>;
  /** a source's name for citations */
  name: () => (fileId: number) => string;
  /** an extraction is running (the wiki waits for it) */
  busy: () => boolean;
}

export class Wiki {
  private readonly db: DatabaseSync;
  private queue = new Set<string>();
  private running: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private state: WikiStatus = { ...IDLE };

  constructor(
    private readonly ctx: ExtensionContext,
    private readonly deps: WikiDeps,
  ) {
    this.db = ctx.db;
    migrate(this.db, "knowledge-graph.wiki", [SCHEMA]);
  }

  private row(graph: string, entityId: string): Row | null {
    const r = this.db.prepare("SELECT * FROM kg_wiki WHERE graph = ? AND entity_id = ?").get(graph, entityId) as Record<string, unknown> | undefined;
    return r
      ? {
          graph,
          entityId,
          documentId: (r.document_id as string | null) ?? null,
          state: r.state as State,
          covered: JSON.parse(r.covered as string) as string[],
          updatedAt: r.updated_at as string,
        }
      : null;
  }

  private save(r: Omit<Row, "updatedAt">): void {
    this.db
      .prepare(
        `INSERT INTO kg_wiki (graph, entity_id, document_id, state, covered, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (graph, entity_id) DO UPDATE SET document_id = excluded.document_id, state = excluded.state, covered = excluded.covered, updated_at = excluded.updated_at`,
      )
      .run(r.graph, r.entityId, r.documentId, r.state, JSON.stringify(r.covered), new Date().toISOString());
  }

  private rows(graph: string): Row[] {
    const ids = this.db.prepare("SELECT entity_id FROM kg_wiki WHERE graph = ?").all(graph) as Array<{ entity_id: string }>;
    return ids.flatMap((r) => this.row(graph, r.entity_id) ?? []);
  }

  /** The entities with a page: the important ones and the ones you added, less the ones you removed. */
  private targets(graph: string, store: GraphStore): Entity[] {
    const rows = new Map(this.rows(graph).map((r) => [r.entityId, r]));
    const auto = store.important(WIKI_PAGES, WIKI_SOURCES).filter((e) => rows.get(e.id)?.state !== -1);
    const added = [...rows.values()].filter((r) => r.state === 1).flatMap((r) => store.entity(r.entityId) ?? []);
    return [...new Map([...auto, ...added].map((e) => [e.id, e])).values()];
  }

  /** A graph's pages, as the Wiki view lists them. */
  list(graph: string): WikiEntry[] {
    const store = this.deps.open(graph);
    if (!store) return [];
    return this.targets(graph, store)
      .map((e) => {
        const r = this.row(graph, e.id);
        const covered = new Set(r?.covered ?? []);
        const doc = r?.documentId ? this.ctx.documents.get(r.documentId) : undefined;
        const ex = excerptsOf(store, e.id);
        return {
          entityId: e.id,
          label: e.label,
          type: e.type,
          documentId: doc ? doc.id : null,
          added: r?.state === 1,
          sources: new Set(ex.map((m) => m.fileId)).size,
          waiting: ex.filter((m) => !covered.has(excerptKey(m))).length,
          updatedAt: doc ? doc.updatedAt : null,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  /** An entity's page: its document and text, or null when it has none (yet). */
  page(graph: string, entityId: string): { documentId: string; content: string; versions: number } | null {
    const r = this.row(graph, entityId);
    const doc = r?.documentId && r.state !== -1 ? this.ctx.documents.get(r.documentId) : undefined;
    if (!doc) return null;
    return { documentId: doc.id, content: this.ctx.documents.content(doc.currentVersionId), versions: this.ctx.documents.versions(doc.id).length };
  }

  /** Give an entity a page (written by the next update, which starts now). */
  add(graph: string, entityId: string): void {
    const r = this.row(graph, entityId);
    this.save({ graph, entityId, documentId: r?.documentId ?? null, state: 1, covered: r?.covered ?? [] });
    this.schedule(graph);
  }

  /** Take an entity's page out of the wiki (its document and versions are kept, for adding it back). */
  remove(graph: string, entityId: string): void {
    const r = this.row(graph, entityId);
    this.save({ graph, entityId, documentId: r?.documentId ?? null, state: -1, covered: r?.covered ?? [] });
    this.ctx.broadcast({ type: "graph_changed" });
  }

  /** Two entities became one: the page of the one folded in goes to the one kept, unless it has its own. */
  merged(graph: string, keepId: string, foldId: string): void {
    const fold = this.row(graph, foldId);
    if (!fold || this.row(graph, keepId)?.documentId) return;
    this.db.prepare("UPDATE kg_wiki SET entity_id = ? WHERE graph = ? AND entity_id = ?").run(keepId, graph, foldId);
  }

  status(): WikiStatus {
    return this.state;
  }

  /** Update a graph's pages when no extraction runs (now, or once it ends). */
  schedule(graph: string): void {
    this.queue.add(graph);
    this.pump();
  }

  /** Start the next graph's update when nothing else runs. */
  pump(): void {
    if (this.running || this.deps.busy()) return;
    const graph = this.queue.values().next().value;
    if (!graph) return;
    this.queue.delete(graph);
    this.running = this.run(graph)
      .catch((e: unknown) => {
        this.state.status = "error";
        this.state.note = (e as Error).message;
      })
      .finally(() => {
        this.running = null;
        this.abort = null;
        this.ctx.broadcast({ type: "graph_changed" });
        this.pump();
      });
  }

  stop(): void {
    this.queue.clear();
    this.abort?.abort();
  }

  private async run(graph: string): Promise<void> {
    const store = this.deps.open(graph);
    if (!store) return;
    const pages = this.targets(graph, store);
    const ref = await this.deps.model(graph);
    this.state = { ...IDLE, status: "running", graph, total: pages.length };
    if (!ref) {
      Object.assign(this.state, { status: "error", note: "no local model to write with; pull one in Settings → Models" });
      return;
    }
    const m = await modelCall(this.ctx, ref);
    this.abort = new AbortController();
    const name = this.deps.name();
    for (const e of pages) {
      if (this.abort.signal.aborted) {
        this.state.status = "stopped";
        return;
      }
      const blocked = m.local ? null : this.ctx.budgets.blocked(m.rm.providerId, null);
      if (blocked) {
        Object.assign(this.state, { status: "error", note: blocked });
        return;
      }
      this.state.page = e.label;
      this.ctx.broadcast({ type: "graph_changed" });
      try {
        if (await this.write(graph, store, e, m, name, this.abort.signal)) this.state.written++;
      } catch (err) {
        if (this.abort.signal.aborted) continue;
        this.state.errors.push(`${e.label}: ${(err as Error).message}`);
      }
      this.state.done++;
    }
    Object.assign(this.state, { status: "done", page: null });
  }

  /** Write or extend one page from the excerpts it hasn't read yet; true when it changed. */
  private async write(graph: string, store: GraphStore, e: Entity, m: ModelCall, name: (id: number) => string, signal: AbortSignal): Promise<boolean> {
    const r = this.row(graph, e.id);
    const covered = new Set(r?.covered ?? []);
    const fresh = excerptsOf(store, e.id)
      .filter((x) => !covered.has(excerptKey(x)))
      .slice(0, PER_UPDATE);
    if (!fresh.length) return false;
    const doc = r?.documentId ? this.ctx.documents.get(r.documentId) : undefined;
    const current = doc ? this.ctx.documents.content(doc.currentVersionId) : null;
    const excerpts: Excerpt[] = fresh.map((x) => ({
      title: `${name(x.fileId)}${x.page ? `, p. ${x.page}` : ""}`,
      url: sourceUrl(x.fileId, x.page, x.quote),
      quote: wholeSentences(x.quote),
    }));
    const relations = store
      .neighbors(e.id, 12)
      .map((n) =>
        n.direction === "out"
          ? `${e.label} ${n.predicate.replace(/_/g, " ")} ${n.other.label}`
          : `${n.other.label} ${n.predicate.replace(/_/g, " ")} ${e.label}`,
      );
    const paras = parseParagraphs(await askText(this.ctx, m, wikiPrompt(e, current, excerpts, relations), signal, 2000), excerpts.length);
    const state: State = r?.state === 1 ? 1 : 0;
    const read = [...covered, ...fresh.map(excerptKey)];
    // a page the model couldn't start is tried again next time
    if (!paras.length) {
      if (doc) this.save({ graph, entityId: e.id, documentId: doc.id, state, covered: read });
      return false;
    }
    const sources = new Set(fresh.map((x) => x.fileId)).size;
    const note = `wiki: ${paras.length} ${paras.length === 1 ? "paragraph" : "paragraphs"} from ${sources} ${sources === 1 ? "source" : "sources"}`;
    let documentId: string;
    if (doc && current !== null) {
      const content = addToPage(current, paras, excerpts);
      const v = this.ctx.documents.addVersion(doc.id, { content, author: "model", modelRef: m.ref, parentVersionId: doc.currentVersionId, note });
      this.ctx.documentChanged(doc.id, v.id, content);
      documentId = doc.id;
    } else {
      const content = newPage(e, paras, excerpts);
      const d = this.ctx.documents.create({ title: e.label, type: "markdown", content, author: "model", modelRef: m.ref });
      this.ctx.documents.setContent(d.version.id, content, note);
      documentId = d.document.id;
    }
    this.save({ graph, entityId: e.id, documentId, state, covered: read });
    return true;
  }
}
