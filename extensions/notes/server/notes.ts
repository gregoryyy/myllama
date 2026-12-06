// Annotations (ROAD.md §3 M23): highlights in messages with a note, colour and tags; tags and a
// colour on chats; the Notes page; a chat exported as Markdown with its highlights.
// Routes, under /api/ext/notes:
//   GET    /annotations?conversationId=&tag=
//   POST   /annotations          {conversationId, nodeId, quote, occurrence, note?, color?, tags?}
//   PATCH  /annotations/:id      {note?, color?, tags?}
//   DELETE /annotations/:id
//   GET    /tags                 every tag with how often it's used
//   GET    /chats/:id/export     the chat (active path) as Markdown, with its highlights
//   GET    /export?tag=          highlights as Markdown, by tag
import { activePath, CHAT_COLORS, cleanTags, nodeText, type Conversation } from "@myllama/core";
import type { Annotation } from "../types.ts";
import type { Annotations } from "./annotations.ts";
import type { Hono } from "hono";
import { z } from "zod";
import { HttpError, parse, withErrors } from "@myllama/extension-api/http";
import type { ChatStore, ServerEvent } from "@myllama/extension-api/server";

export { cleanTags };

const Color = z.enum(CHAT_COLORS as unknown as [string, ...string[]]);
const NewAnnotation = z.object({
  conversationId: z.string(),
  nodeId: z.string(),
  quote: z.string().trim().min(1).max(5000),
  occurrence: z.number().int().min(0).max(10_000).default(0),
  note: z.string().max(20_000).default(""),
  color: Color.default("yellow"),
  tags: z.array(z.string().max(60)).max(20).default([]),
});
const PatchAnnotation = z.object({ note: z.string().max(20_000).optional(), color: Color.optional(), tags: z.array(z.string().max(60)).max(20).optional() });

const quoteBlock = (a: Annotation) =>
  [
    `> ${a.quote.replace(/\n+/g, "\n> ")}`,
    // blank lines, or the note would read as part of the quote
    a.note ? `\n\n${a.note}` : "",
    a.tags.length ? `\n\n${a.tags.map((t) => `#${t}`).join(" ")}` : "",
  ].join("");

/** A chat as Markdown: its messages on the active path, each followed by its highlights and notes. */
export function chatMarkdown(store: ChatStore, conv: Conversation, notes: Annotation[]): string {
  const nodes = store.visibleNodes(conv);
  const path = conv.activeLeafId ? activePath(nodes, conv.activeLeafId) : [];
  const out = [`# ${conv.title}`, ""];
  if (conv.tags?.length) out.push(conv.tags.map((t) => `#${t}`).join(" "), "");
  for (const n of path) {
    if (n.role !== "user" && n.role !== "assistant") continue;
    out.push(`## ${n.role === "user" ? "You" : `Answer${n.modelRef ? ` (${n.modelRef})` : ""}`}`, "", nodeText(n).trim(), "");
    const mine = notes.filter((a) => a.nodeId === n.id);
    if (mine.length) {
      out.push(`**Highlights**`, "");
      for (const a of mine) out.push(quoteBlock(a), "");
    }
  }
  return `${out.join("\n").trim()}\n`;
}

/** Highlights as Markdown, grouped by tag (untagged last). */
export function notesMarkdown(list: Annotation[], tag?: string): string {
  const out = [tag ? `# Notes tagged #${tag}` : "# Notes", ""];
  const groups = new Map<string, Annotation[]>();
  for (const a of list) for (const t of tag ? [tag] : a.tags.length ? a.tags : [""]) groups.set(t, [...(groups.get(t) ?? []), a]);
  for (const [t, items] of [...groups.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))) {
    if (!tag) out.push(`## ${t ? `#${t}` : "Untagged"}`, "");
    for (const a of items) out.push(`${quoteBlock(a)}\n\n— ${a.chatTitle ?? "a chat"}, ${a.createdAt.slice(0, 10)}`, "");
  }
  return `${out.join("\n").trim()}\n`;
}

const download = (text: string, name: string) =>
  new Response(text, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": `attachment; filename="${name.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "export"}.md"`,
    },
  });

export function mountNotesRoutes(app: Hono, ctx: { store: ChatStore; notes: Annotations; broadcast: (ev: ServerEvent) => void }): void {
  const { store, notes } = ctx;
  {
    const changed = (conversationId: string) => ctx.broadcast({ type: "annotations_changed", conversationId });
    app.get("/annotations", (c) => c.json(notes.list({ conversationId: c.req.query("conversationId") || undefined, tag: c.req.query("tag") || undefined })));
    const create = withErrors<null>(async (c) => {
      const b = await parse(c, NewAnnotation);
      const conv = store.getConversation(b.conversationId);
      if (!conv) throw new HttpError(404, "chat not found");
      const node = store.getNode(b.nodeId);
      if (!node || (node.conversationId !== conv.id && !store.isVisible(conv, node.id))) throw new HttpError(404, "message not found in this chat");
      const a = notes.add({ ...b, color: b.color as Annotation["color"], tags: cleanTags(b.tags) });
      changed(conv.id);
      return c.json(a, 201);
    });
    app.post("/annotations", (c) => create(c, null));
    const patch = withErrors<null>(async (c) => {
      const b = await parse(c, PatchAnnotation);
      const a = notes.update(c.req.param("id")!, {
        ...b,
        color: b.color as Annotation["color"] | undefined,
        tags: b.tags ? cleanTags(b.tags) : undefined,
      });
      if (!a) throw new HttpError(404, "highlight not found");
      changed(a.conversationId);
      return c.json(a);
    });
    app.patch("/annotations/:id", (c) => patch(c, null));
    app.delete("/annotations/:id", (c) => {
      const a = notes.get(c.req.param("id"));
      if (!a || !notes.delete(a.id)) return c.json({ error: "highlight not found" }, 404);
      changed(a.conversationId);
      return c.body(null, 204);
    });
    app.get("/tags", (c) => c.json(notes.tags(store.listConversations().map((conv) => conv.tags ?? []))));
    app.get("/chats/:id/export", (c) => {
      const conv = store.getConversation(c.req.param("id"));
      if (!conv) return c.json({ error: "not found" }, 404);
      return download(chatMarkdown(store, conv, notes.list({ conversationId: conv.id })), conv.title);
    });
    app.get("/export", (c) => {
      const tag = c.req.query("tag") || undefined;
      return download(notesMarkdown(notes.list({ tag }), tag), tag ? `notes-${tag}` : "notes");
    });
  }
}
