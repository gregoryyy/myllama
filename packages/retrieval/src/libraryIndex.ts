// Indexing the library (DESIGN.md §5): a file is extracted with the same pipeline as uploads (the
// text cached by content), chunked by page and heading, embedded with a local Ollama model, and
// stored in FTS5 (keywords) and sqlite-vec (meaning). Also the index's progress, which the library's
// status reports.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LibraryStatus, ModelInfo } from "@myllama/core";
import { broadcast } from "@myllama/kernel/events";
import { chunkMarkdown } from "@myllama/retrieval/chunk";
import type { Store } from "@myllama/store/db";
import { extractPath } from "./uploads.ts";
import type { Worker } from "./worker.ts";

type Row = Record<string, unknown>;

/** Instructions some embedding models expect in front of queries and documents. */
export function embedPrefixes(model: string): { query: string; doc: string } {
  const m = model.toLowerCase();
  if (m.includes("qwen3-embedding")) return { query: "Instruct: Given a question, retrieve passages from documents that answer it\nQuery: ", doc: "" };
  if (m.includes("nomic-embed")) return { query: "search_query: ", doc: "search_document: " };
  if (m.includes("embeddinggemma")) return { query: "task: search result | query: ", doc: "title: none | text: " };
  if (m.includes("mxbai-embed")) return { query: "Represent this sentence for searching relevant passages: ", doc: "" };
  return { query: "", doc: "" };
}

/** A vector as sqlite-vec takes it. */
export function f32(v: number[]): Uint8Array {
  return new Uint8Array(new Float32Array(v).buffer);
}

/** The library's settings (config.yaml library:). */
export interface LibraryConfig {
  roots: Array<{ path: string; name?: string; include?: string[]; exclude?: string[] }>;
  embedModel: string | null;
  topK: number;
  /** a cross-encoder for the best fused hits (M31), "off" or absent: none */
  rerank?: string;
}

/** What the library needs from the providers: the models, and where the Ollama providers are. */
export interface LibraryProviders {
  models(): Promise<ModelInfo[]>;
  config: { providers: Array<{ id: string; type: string; baseUrl?: string }> };
}

/**
 * A cached PDF extraction made by another PDF engine than the worker's current one (pdfplumber, or
 * PyMuPDF through its extension): it is extracted again. Without a ready worker the cache is kept,
 * since the built-in fallback reads less.
 */
export function staleEngine(extractor: string, path: string, worker: Pick<Worker, "ready" | "status">): boolean {
  if (!path.toLowerCase().endsWith(".pdf") || !worker.ready) return false;
  const current = worker.status.capabilities?.pdf?.split(" ")[0];
  return !!current && extractor !== current;
}

/** What the library is made with. */
export interface LibraryDeps {
  store: Store;
  worker: Worker;
  providers: LibraryProviders;
  config: () => { library: LibraryConfig };
  cacheDir: string;
  /** other names for what a query asks about (the knowledge graph's aliases), searched too */
  expand?: (query: string) => string[];
  /** a score per passage from a cross-encoder (the worker, M31) */
  rerank?: (query: string, texts: string[], model: string, labels: string[]) => Promise<number[]>;
}

/** The library's index: its files' passages, their vectors, and how far indexing got. */
export class LibraryIndex {
  state: LibraryStatus["state"] = "idle";
  current: string | undefined;
  private lastPublish = 0;
  vecDims: number | null = null;
  embedRef: string | null = null;

  constructor(private readonly d: LibraryDeps) {
    const meta = this.meta("embed");
    if (meta) {
      const [ref, dims] = meta.split("|");
      this.embedRef = ref ?? null;
      this.vecDims = Number(dims) || null;
    }
  }

  private get db() {
    return this.d.store.db;
  }

  private meta(key: string): string | null {
    const r = this.db.prepare("SELECT value FROM library_meta WHERE key = ?").get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO library_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  // ---------- embedding model

  /** The configured embedding model, or the first installed one. */
  private async embedModel(): Promise<{ ref: string; baseUrl: string; model: string } | null> {
    const cfg = this.d.config().library.embedModel;
    const models = await this.d.providers.models();
    const pick = cfg ? models.find((m) => m.ref === cfg) : models.find((m) => m.capabilities.embedding && m.provider === "ollama");
    const ref = pick?.ref ?? cfg;
    if (!ref) return null;
    const i = ref.indexOf(":");
    const pc = this.d.providers.config.providers.find((p) => p.id === ref.slice(0, i) && p.type === "ollama");
    return pc?.baseUrl ? { ref, baseUrl: pc.baseUrl, model: ref.slice(i + 1) } : null;
  }

  async embed(texts: string[], kind: "query" | "doc", signal?: AbortSignal): Promise<{ ref: string; vectors: number[][] } | null> {
    const em = await this.embedModel();
    if (!em) return null;
    const prefix = embedPrefixes(em.model)[kind];
    const res = await fetch(`${em.baseUrl}/api/embed`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: em.model, input: texts.map((t) => prefix + t), truncate: true }),
      signal: signal ?? AbortSignal.timeout(5 * 60_000),
    });
    if (!res.ok)
      throw new Error(`embedding with ${em.model}: ${((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${res.status}`}`);
    const body = (await res.json()) as { embeddings: number[][]; prompt_eval_count?: number; total_duration?: number };
    this.d.store.insertUsage({
      provider: em.ref.slice(0, em.ref.indexOf(":")),
      modelRef: em.ref,
      kind: "embedding",
      billing: "local",
      inputTokens: body.prompt_eval_count ?? 0,
      outputTokens: 0,
      durationMs: body.total_duration ? Math.round(body.total_duration / 1e6) : undefined,
      estimated: !body.prompt_eval_count,
    });
    return { ref: em.ref, vectors: body.embeddings };
  }

  /** Make sure library_vec matches the embedding model; a different model or size rebuilds the index. */
  private ensureVectors(ref: string, dims: number): void {
    if (!this.d.store.vec) return;
    if (this.embedRef === ref && this.vecDims === dims && this.hasVecTable()) return;
    this.db.exec("DROP TABLE IF EXISTS library_vec");
    this.db.exec(`CREATE VIRTUAL TABLE library_vec USING vec0(embedding float[${dims}] distance_metric=cosine)`);
    const hadVectors = this.embedRef !== null;
    this.embedRef = ref;
    this.vecDims = dims;
    this.setMeta("embed", `${ref}|${dims}`);
    // vectors from another model aren't comparable: embed everything again
    if (hadVectors) this.db.prepare("UPDATE library_files SET status = 'pending' WHERE status = 'indexed'").run();
  }

  hasVecTable(): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'library_vec'").get();
  }

  // ---------- indexing

  removeFile(id: number): void {
    this.dropChunks(id);
    this.db.prepare("DELETE FROM library_files WHERE id = ?").run(id);
  }

  private dropChunks(fileId: number): void {
    const ids = (this.db.prepare("SELECT id FROM library_chunks WHERE file_id = ?").all(fileId) as Array<{ id: number }>).map((r) => r.id);
    if (!ids.length) return;
    const list = ids.join(",");
    this.db.exec(`DELETE FROM library_fts WHERE rowid IN (${list})`);
    if (this.d.store.vec && this.hasVecTable()) this.db.exec(`DELETE FROM library_vec WHERE rowid IN (${list})`);
    this.db.prepare("DELETE FROM library_chunks WHERE file_id = ?").run(fileId);
  }

  async indexPending(): Promise<void> {
    for (;;) {
      const f = this.db.prepare("SELECT * FROM library_files WHERE status = 'pending' ORDER BY id LIMIT 1").get() as Row | undefined;
      if (!f) return;
      this.state = "indexing";
      this.current = f.rel as string;
      this.publish();
      try {
        await this.indexFile(f);
      } catch (err) {
        this.db.prepare("UPDATE library_files SET status = 'error', error = ? WHERE id = ?").run((err as Error).message.slice(0, 500), f.id as number);
      }
    }
  }

  private async indexFile(f: Row): Promise<void> {
    const id = f.id as number;
    const path = f.path as string;
    const data = readFileSync(path);
    const sha = createHash("sha256").update(data).digest("hex");
    // extracted text is cached by content (shared with uploads), so moving or re-indexing is cheap
    const cache = join(this.d.cacheDir, `${sha}.md`);
    const metaCache = join(this.d.cacheDir, `${sha}.meta.json`);
    let markdown: string;
    let meta: { title: string | null; pages: number | null; extractor: string };
    const cached = existsSync(cache) && existsSync(metaCache) ? (JSON.parse(readFileSync(metaCache, "utf8")) as typeof meta) : null;
    if (cached && !staleEngine(cached.extractor, path, this.d.worker)) {
      markdown = readFileSync(cache, "utf8");
      meta = cached;
    } else {
      const x = await extractPath(this.d.worker, path, path);
      markdown = x.markdown;
      meta = { title: x.title, pages: x.pages, extractor: x.extractor };
      writeFileSync(cache, markdown);
      writeFileSync(metaCache, JSON.stringify(meta));
    }
    const chunks = chunkMarkdown(markdown);
    const title = meta.title || (f.rel as string).split("/").pop()!;

    // embed first (the slow part), then replace the file's chunks in one transaction
    let vectors: number[][] | null = null;
    if (this.d.store.vec && chunks.length) {
      const all: number[][] = [];
      let ref: string | null = null;
      for (let i = 0; i < chunks.length; i += 16) {
        const batch = chunks.slice(i, i + 16).map((c) => `${title}${c.heading ? ` — ${c.heading}` : ""}\n\n${c.text}`);
        const r = await this.embed(batch, "doc");
        if (!r) break;
        ref = r.ref;
        all.push(...r.vectors);
      }
      if (ref && all.length === chunks.length) {
        this.ensureVectors(ref, all[0]!.length);
        vectors = all;
      }
    }

    this.db.exec("BEGIN");
    try {
      this.dropChunks(id);
      const ins = this.db.prepare("INSERT INTO library_chunks (file_id, ord, page_from, page_to, heading, text, tokens) VALUES (?, ?, ?, ?, ?, ?, ?)");
      const fts = this.db.prepare("INSERT INTO library_fts (rowid, text, heading, title) VALUES (?, ?, ?, ?)");
      const vec = vectors && this.hasVecTable() ? this.db.prepare("INSERT INTO library_vec (rowid, embedding) VALUES (?, ?)") : null;
      chunks.forEach((c, i) => {
        const r = ins.run(id, i, c.pageFrom, c.pageTo, c.heading, c.text, c.tokens);
        const cid = BigInt(r.lastInsertRowid);
        fts.run(cid, c.text, c.heading ?? "", title);
        if (vec) vec.run(cid, f32(vectors![i]!));
      });
      this.db
        .prepare(
          "UPDATE library_files SET status = 'indexed', error = NULL, sha = ?, title = ?, pages = ?, chunks = ?, extractor = ?, indexed_at = ? WHERE id = ?",
        )
        .run(sha, meta.title, meta.pages, chunks.length, meta.extractor, new Date().toISOString(), id);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  // ---------- status

  publish(force = false): void {
    if (!force && Date.now() - this.lastPublish < 500) return;
    this.lastPublish = Date.now();
    broadcast({ type: "library_status" });
  }
}
