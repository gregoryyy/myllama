// Highlights with a note, colour and tags (M23), in the notes extension's own tables. Databases from
// before v0.9 already have them (the core created them in its migration 23), so the first step only
// creates what is missing.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { CHAT_COLORS, type ChatColor, type ChatSearchExtra } from "@myllama/core";
import { migrate } from "@myllama/extension-api/migrate";
import type { Annotation } from "../types.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  quote TEXT NOT NULL,
  occurrence INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'yellow',
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS annotations_conversation ON annotations (conversation_id);
CREATE VIRTUAL TABLE IF NOT EXISTS annotations_fts USING fts5(quote, note, tags, annotation_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');
`;

const SELECT = "SELECT a.*, c.title AS chat_title FROM annotations a JOIN conversations c ON c.id = a.conversation_id";

function parseTags(v: unknown): string[] {
  try {
    const t = JSON.parse(String(v ?? "[]")) as unknown;
    return Array.isArray(t) ? t.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export class Annotations {
  constructor(private readonly db: DatabaseSync) {
    migrate(db, "notes.annotations", [SCHEMA]);
  }

  private row(r: Record<string, unknown>): Annotation {
    return {
      id: r.id as string,
      conversationId: r.conversation_id as string,
      nodeId: r.node_id as string,
      quote: r.quote as string,
      occurrence: r.occurrence as number,
      note: r.note as string,
      color: ((CHAT_COLORS as readonly string[]).includes(r.color as string) ? r.color : "yellow") as ChatColor,
      tags: parseTags(r.tags),
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      ...(r.chat_title ? { chatTitle: r.chat_title as string } : {}),
    };
  }

  private index(a: Annotation): void {
    this.db.prepare("DELETE FROM annotations_fts WHERE annotation_id = ?").run(a.id);
    this.db.prepare("INSERT INTO annotations_fts (quote, note, tags, annotation_id) VALUES (?, ?, ?, ?)").run(a.quote, a.note, a.tags.join(" "), a.id);
  }

  add(a: Pick<Annotation, "conversationId" | "nodeId" | "quote" | "occurrence" | "note" | "color" | "tags">): Annotation {
    const id = randomUUID();
    const at = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO annotations (id, conversation_id, node_id, quote, occurrence, note, color, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, a.conversationId, a.nodeId, a.quote, a.occurrence, a.note, a.color, JSON.stringify(a.tags), at, at);
    const out = this.get(id)!;
    this.index(out);
    return out;
  }

  get(id: string): Annotation | undefined {
    const r = this.db.prepare(`${SELECT} WHERE a.id = ?`).get(id) as Record<string, unknown> | undefined;
    return r ? this.row(r) : undefined;
  }

  update(id: string, patch: Partial<Pick<Annotation, "note" | "color" | "tags">>): Annotation | undefined {
    const cur = this.get(id);
    if (!cur) return undefined;
    const next = { ...cur, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as Annotation;
    this.db
      .prepare("UPDATE annotations SET note = ?, color = ?, tags = ?, updated_at = ? WHERE id = ?")
      .run(next.note, next.color, JSON.stringify(next.tags), new Date().toISOString(), id);
    const out = this.get(id)!;
    this.index(out);
    return out;
  }

  delete(id: string): boolean {
    this.db.prepare("DELETE FROM annotations_fts WHERE annotation_id = ?").run(id);
    return Number(this.db.prepare("DELETE FROM annotations WHERE id = ?").run(id).changes) > 0;
  }

  /** Highlights of one chat, or all (newest first), or those with a tag. Only chats that aren't deleted. */
  list(opts: { conversationId?: string; tag?: string } = {}): Annotation[] {
    const rows = (
      opts.conversationId
        ? this.db.prepare(`${SELECT} WHERE a.conversation_id = ? ORDER BY a.created_at`).all(opts.conversationId)
        : this.db.prepare(`${SELECT} WHERE c.deleted_at IS NULL ORDER BY a.created_at DESC`).all()
    ) as Array<Record<string, unknown>>;
    const list = rows.map((r) => this.row(r));
    return opts.tag ? list.filter((a) => a.tags.includes(opts.tag!)) : list;
  }

  /** Every tag, on highlights and on chats (`chatTags`: each chat's), with how often it's used. */
  tags(chatTags: string[][]): Array<{ tag: string; highlights: number; chats: number }> {
    const counts = new Map<string, { highlights: number; chats: number }>();
    const bump = (t: string, k: "highlights" | "chats") => {
      const c = counts.get(t) ?? { highlights: 0, chats: 0 };
      c[k]++;
      counts.set(t, c);
    };
    for (const a of this.list()) for (const t of a.tags) bump(t, "highlights");
    for (const tags of chatTags) for (const t of tags) bump(t, "chats");
    return [...counts.entries()]
      .map(([tag, c]) => ({ tag, ...c }))
      .sort((a, b) => b.highlights + b.chats - (a.highlights + a.chats) || a.tag.localeCompare(b.tag));
  }

  /** Chat search (the chat_search hook): highlights whose quote, note or tags match the FTS query. */
  searchHits(match: string): ChatSearchExtra[] {
    const rows = this.db
      .prepare(
        `SELECT annotation_id, snippet(annotations_fts, 1, char(1), char(2), '…', 16) AS snip, bm25(annotations_fts) AS rank FROM annotations_fts WHERE annotations_fts MATCH ? ORDER BY rank LIMIT 200`,
      )
      .all(match) as Array<{ annotation_id: string; snip: string; rank: number }>;
    const out: ChatSearchExtra[] = [];
    for (const r of rows) {
      const a = this.get(r.annotation_id);
      if (!a) continue;
      const quote = a.quote.length > 80 ? `${a.quote.slice(0, 77)}…` : a.quote;
      const snippet = `“${quote}”${a.note ? ` — ${r.snip.includes("\u0001") ? r.snip : a.note}` : ""}`;
      out.push({
        conversationId: a.conversationId,
        rank: r.rank,
        hit: { nodeId: a.nodeId, role: "note", snippet: snippet.replace(/\s+/g, " ").trim(), createdAt: a.createdAt, annotationId: a.id },
      });
    }
    return out;
  }
}
