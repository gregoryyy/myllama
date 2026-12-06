// Scanning the library (DESIGN.md §5): the configured folders are walked and watched, files are read
// in place (never copied), and new, changed and removed ones are noted for the index. A project's
// indexed documents and long attachments come in as scopes, listed by the backend instead of walked.
import { existsSync, readdirSync, statSync, watch, type FSWatcher } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { globToRegExp } from "@myllama/common/glob";
import { expandHome } from "@myllama/common/paths";
import type { LibraryRootConfig } from "@myllama/core";
import type { LibraryDeps, LibraryIndex } from "./libraryIndex.ts";
import { canExtract } from "./uploads.ts";

const MAX_FILE_BYTES = 200 * 1024 * 1024;
const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "__pycache__", ".Trash", "Library"]);

/** A library root as an absolute path ("~/…" is the home folder). */
export function rootPath(p: string): string {
  return resolve(expandHome(p));
}

/** The library's folders, watched and walked, and the files of scopes. */
export class LibraryScanner {
  private queue = Promise.resolve();
  private watchers: FSWatcher[] = [];
  private scanTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly d: Pick<LibraryDeps, "store" | "worker" | "config">,
    private readonly index: LibraryIndex,
  ) {}

  private get db() {
    return this.d.store.db;
  }

  roots(): LibraryRootConfig[] {
    return this.d.config().library.roots;
  }

  start(): void {
    this.stopWatching();
    for (const r of this.roots()) {
      const dir = rootPath(r.path);
      if (!existsSync(dir)) continue;
      try {
        const w = watch(dir, { recursive: true, persistent: false }, () => this.scheduleScan());
        this.watchers.push(w);
      } catch {
        /* watching is a convenience; Reindex rescans */
      }
    }
    this.scheduleScan(0);
  }

  stopWatching(): void {
    for (const w of this.watchers) w.close();
    this.watchers = [];
  }

  scheduleScan(ms = 1500): void {
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null;
      this.enqueue(() => this.scan());
    }, ms);
  }

  private enqueue(job: () => Promise<void>): void {
    this.queue = this.queue.then(job).catch((err) => console.warn("[library]", (err as Error).message));
  }

  private matches(root: LibraryRootConfig, rel: string): boolean {
    const r = rel.split(sep).join("/");
    if (root.exclude?.some((g) => globToRegExp(g).test(r))) return false;
    if (root.include?.length) return root.include.some((g) => globToRegExp(g).test(r));
    return true;
  }

  private walk(dir: string, out: string[], depth = 0): void {
    if (depth > 20) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name.startsWith("~$")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) this.walk(p, out, depth + 1);
      } else if (e.isFile()) out.push(p);
    }
  }

  /** Find new, changed and removed files in every root, then index what changed. */
  private async scan(): Promise<void> {
    this.index.state = "scanning";
    this.index.publish(true);
    const roots = this.roots().map((r) => ({ ...r, abs: rootPath(r.path) }));
    const seen = new Set<string>();
    const upsert = this.db.prepare(
      `INSERT INTO library_files (root, path, rel, size, mtime, status) VALUES (?, ?, ?, ?, ?, 'pending')
       ON CONFLICT(path) DO UPDATE SET root = excluded.root, rel = excluded.rel, size = excluded.size, mtime = excluded.mtime, status = 'pending', error = NULL
       WHERE library_files.size != excluded.size OR library_files.mtime != excluded.mtime OR library_files.status = 'error'`,
    );
    for (const r of roots) {
      if (!existsSync(r.abs)) continue;
      const files: string[] = [];
      this.walk(r.abs, files);
      for (const p of files) {
        const rel = relative(r.abs, p);
        if (!this.matches(r, rel) || !canExtract(p, this.d.worker)) continue;
        let st;
        try {
          st = statSync(p);
        } catch {
          continue;
        }
        if (st.size > MAX_FILE_BYTES || st.size === 0) continue;
        seen.add(p);
        upsert.run(r.path, p, rel.split(sep).join("/"), st.size, st.mtimeMs);
      }
    }
    // files that are gone (deleted, moved, or their root was removed)
    const known = this.db.prepare("SELECT id, path FROM library_files WHERE scope IS NULL").all() as Array<{ id: number; path: string }>;
    for (const f of known) if (!seen.has(f.path)) this.index.removeFile(f.id);
    await this.index.indexPending();
    this.index.state = "idle";
    this.index.current = undefined;
    this.index.publish(true);
  }

  /** Rescan; `full` also re-reads and re-embeds every file. */
  reindex(full = false): void {
    if (full) this.db.prepare("UPDATE library_files SET status = 'pending'").run();
    this.start();
  }

  /**
   * Files that belong to a scope instead of a library folder: a project's indexed documents
   * ("project:<id>") or a long attachment ("att:<sha>"). Each is indexed like a library file and found
   * only by searches that allow its scope. Files no longer listed go. Returns how many wait to be indexed.
   */
  syncScope(scope: string, files: Array<{ path: string; rel: string }>): { pending: number } {
    const keep = new Set<string>();
    const upsert = this.db.prepare(
      `INSERT INTO library_files (root, path, rel, size, mtime, status, scope) VALUES (?, ?, ?, ?, ?, 'pending', ?)
       ON CONFLICT(path) DO UPDATE SET root = excluded.root, rel = excluded.rel, size = excluded.size, mtime = excluded.mtime, scope = excluded.scope, status = 'pending', error = NULL
       WHERE library_files.size != excluded.size OR library_files.mtime != excluded.mtime OR library_files.status = 'error' OR library_files.scope IS NOT excluded.scope`,
    );
    let changed = 0;
    for (const f of files) {
      let st;
      try {
        st = statSync(f.path);
      } catch {
        continue;
      }
      if (st.size === 0 || st.size > MAX_FILE_BYTES) continue;
      keep.add(f.path);
      changed += Number(upsert.run(scope, f.path, f.rel, st.size, st.mtimeMs, scope).changes);
    }
    for (const r of this.db.prepare("SELECT id, path FROM library_files WHERE scope = ?").all(scope) as Array<{ id: number; path: string }>)
      if (!keep.has(r.path)) this.index.removeFile(r.id);
    if (changed) this.enqueue(() => this.index.indexPending());
    return { pending: (this.db.prepare("SELECT COUNT(*) AS n FROM library_files WHERE scope = ? AND status = 'pending'").get(scope) as { n: number }).n };
  }

  /** Resolves when pending scans and indexing are done (tests, scripts). */
  async idle(): Promise<void> {
    while (this.scanTimer) await new Promise((r) => setTimeout(r, 20));
    await this.queue;
  }
}
