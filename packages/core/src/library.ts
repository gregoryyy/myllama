// The library: RAG over folders (DESIGN.md §5).
import type { WebSource } from "./chat.ts";

// ---------- library (RAG over folders, DESIGN.md §5) ----------

export interface LibraryRootConfig {
  path: string;
  name?: string;
  /** globs relative to the root; default: every supported file */
  include?: string[];
  exclude?: string[];
}

export interface LibraryStatus {
  roots: Array<LibraryRootConfig & { exists: boolean; files: number; indexed: number; errors: number }>;
  files: number;
  indexed: number;
  pending: number;
  errors: number;
  chunks: number;
  /** "ollama:qwen3-embedding:0.6b", or null when no embedding model is available (keyword search only) */
  embedModel: string | null;
  dimensions: number | null;
  /** vectors can be searched (sqlite-vec loaded and an embedding model set) */
  vectors: boolean;
  state: "idle" | "scanning" | "indexing";
  /** file being indexed now */
  current?: string;
  /** the last few errors */
  recentErrors: Array<{ id: number; rel: string; error: string }>;
}

export interface LibraryFileInfo {
  id: number;
  root: string;
  path: string;
  rel: string;
  size: number;
  status: "pending" | "indexed" | "error";
  error?: string | null;
  title?: string | null;
  pages?: number | null;
  chunks?: number | null;
  extractor?: string | null;
  indexedAt?: string | null;
}

export interface LibraryHit {
  chunkId: number;
  fileId: number;
  /** file path relative to its root */
  rel: string;
  root: string;
  title?: string | null;
  pageFrom?: number | null;
  pageTo?: number | null;
  heading?: string | null;
  text: string;
  /** fused score (reciprocal rank fusion) and the ranks it came from */
  score: number;
  bm25Rank?: number;
  vectorRank?: number;
  distance?: number;
  /** the cross-encoder's score, when the hits were reranked (M31), and the rank fusion had given it */
  rerank?: number;
  fusedRank?: number;
}

/** The start of a quote, as the file viewer looks for it: page markers, ellipses and Markdown signs out, at most `max` characters, cut at a word. */
export function quoteKey(text: string, max = 100): string {
  const t = text
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/…|\.\.\./g, " ")
    .replace(/[*_`#>|~[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return sp > max / 2 ? cut.slice(0, sp) : cut;
}

/** Where a library citation points: the in-app viewer of a file, at a page, and at a quote when one is given (`q`). */
export function libraryUrl(fileId: number, page?: number | null, quote?: string | null): string {
  const q = new URLSearchParams();
  if (page) q.set("page", String(page));
  const key = quote ? quoteKey(quote) : "";
  if (key) q.set("q", key);
  const s = q.toString();
  return `/library/f/${fileId}${s ? `?${s}` : ""}`;
}

/** A library passage as an answer's source: its label, a link that opens the file at it, and its start. */
export function hitSource(h: LibraryHit): WebSource {
  return {
    title: hitLabel(h),
    url: libraryUrl(h.fileId, h.pageFrom, h.text),
    snippet: (h.heading ? `${h.heading}: ` : "") + h.text.replace(/\s+/g, " ").slice(0, 240),
  };
}

/** "report.pdf, p. 3" / "notes.md" */
export function hitLabel(h: Pick<LibraryHit, "rel" | "pageFrom" | "pageTo">): string {
  const name = h.rel.split("/").pop() ?? h.rel;
  if (!h.pageFrom) return name;
  return h.pageTo && h.pageTo !== h.pageFrom ? `${name}, pp. ${h.pageFrom}–${h.pageTo}` : `${name}, p. ${h.pageFrom}`;
}
