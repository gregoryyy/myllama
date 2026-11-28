// A chat's scratch store (DESIGN.md §10.3 M21): pages it fetched, notes the model saved, intermediate
// results. They stay outside the context until read: they show up as documents (scratch:<id>) for
// list_documents, outline and read_section, and save_note / search_scratch add to and search them.
import { estimateTokens } from "@myllama/core";
import type { DatabaseSync } from "node:sqlite";
import { ftsQuery } from "./db.ts";
import type { DocRef } from "./retrieval.ts";
import type { BuiltIn } from "./tools.ts";

export interface ScratchItem {
  id: number;
  kind: "page" | "note" | "result";
  title: string;
  source: string | null;
  tokens: number;
  createdAt: string;
}

export class Scratch {
  constructor(private readonly db: DatabaseSync) {}

  save(conversationId: string, item: { kind: ScratchItem["kind"]; title: string; text: string; source?: string | null }): ScratchItem {
    const tokens = estimateTokens(item.text);
    const at = new Date().toISOString();
    const r = this.db
      .prepare("INSERT INTO scratch (conversation_id, kind, title, source, text, tokens, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(conversationId, item.kind, item.title.slice(0, 300), item.source ?? null, item.text, tokens, at);
    const id = Number(r.lastInsertRowid);
    this.db.prepare("INSERT INTO scratch_fts (rowid, title, text) VALUES (?, ?, ?)").run(id, item.title, item.text);
    return { id, kind: item.kind, title: item.title, source: item.source ?? null, tokens, createdAt: at };
  }

  list(conversationId: string): ScratchItem[] {
    return (this.db.prepare("SELECT id, kind, title, source, tokens, created_at FROM scratch WHERE conversation_id = ? ORDER BY id").all(conversationId) as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as number,
      kind: r.kind as ScratchItem["kind"],
      title: r.title as string,
      source: (r.source as string | null) ?? null,
      tokens: r.tokens as number,
      createdAt: r.created_at as string,
    }));
  }

  text(conversationId: string, id: number): string | null {
    const r = this.db.prepare("SELECT text FROM scratch WHERE conversation_id = ? AND id = ?").get(conversationId, id) as { text: string } | undefined;
    return r?.text ?? null;
  }

  /** Keyword search in one chat's scratch: the best items with a snippet each. */
  search(conversationId: string, query: string, limit = 8): Array<{ id: number; title: string; snippet: string }> {
    const q = ftsQuery(query);
    if (!q) return [];
    return (
      this.db
        .prepare(
          "SELECT s.id, s.title, snippet(scratch_fts, 1, '«', '»', '…', 24) AS snip FROM scratch_fts JOIN scratch s ON s.id = scratch_fts.rowid WHERE scratch_fts MATCH ? AND s.conversation_id = ? ORDER BY bm25(scratch_fts) LIMIT ?",
        )
        .all(q, conversationId, limit) as Array<{ id: number; title: string; snip: string }>
    ).map((r) => ({ id: r.id, title: r.title, snippet: r.snip }));
  }

  /** The chat's scratch items as documents (handles). */
  docs(conversationId: string): DocRef[] {
    return this.list(conversationId).map((i) => ({ id: `scratch:${i.id}`, title: i.title, where: `scratch · ${i.kind === "page" ? "fetched page" : i.kind}`, tokens: i.tokens }));
  }
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** save_note and search_scratch. */
export function scratchTools(scratch: Scratch): BuiltIn[] {
  return [
    {
      local: true,
      info: { name: "save_note", title: "Save a note", description: "The model keeps an intermediate result in the chat's scratch store, outside the context." },
      def: {
        name: "save_note",
        description:
          "Save a note or an intermediate result to this chat's scratch store, so it doesn't have to stay in the context. It becomes a document you can read later (read_section, outline) and find with search_scratch.",
        parameters: { type: "object", properties: { title: { type: "string" }, text: { type: "string" } }, required: ["title", "text"] },
      },
      async run(args, ctx) {
        if (!ctx.conversationId) return { content: "No chat to save to.", summary: "Nothing saved", isError: true };
        const title = str(args.title) || "Note";
        const text = typeof args.text === "string" ? args.text : "";
        if (!text.trim()) return { content: "The note is empty.", summary: "Empty note", isError: true };
        const item = scratch.save(ctx.conversationId, { kind: "note", title, text });
        return { content: `Saved as scratch:${item.id} (≈${item.tokens} tokens).`, summary: `Saved a note: ${title}` };
      },
    },
    {
      local: true,
      info: { name: "search_scratch", title: "Search the scratch store", description: "The model searches the pages and notes it kept in this chat." },
      def: {
        name: "search_scratch",
        description: "Search this chat's scratch store (pages you fetched, notes you saved) by keywords. Returns the matching items with a snippet; read one with read_section.",
        parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      },
      async run(args, ctx) {
        if (!ctx.conversationId) return { content: "No chat.", summary: "No scratch store", isError: true };
        const q = str(args.query);
        const hits = scratch.search(ctx.conversationId, q);
        return {
          content: hits.length ? hits.map((h) => `scratch:${h.id}  ${h.title}\n  ${h.snippet}`).join("\n") : `Nothing in the scratch store matches “${q}”.`,
          summary: `Searched the scratch store for “${q}” · ${hits.length} hit${hits.length === 1 ? "" : "s"}`,
        };
      },
    },
  ];
}

/** A fetched page as the model gets it in lazy and hybrid modes: the start, and a handle for the rest. */
export function pageExcerpt(page: { url: string; title: string; text: string }, id: number, tokens: number, chars = 3000): string {
  const head = page.text.length > chars ? `${page.text.slice(0, chars).replace(/\s+\S*$/, "")}…` : page.text;
  return `# ${page.title || page.url}\n${page.url}\n\n${head}${page.text.length > chars ? `\n\n[The whole page (≈${tokens.toLocaleString("en-US")} tokens) is saved as scratch:${id}: read more with outline or read_section, or search it with search_scratch.]` : ""}`;
}
