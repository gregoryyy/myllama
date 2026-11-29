// Annotations (DESIGN.md §10.3 M23): highlights in messages with a note, colour and tags; tags and a
// colour on chats; the Notes page; a chat exported as Markdown with its highlights.
//   GET    /api/annotations?conversationId=&tag=
//   POST   /api/annotations          {conversationId, nodeId, quote, occurrence, note?, color?, tags?}
//   PATCH  /api/annotations/:id      {note?, color?, tags?}
//   DELETE /api/annotations/:id
//   GET    /api/tags                  every tag with how often it's used
//   GET    /api/conversations/:id/export   the chat (active path) as Markdown, with its highlights
//   GET    /api/notes/export?tag=     highlights as Markdown, by tag
import { activePath, CHAT_COLORS, nodeText, type Annotation, type Conversation } from "@myllama/core";
import { z } from "zod";
import { HttpError, parse, withErrors } from "../chat/http.ts";
import type { Store } from "@myllama/store/db";
import { broadcast } from "@myllama/kernel/events";
import type { Feature } from "../kernel/feature.ts";

/** A tag as stored: lower-case words joined by -, without #. */
export function cleanTag(t: string): string {
  return t
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export const cleanTags = (tags: string[]) => [...new Set(tags.map(cleanTag).filter(Boolean))].slice(0, 20);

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
export function chatMarkdown(store: Store, conv: Conversation): string {
  const nodes = store.visibleNodes(conv);
  const path = conv.activeLeafId ? activePath(nodes, conv.activeLeafId) : [];
  const notes = store.annotations({ conversationId: conv.id });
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

export const notesFeature: Feature = {
  id: "notes",
  title: "Highlights, notes and tags",
  optional: true,
  routes(app, k) {
    const { store } = k;
    const changed = (conversationId: string) => broadcast({ type: "annotations_changed", conversationId });
    app.get("/api/annotations", (c) => c.json(store.annotations({ conversationId: c.req.query("conversationId") || undefined, tag: c.req.query("tag") || undefined })));
    const create = withErrors<null>(async (c) => {
      const b = await parse(c, NewAnnotation);
      const conv = store.getConversation(b.conversationId);
      if (!conv) throw new HttpError(404, "chat not found");
      const node = store.getNode(b.nodeId);
      if (!node || node.conversationId !== conv.id && !store.isVisible(conv, node.id)) throw new HttpError(404, "message not found in this chat");
      const a = store.addAnnotation({ ...b, color: b.color as Annotation["color"], tags: cleanTags(b.tags) });
      changed(conv.id);
      return c.json(a, 201);
    });
    app.post("/api/annotations", (c) => create(c, null));
    const patch = withErrors<null>(async (c) => {
      const b = await parse(c, PatchAnnotation);
      const a = store.updateAnnotation(c.req.param("id")!, { ...b, color: b.color as Annotation["color"] | undefined, tags: b.tags ? cleanTags(b.tags) : undefined });
      if (!a) throw new HttpError(404, "highlight not found");
      changed(a.conversationId);
      return c.json(a);
    });
    app.patch("/api/annotations/:id", (c) => patch(c, null));
    app.delete("/api/annotations/:id", (c) => {
      const a = store.annotation(c.req.param("id"));
      if (!a || !store.deleteAnnotation(a.id)) return c.json({ error: "highlight not found" }, 404);
      changed(a.conversationId);
      return c.body(null, 204);
    });
    app.get("/api/tags", (c) => c.json(store.tags()));
    app.get("/api/conversations/:id/export", (c) => {
      const conv = store.getConversation(c.req.param("id"));
      if (!conv) return c.json({ error: "not found" }, 404);
      return download(chatMarkdown(store, conv), conv.title);
    });
    app.get("/api/notes/export", (c) => {
      const tag = c.req.query("tag") || undefined;
      return download(notesMarkdown(store.annotations({ tag }), tag), tag ? `notes-${tag}` : "notes");
    });
  },
};
