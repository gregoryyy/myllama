// Chat endpoints. All three stream the assistant reply over SSE and persist it with its usage:
//   POST /api/messages          new user message (optionally under a given parent)
//   POST /api/nodes/:id/edit    new sibling of a user message, then a reply   (DESIGN.md §4.2)
//   POST /api/nodes/:id/retry   new sibling of an assistant message           (DESIGN.md §4.4)
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  activePath,
  nodeText,
  parseModelRef,
  type ChatMessage,
  type ChatRequest,
  type ContentPart,
  type Conversation,
  type MessageNode,
  type ModelInfo,
  type Provider,
  type ServerChatEvent,
  type StopReason,
  type Usage,
} from "@myllama/core";
import { readGlobalAgentsMd } from "./config.ts";
import type { Store } from "./db.ts";
import type { Providers } from "./providers.ts";

const Think = z.union([z.boolean(), z.enum(["low", "medium", "high"])]).optional();

const SendBody = z.object({
  conversationId: z.string().optional(),
  parentId: z.string().nullable().optional(),
  text: z.string().min(1).max(1_000_000),
  modelRef: z.string().min(3),
  think: Think,
});
const EditBody = z.object({
  conversationId: z.string(),
  text: z.string().min(1).max(1_000_000),
  modelRef: z.string().min(3),
  think: Think,
});
const RetryBody = z.object({
  conversationId: z.string(),
  modelRef: z.string().min(3).optional(),
  think: Think,
});

export function titleFrom(text: string): string {
  const line = text.trim().split("\n").find((l) => l.trim()) ?? "New chat";
  const clean = line.replace(/^[#>*\-\s]+/, "").trim();
  return clean.length > 60 ? `${clean.slice(0, 57).trimEnd()}…` : clean || "New chat";
}

/** Flatten the active path into provider messages. Assistant turns with no text (errors) are skipped. */
export function toChatMessages(path: MessageNode[], system: string | null): ChatMessage[] {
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

class HttpError extends Error {
  constructor(
    readonly status: 400 | 404,
    message: string,
  ) {
    super(message);
  }
}

interface Ctx {
  store: Store;
  providers: Providers;
}

interface ResolvedModel {
  provider: Provider;
  providerId: string;
  modelId: string;
  model: ModelInfo;
  ref: string;
}

async function resolveModel(providers: Providers, ref: string): Promise<ResolvedModel> {
  let providerId: string;
  let modelId: string;
  try {
    ({ provider: providerId, model: modelId } = parseModelRef(ref));
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
  const provider = providers.get(providerId);
  if (!provider) throw new HttpError(400, `provider "${providerId}" is not configured`);
  const model = await providers.model(ref);
  if (!model) throw new HttpError(404, `model "${ref}" not found`);
  if (!model.capabilities.chat) throw new HttpError(400, `model "${ref}" does not support chat`);
  return { provider, providerId, modelId, model, ref };
}

/** Thinking only for models that support it; default on. */
function thinkFor(model: ModelInfo, requested: ChatRequest["think"] | undefined): ChatRequest["think"] | undefined {
  if (!model.capabilities.thinking) return undefined;
  return requested ?? true;
}

async function parse<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

function liveConversation(store: Store, id: string): Conversation {
  const conv = store.getConversation(id);
  if (!conv) throw new HttpError(404, "conversation not found");
  return conv;
}

function visibleNode(store: Store, conv: Conversation, nodeId: string): MessageNode {
  const node = store.getNode(nodeId);
  if (!node || !store.isVisible(conv, nodeId)) throw new HttpError(404, "message not found in this conversation");
  return node;
}

function withErrors(fn: (c: Context, ctx: Ctx) => Promise<Response>) {
  return async (c: Context, ctx: Ctx): Promise<Response> => {
    try {
      return await fn(c, ctx);
    } catch (err) {
      if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  };
}

/** Insert a user node under `parentId` and stream a reply to it. */
async function userTurn(
  c: Context,
  { store, providers }: Ctx,
  args: { conversation: Conversation | null; parentId: string | null; text: string; modelRef: string; think?: ChatRequest["think"] },
): Promise<Response> {
  const rm = await resolveModel(providers, args.modelRef);
  let conversation = args.conversation ?? store.createConversation(titleFrom(args.text));
  const userNode = store.insertNode({
    conversationId: conversation.id,
    parentId: args.parentId,
    role: "user",
    content: [{ type: "text", text: args.text }],
  });
  if (!conversation.rootId) conversation = store.updateConversation(conversation.id, { rootId: userNode.id })!;
  return streamReply(c, { store, providers }, { conversation, userNode, rm, think: thinkFor(rm.model, args.think), emitUser: true });
}

export const handleSend = withErrors(async (c, ctx) => {
  const body = await parse(c, SendBody);
  const conversation = body.conversationId ? liveConversation(ctx.store, body.conversationId) : null;
  let parentId: string | null = null;
  if (conversation) {
    parentId = body.parentId !== undefined ? body.parentId : conversation.activeLeafId;
    if (parentId) visibleNode(ctx.store, conversation, parentId);
  }
  return userTurn(c, ctx, { conversation, parentId, text: body.text, modelRef: body.modelRef, think: body.think });
});

export const handleEdit = withErrors(async (c, ctx) => {
  const body = await parse(c, EditBody);
  const conversation = liveConversation(ctx.store, body.conversationId);
  const node = visibleNode(ctx.store, conversation, c.req.param("id")!);
  if (node.role !== "user") throw new HttpError(400, "only user messages can be edited");
  return userTurn(c, ctx, { conversation, parentId: node.parentId, text: body.text, modelRef: body.modelRef, think: body.think });
});

export const handleRetry = withErrors(async (c, ctx) => {
  const body = await parse(c, RetryBody);
  const conversation = liveConversation(ctx.store, body.conversationId);
  const node = visibleNode(ctx.store, conversation, c.req.param("id")!);
  if (node.role !== "assistant" || !node.parentId) throw new HttpError(400, "only assistant replies can be retried");
  const userNode = visibleNode(ctx.store, conversation, node.parentId);
  const modelRef = body.modelRef ?? node.modelRef;
  if (!modelRef) throw new HttpError(400, "no model given");
  const rm = await resolveModel(ctx.providers, modelRef);
  const think = thinkFor(rm.model, body.think ?? (modelRef === node.modelRef ? node.think : undefined));
  return streamReply(c, ctx, { conversation, userNode, rm, think, emitUser: false });
});

/** Create an assistant node under `userNode`, make it the active leaf, and stream the reply into it. */
function streamReply(
  c: Context,
  { store, providers }: Ctx,
  args: { conversation: Conversation; userNode: MessageNode; rm: ResolvedModel; think?: ChatRequest["think"]; emitUser: boolean },
): Response {
  const { userNode, rm, think } = args;
  const assistantNode = store.insertNode({
    conversationId: args.conversation.id,
    parentId: userNode.id,
    role: "assistant",
    content: [],
    modelRef: rm.ref,
    think,
  });
  const conversation = store.updateConversation(args.conversation.id, { activeLeafId: assistantNode.id })!;
  const messages = toChatMessages(activePath(store.visibleNodes(conversation), userNode.id), readGlobalAgentsMd());
  const override = providers.config.modelOverrides[rm.ref];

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

    await send({ type: "conversation", conversation });
    if (args.emitUser) await send({ type: "user_node", node: userNode });
    await send({ type: "assistant_node", node: assistantNode });

    let text = "";
    let thinking = "";
    let usage: Usage | undefined;
    let stopReason: StopReason = "error";
    let error: string | undefined;

    try {
      for await (const ev of rm.provider.chat(
        {
          model: rm.modelId,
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
        conversationId: conversation.id,
        nodeId: assistantNode.id,
        provider: rm.providerId,
        modelRef: rm.ref,
        kind: "chat",
        billing: "local",
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        contextWindow: override?.numCtx ?? rm.model.contextWindow,
        contextUsedAtSend: usage.inputTokens,
        ttftMs: usage.ttftMs,
        durationMs: usage.durationMs,
        outputTokensPerSec: usage.outputTokensPerSec,
        estimated: usage.estimated ?? false,
      });
    }

    await send({ type: "final", node: finished, conversation: store.getConversation(conversation.id) ?? conversation });
  });
}

const BranchBody = z.object({ conversationId: z.string() });

export const handleBranch = withErrors(async (c, { store }) => {
  const body = await parse(c, BranchBody);
  const conversation = liveConversation(store, body.conversationId);
  const node = visibleNode(store, conversation, c.req.param("id")!);
  const branch = store.branchConversation(node.id, conversation.title);
  return c.json(branch, 201);
});

const PatchConversation = z
  .object({ title: z.string().min(1).max(200).optional(), activeLeafId: z.string().optional() })
  .refine((b) => b.title !== undefined || b.activeLeafId !== undefined, "nothing to update");

export const handlePatchConversation = withErrors(async (c, { store }) => {
  const body = await parse(c, PatchConversation);
  const conversation = liveConversation(store, c.req.param("id")!);
  if (body.activeLeafId) visibleNode(store, conversation, body.activeLeafId);
  const updated = store.updateConversation(
    conversation.id,
    { title: body.title, activeLeafId: body.activeLeafId },
    // switching versions isn't new activity; renaming is
    { touch: body.title !== undefined },
  );
  return c.json(updated);
});
