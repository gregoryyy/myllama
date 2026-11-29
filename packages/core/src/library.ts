// The library: RAG over folders (DESIGN.md §5.4).

// ---------- library (RAG over folders, DESIGN.md §5.4) ----------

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
}

/** Where a library citation points: the in-app viewer of a file, at a page. */
export function libraryUrl(fileId: number, page?: number | null): string {
  return `/library/f/${fileId}${page ? `?page=${page}` : ""}`;
}
