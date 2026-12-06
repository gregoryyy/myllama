// Where the graph found something, besides library files (ROAD.md M43): a chat (facts you confirmed
// from memory suggestions), a chat's attachment, or a canvas document. Each source gets a negative
// id, so it fits the mentions' file id next to library files (positive) in every graph, and the
// places a graph cites ("found in …") name it and link to it like a library file.
import type { DatabaseSync } from "node:sqlite";
import { libraryUrl } from "@myllama/core";
import { migrate } from "@myllama/extension-api/migrate";

export type SourceKind = "chat" | "attachment" | "document";

export interface Source {
  id: number;
  key: string;
  kind: SourceKind;
  title: string;
  url: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kg_sources (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL,
  sha TEXT, created_at TEXT NOT NULL);
`;

type Row = Record<string, unknown>;

export class Sources {
  private cache = new Map<number, Source>();

  constructor(private readonly db: DatabaseSync) {
    migrate(db, "knowledge-graph.sources", [SCHEMA]);
  }

  private row(r: Row): Source {
    return { id: r.id as number, key: r.key as string, kind: r.kind as SourceKind, title: r.title as string, url: r.url as string };
  }

  /** The source for a key ("chat:<id>", "upload:<sha>", "doc:<id>"): made on first use (with a new negative id), its title and link kept current. */
  get(key: string, kind: SourceKind, title: string, url: string): Source {
    const had = this.db.prepare("SELECT * FROM kg_sources WHERE key = ?").get(key) as Row | undefined;
    if (had) {
      if (had.title !== title || had.url !== url) {
        this.db.prepare("UPDATE kg_sources SET title = ?, url = ? WHERE id = ?").run(title, url, had.id as number);
        this.cache.delete(had.id as number);
      }
      return { ...this.row(had), title, url };
    }
    const low = Number((this.db.prepare("SELECT min(id) AS m FROM kg_sources").get() as Row).m ?? 0);
    const id = Math.min(low, 0) - 1;
    this.db
      .prepare("INSERT INTO kg_sources (id, key, kind, title, url, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, key, kind, title, url, new Date().toISOString());
    return { id, key, kind, title, url };
  }

  byId(id: number): Source | null {
    if (id >= 0) return null;
    let s = this.cache.get(id);
    if (!s) {
      const r = this.db.prepare("SELECT * FROM kg_sources WHERE id = ?").get(id) as Row | undefined;
      if (!r) return null;
      s = this.row(r);
      this.cache.set(id, s);
    }
    return s;
  }

  /** The id of a source, if it has one. */
  idOf(key: string): number | null {
    return ((this.db.prepare("SELECT id FROM kg_sources WHERE key = ?").get(key) as Row | undefined)?.id as number | undefined) ?? null;
  }

  /** Sources of a kind, by key (to find those whose chat is gone). */
  keys(kind: SourceKind): string[] {
    return (this.db.prepare("SELECT key FROM kg_sources WHERE kind = ?").all(kind) as Row[]).map((r) => r.key as string);
  }

  /** Drop a source (its mentions are taken out of the graphs first). */
  remove(id: number): void {
    this.db.prepare("DELETE FROM kg_sources WHERE id = ?").run(id);
    this.cache.delete(id);
  }

  /** The text last read from a source (by its hash), so an unchanged document isn't read again. */
  readSha(id: number): string | null {
    return ((this.db.prepare("SELECT sha FROM kg_sources WHERE id = ?").get(id) as Row | undefined)?.sha as string | null) ?? null;
  }
  setSha(id: number, sha: string): void {
    this.db.prepare("UPDATE kg_sources SET sha = ? WHERE id = ?").run(sha, id);
  }
}

let registry: Sources | null = null;

/** The extension's registry (set in init). */
export function setSources(s: Sources): void {
  registry = s;
}

/** A place's link: a library file opens at its page and quote; another source opens where it is. */
export function sourceUrl(fileId: number, page?: number | null, quote?: string | null): string {
  if (fileId >= 0) return libraryUrl(fileId, page, quote);
  return registry?.byId(fileId)?.url ?? "#";
}

/** A source's name for "found in …" (null for a library file). */
export function sourceTitle(fileId: number): string | null {
  return fileId < 0 ? (registry?.byId(fileId)?.title ?? "a chat") : null;
}
