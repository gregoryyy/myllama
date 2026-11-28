// Starred answers: a bookmark on an assistant message, listed on the Starred page.
//   PUT /api/nodes/:id/star   { starred: boolean }
//   GET /api/starred          starred answers, newest star first, each with its question and a chat it's in
import type { Hono } from "hono";
import { z } from "zod";
import { nodeText, type StarredAnswer } from "@myllama/core";
import { parse, withErrors, HttpError } from "./chat/http.ts";
import type { Store } from "./db.ts";

const StarBody = z.object({ starred: z.boolean() });

/** Markdown as plain text for a short preview: no markers, links as their text, no citation numbers. */
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " ") // code blocks
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ") // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // links → their text
    .replace(/[ \t]*\[\d+(?:[,–-]\s*\d+)*\]/g, "") // citation markers [1], [2,3]
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, "") // headings, quotes, list markers
    .replace(/^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*$/gm, " ") // table rules
    .replace(/\|/g, " ")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s.,;:!?)]|$)/gm, "$1$2") // *emphasis*
    .replace(/<[^>]+>/g, " ");
}

/** The first characters of a text, cut at a word, for the list. */
function excerpt(text: string, max: number): string {
  const t = plainText(text).replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).trimEnd()}…`;
}

export function starredAnswers(store: Store): StarredAnswer[] {
  return store.starredNodes().flatMap(({ node, conversation }) => {
    if (!conversation) return [];
    const question = node.parentId ? store.getNode(node.parentId) : undefined;
    return [
      {
        nodeId: node.id,
        starredAt: node.starredAt!,
        createdAt: node.createdAt,
        modelRef: node.modelRef,
        question: question ? excerpt(nodeText(question), 200) : "",
        answer: excerpt(nodeText(node), 600),
        conversation: { id: conversation.id, title: conversation.title, projectId: conversation.projectId ?? null },
      },
    ];
  });
}

export function mountStarRoutes(app: Hono, ctx: { store: Store }): void {
  const star = withErrors<{ store: Store }>(async (c, { store }) => {
    const { starred } = await parse(c, StarBody);
    const node = store.getNode(c.req.param("id")!);
    if (!node) throw new HttpError(404, "message not found");
    if (node.role !== "assistant") throw new HttpError(400, "only answers can be starred");
    return c.json(store.setStarred(node.id, starred));
  });
  app.put("/api/nodes/:id/star", (c) => star(c, ctx));
  app.get("/api/starred", (c) => c.json(starredAnswers(ctx.store)));
}
