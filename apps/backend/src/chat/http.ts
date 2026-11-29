// Request helpers for the chat endpoints: body parsing, 400/404 errors as JSON, lookups that 404.
import type { Context } from "hono";
import type { Conversation, MessageNode } from "@myllama/core";
import type { Store } from "@myllama/store/db";

// HttpError, parse and withErrors are shared with extensions (M34)
import { HttpError } from "@myllama/extension-api/http";
export { HttpError, parse, withErrors } from "@myllama/extension-api/http";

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
