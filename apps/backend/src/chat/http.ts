// Request helpers for the chat endpoints: body parsing, 400/404 errors as JSON, lookups that 404.
import type { Context } from "hono";
import type { z } from "zod";
import type { Conversation, MessageNode } from "@myllama/core";
import type { Store } from "@myllama/store/db";

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 413 | 500 | 503,
    message: string,
  ) {
    super(message);
  }
}

export async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

/** A handler whose HttpErrors become JSON error responses. */
export function withErrors<Ctx>(fn: (c: Context, ctx: Ctx) => Promise<Response>) {
  return async (c: Context, ctx: Ctx): Promise<Response> => {
    try {
      return await fn(c, ctx);
    } catch (err) {
      if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  };
}

export function liveConversation(store: Store, id: string): Conversation {
  const conv = store.getConversation(id);
  if (!conv) throw new HttpError(404, "conversation not found");
  return conv;
}

export function visibleNode(store: Store, conv: Conversation, nodeId: string): MessageNode {
  const node = store.getNode(nodeId);
  if (!node || !store.isVisible(conv, nodeId)) throw new HttpError(404, "message not found in this conversation");
  return node;
}
