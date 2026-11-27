// POST /api/messages: append a user node, stream the assistant reply over SSE, persist it and its usage.
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  activePath,
  nodeText,
  parseModelRef,
  type ChatMessage,
  type ContentPart,
  type ServerChatEvent,
  type StopReason,
  type Usage,
} from "@myllama/core";
import { readGlobalAgentsMd } from "./config.ts";
import type { Store } from "./db.ts";
import type { Providers } from "./providers.ts";

const SendBody = z.object({
  conversationId: z.string().optional(),
  parentId: z.string().nullable().optional(),
  text: z.string().min(1).max(1_000_000),
  modelRef: z.string().min(3),
  think: z.union([z.boolean(), z.enum(["low", "medium", "high"])]).optional(),
});

export function titleFrom(text: string): string {
  const line = text.trim().split("\n").find((l) => l.trim()) ?? "New chat";
  const clean = line.replace(/^[#>*\-\s]+/, "").trim();
  return clean.length > 60 ? `${clean.slice(0, 57).trimEnd()}…` : clean || "New chat";
}

/** Flatten the active path into provider messages. Assistant turns with no text (errors) are skipped. */
export function toChatMessages(path: ReturnType<typeof activePath>, system: string | null): ChatMessage[] {
  const out: ChatMessage[] = [];
  if (system) out.push({ role: "system", content: system });
  for (const n of path) {
    if (n.role === "user") out.push({ role: "user", content: nodeText(n) });
    else if (n.role === "assistant") {
      const text = nodeText(n);
      if (text) out.push({ role: "assistant", content: text });
    }
  }
  return out;
}

export async function handleSend(c: Context, store: Store, providers: Providers): Promise<Response> {
  const parsed = SendBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.issues.map((i) => i.message).join("; ") }, 400);
  const body = parsed.data;

  let providerId: string;
  let modelId: string;
  try {
    ({ provider: providerId, model: modelId } = parseModelRef(body.modelRef));
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
  const provider = providers.get(providerId);
  if (!provider) return c.json({ error: `provider "${providerId}" is not configured` }, 400);
  const model = await providers.model(body.modelRef);
  if (!model) return c.json({ error: `model "${body.modelRef}" not found` }, 404);
  if (!model.capabilities.chat) return c.json({ error: `model "${body.modelRef}" does not support chat` }, 400);

  // conversation + parent
  let conversation = body.conversationId ? store.getConversation(body.conversationId) : store.createConversation(titleFrom(body.text));
  if (!conversation) return c.json({ error: "conversation not found" }, 404);
  const parentId = body.parentId !== undefined ? body.parentId : conversation.activeLeafId;
  if (parentId) {
    const parent = store.getNode(parentId);
    if (!parent || parent.conversationId !== conversation.id) return c.json({ error: "parent node not in this conversation" }, 400);
  }

  const think = body.think ?? (model.capabilities.thinking ? true : undefined);
  const userNode = store.insertNode({
    conversationId: conversation.id,
    parentId: parentId ?? null,
    role: "user",
    content: [{ type: "text", text: body.text }],
  });
  const assistantNode = store.insertNode({
    conversationId: conversation.id,
    parentId: userNode.id,
    role: "assistant",
    content: [],
    modelRef: body.modelRef,
    think,
  });
  conversation = store.updateConversation(conversation.id, {
    activeLeafId: assistantNode.id,
    rootId: conversation.rootId ?? userNode.id,
  })!;

  const nodes = store.listNodes(conversation.id);
  const messages = toChatMessages(activePath(nodes, userNode.id), readGlobalAgentsMd());
  const override = providers.config.modelOverrides[body.modelRef];

  return streamSSE(c, async (stream) => {
    const abort = new AbortController();
    stream.onAbort(() => abort.abort());
    const send = async (e: ServerChatEvent) => {
      if (stream.aborted) return;
      try {
        await stream.writeSSE({ data: JSON.stringify(e) });
      } catch {
        abort.abort();
      }
    };

    await send({ type: "conversation", conversation: conversation! });
    await send({ type: "user_node", node: userNode });
    await send({ type: "assistant_node", node: assistantNode });

    let text = "";
    let thinking = "";
    let usage: Usage | undefined;
    let stopReason: StopReason = "error";
    let error: string | undefined;

    try {
      for await (const ev of provider.chat(
        {
          model: modelId,
          messages,
          think,
          keepAlive: override?.keepAlive,
          options: { numCtx: override?.numCtx, temperature: override?.temperature },
        },
        abort.signal,
      )) {
        if (ev.type === "text_delta") text += ev.text;
        else if (ev.type === "thinking_delta") thinking += ev.text;
        else if (ev.type === "usage") usage = ev.usage;
        else if (ev.type === "done") {
          stopReason = ev.stopReason;
          error = ev.error;
        }
        await send(ev);
      }
    } catch (err) {
      stopReason = abort.signal.aborted ? "aborted" : "error";
      error = abort.signal.aborted ? undefined : (err as Error).message;
    }
    if (abort.signal.aborted && stopReason !== "end") stopReason = "aborted";

    const content: ContentPart[] = [];
    if (thinking) content.push({ type: "thinking", text: thinking });
    if (text) content.push({ type: "text", text });
    const finished = store.finishNode(assistantNode.id, { content, usage, stopReason, error });

    if (usage) {
      store.insertUsage({
        conversationId: conversation!.id,
        nodeId: assistantNode.id,
        provider: providerId,
        modelRef: body.modelRef,
        kind: "chat",
        billing: "local",
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        contextWindow: override?.numCtx ?? model.contextWindow,
        contextUsedAtSend: usage.inputTokens,
        ttftMs: usage.ttftMs,
        durationMs: usage.durationMs,
        outputTokensPerSec: usage.outputTokensPerSec,
        estimated: usage.estimated ?? false,
      });
    }

    const conv = store.getConversation(conversation!.id)!;
    await send({ type: "final", node: finished, conversation: conv });
  });
}
