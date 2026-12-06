// Searching the library (DESIGN.md §5, M31): keyword (FTS5, BM25) and meaning (sqlite-vec) rankings
// fused with reciprocal rank fusion, then, with a reranker, the best fused passages read by a
// cross-encoder. A search can be narrowed to folders, or widened to a project's documents and
// attachments (scopes).
import type { LibraryHit } from "@myllama/core";
import { f32, type LibraryDeps, type LibraryIndex } from "./libraryIndex.ts";

type Row = Record<string, unknown>;

const RRF_K = 60;

/** A user's question → an FTS5 query: its words, any of them (bm25 ranks the best matches first). */
export function ftsQuery(q: string): string | null {
  const words = [...new Set((q.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).filter((w) => w.length > 1))].slice(0, 32);
  return words.length ? words.map((w) => `"${w.replace(/"/g, "")}"`).join(" OR ") : null;
}

/** fused hits the reranker reads; the rest keep their fused order behind them */
export const RERANK_CANDIDATES = 30;

/** Which passages a search may return (M31). */
export interface SearchOptions {
  k?: number;
  /** whole roots only (the deal-room templates) */
  roots?: string[];
  signal?: AbortSignal;
  /** "off" or a cross-encoder instead of the setting (the retrieval eval) */
  rerank?: string;
  /** the library's own files (default true); false: only the scopes below */
  library?: boolean;
  /** only these folders of the library (absolute paths, subfolders included) */
  folders?: string[];
  /** also these: a project's indexed documents ("project:<id>"), an attachment ("att:<sha>") */
  scopes?: string[];
}

/** SQL (over library_files f) for the files a search may return, or null when none. */
export function allowed(o: Pick<SearchOptions, "library" | "folders" | "scopes">): { sql: string; args: Array<string | number> } | null {
  const parts: string[] = [];
  const args: Array<string | number> = [];
  if (o.library !== false) {
    if (o.folders?.length) {
      const one = o.folders.map((p) => {
        const dir = p.replace(/\/+$/, "");
        args.push(dir, dir.length + 1, `${dir}/`);
        return "(f.path = ? OR substr(f.path, 1, ?) = ?)";
      });
      parts.push(`(f.scope IS NULL AND (${one.join(" OR ")}))`);
    } else parts.push("f.scope IS NULL");
  }
  if (o.scopes?.length) {
    parts.push(`f.scope IN (${o.scopes.map(() => "?").join(", ")})`);
    args.push(...o.scopes);
  }
  return parts.length ? { sql: `(${parts.join(" OR ")})`, args } : null;
}

/** The library's search over its index. */
export class LibrarySearch {
  constructor(
    private readonly d: Pick<LibraryDeps, "store" | "config" | "expand" | "rerank">,
    private readonly index: LibraryIndex,
  ) {}

  private get db() {
    return this.d.store.db;
  }

  /** Hybrid search: keyword (BM25) and meaning (vectors), fused by reciprocal rank. */
  /**
   * The best passages for a query: keyword and meaning ranks fused, then (with a reranker) the best
   * fused ones read by a cross-encoder. `rerank` overrides the setting ("off" or a model; the eval).
   */
  async search(query: string, opts: SearchOptions = {}): Promise<LibraryHit[]> {
    const k = opts.k ?? this.d.config().library.topK;
    const model = opts.rerank ?? this.d.config().library.rerank ?? "off";
    const fused = await this.fused(query, { ...opts, want: model !== "off" && this.d.rerank ? Math.max(k, RERANK_CANDIDATES) : k });
    if (model === "off" || !this.d.rerank || fused.length < 2) return fused.slice(0, k);
    try {
      const scores = await this.d.rerank(
        query,
        fused.map((h) => h.text),
        model,
        fused.map((h) => `${h.title ?? h.rel}${h.heading ? ` — ${h.heading}` : ""}`),
      );
      return fused
        .map((h, i) => ({ ...h, fusedRank: i + 1, rerank: Math.round((scores[i] ?? -Infinity) * 1e4) / 1e4 }))
        .sort((a, b) => b.rerank - a.rerank)
        .slice(0, k);
    } catch {
      return fused.slice(0, k); // the worker can't rerank now: the fused order
    }
  }

  /** Keyword (BM25) and meaning (vector) ranks fused with reciprocal rank fusion: the best `want`. */
  private async fused(query: string, opts: SearchOptions & { want: number }): Promise<LibraryHit[]> {
    const k = opts.want;
    const allow = allowed(opts);
    if (!allow) return [];
    // a scope narrower than the whole library: candidates are found within it, not filtered afterwards
    const narrow = opts.library === false || !!opts.folders?.length || !!opts.scopes?.length;
    const ranks = new Map<number, { bm25Rank?: number; vectorRank?: number; distance?: number }>();
    // "RRF" also finds "Reciprocal Rank Fusion": other names as phrases in the keyword search, and
    // next to the query for the meaning search
    const other = (this.d.expand?.(query) ?? []).filter((t) => !query.toLowerCase().includes(t.toLowerCase()));
    const phrases = other.map((t) => `"${t.replace(/"/g, "").toLowerCase()}"`);
    const fq = [ftsQuery(query), ...phrases].filter(Boolean).join(" OR ") || null;
    if (fq) {
      const rows = this.db
        .prepare(
          `SELECT library_fts.rowid AS id FROM library_fts JOIN library_chunks c ON c.id = library_fts.rowid JOIN library_files f ON f.id = c.file_id
           WHERE library_fts MATCH ? AND ${allow.sql} ORDER BY bm25(library_fts, 1.0, 0.6, 0.4) LIMIT 40`,
        )
        .all(fq, ...allow.args) as Array<{ id: number }>;
      rows.forEach((r, i) => ranks.set(r.id, { ...ranks.get(r.id), bm25Rank: i + 1 }));
    }
    if (this.d.store.vec && this.index.hasVecTable() && this.index.embedRef) {
      try {
        const e = await this.index.embed([other.length ? `${query} (${other.join(", ")})` : query], "query", opts.signal);
        if (e && e.ref === this.index.embedRef && e.vectors[0]?.length === this.index.vecDims) {
          const rows = narrow ? this.nearestWithin(e.vectors[0]!, allow) : this.nearest(e.vectors[0]!);
          rows.forEach((r, i) => ranks.set(r.id, { ...ranks.get(r.id), vectorRank: i + 1, distance: r.distance }));
        }
      } catch {
        /* embedding model unavailable: keyword results only */
      }
    }
    const scored = [...ranks.entries()]
      .map(([id, r]) => ({ id, ...r, score: (r.bm25Rank ? 1 / (RRF_K + r.bm25Rank) : 0) + (r.vectorRank ? 1 / (RRF_K + r.vectorRank) : 0) }))
      .sort((a, b) => b.score - a.score);
    const out: LibraryHit[] = [];
    const get = this.db.prepare(
      "SELECT c.id, c.file_id, c.page_from, c.page_to, c.heading, c.text, f.rel, f.root, f.title, f.scope FROM library_chunks c JOIN library_files f ON f.id = c.file_id WHERE c.id = ?",
    );
    for (const s of scored) {
      if (out.length >= k) break;
      const r = get.get(s.id) as Row | undefined;
      if (!r || (opts.roots?.length && !opts.roots.includes(r.root as string))) continue;
      // the whole library's nearest neighbours may include a project's or an attachment's passages
      if (r.scope != null && !opts.scopes?.includes(r.scope as string)) continue;
      out.push({
        chunkId: s.id,
        fileId: r.file_id as number,
        rel: r.rel as string,
        root: r.root as string,
        title: (r.title as string | null) ?? null,
        pageFrom: (r.page_from as number | null) ?? null,
        pageTo: (r.page_to as number | null) ?? null,
        heading: (r.heading as string | null) ?? null,
        text: r.text as string,
        score: Math.round(s.score * 1e5) / 1e5,
        bm25Rank: s.bm25Rank,
        vectorRank: s.vectorRank,
        distance: s.distance !== undefined ? Math.round(s.distance * 1e4) / 1e4 : undefined,
      });
    }
    return out;
  }

  /** The nearest passages in the whole index (sqlite-vec's KNN), with room for the scoped ones it skips. */
  private nearest(v: number[]): Array<{ id: number; distance: number }> {
    const scoped = (
      this.db.prepare("SELECT COUNT(*) AS n FROM library_chunks c JOIN library_files f ON f.id = c.file_id WHERE f.scope IS NOT NULL").get() as { n: number }
    ).n;
    return this.db
      .prepare(`SELECT rowid AS id, distance FROM library_vec WHERE embedding MATCH ? AND k = ${Math.min(40 + scoped, 1000)} ORDER BY distance`)
      .all(f32(v)) as Array<{ id: number; distance: number }>;
  }

  /** The nearest passages among those a scope allows: every one of them compared (exact, not approximate). */
  private nearestWithin(v: number[], allow: { sql: string; args: Array<string | number> }): Array<{ id: number; distance: number }> {
    return this.db
      .prepare(
        `SELECT rowid AS id, vec_distance_cosine(embedding, ?) AS distance FROM library_vec
         WHERE rowid IN (SELECT c.id FROM library_chunks c JOIN library_files f ON f.id = c.file_id WHERE ${allow.sql}) ORDER BY distance LIMIT 40`,
      )
      .all(f32(v), ...allow.args) as Array<{ id: number; distance: number }>;
  }
}
