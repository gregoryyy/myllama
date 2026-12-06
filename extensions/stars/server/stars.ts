// Starred answers: a bookmark on an assistant message, listed on the Starred page.
//   PUT /api/ext/stars/nodes/:id   { starred: boolean }
//   GET /api/ext/stars             starred answers, newest star first, each with its question and a chat it's in
import type { Hono } from "hono";
import { z } from "zod";
import { nodeText } from "@myllama/core";
import type { StarredAnswer } from "../types.ts";
import { parse, withErrors, HttpError } from "@myllama/extension-api/http";
import type { ChatStore } from "@myllama/extension-api/server";
import { plainText } from "@myllama/common/plainText";

const StarBody = z.object({ starred: z.boolean() });

/** The first characters of a text, cut at a word, for the list. */
function excerpt(text: string, max: number): string {
  const t = plainText(text).replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).trimEnd()}…`;
}

export function starredAnswers(store: ChatStore): StarredAnswer[] {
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

export function mountStarRoutes(app: Hono, ctx: { store: ChatStore }): void {
  const star = withErrors<{ store: ChatStore }>(async (c, { store }) => {
    const { starred } = await parse(c, StarBody);
    const node = store.getNode(c.req.param("id")!);
    if (!node) throw new HttpError(404, "message not found");
    if (node.role !== "assistant") throw new HttpError(400, "only answers can be starred");
    return c.json(store.setStarred(node.id, starred));
  });
  app.put("/nodes/:id", (c) => star(c, ctx));
  app.get("/", (c) => c.json(starredAnswers(ctx.store)));
}
