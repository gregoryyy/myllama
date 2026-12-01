// Context meter and compaction endpoints (DESIGN.md §11.2, §11.5, §9):
//   POST /api/context                       ContextView for the next send (conversation or new chat)
//   POST /api/conversations/:id/compact     summarize older turns now ({modelRef?, focus?})
import type { Context } from "hono";
import { z } from "zod";
import { activePath, clampEffort, parseModelRef, type Conversation, type MessageNode } from "@myllama/core";
import { compactionStats, keptFrom, summarize } from "../compaction.ts";
import { compactablePrefix, compactionInfo, summaryFor, summaryText, type ContextService } from "../context.ts";
import type { Projects } from "../projects.ts";
import type { Store } from "@myllama/store/db";
import type { Providers } from "../providers.ts";
import type { Uploads } from "@myllama/retrieval/uploads";
import { privacyChat, type NameMap } from "@myllama/privacy/pseudonyms";
import { usageEvent } from "@myllama/stats/usage";
import type { HookBus } from "@myllama/kernel/hooks";

interface Ctx {
  store: Store;
  providers: Providers;
  context: ContextService;
  /** pseudonymization for a chat and provider (none: off) */
  privacy?: (conv: Conversation, providerId: string) => NameMap | null;
  hooks?: HookBus;
  projects?: Projects;
}

/**
 * Summarize the active path's older turns (keeping the last `compaction.keepTurns` verbatim) into a
 * summary node. Returns null when there is nothing old enough to compact.
 */
export async function runCompaction(
  { store, providers, context, privacy, hooks, projects }: Ctx,
  conv: Conversation,
  path: MessageNode[],
  opts: { auto: boolean; modelRef?: string; chatModelRef?: string; focus?: string },
  signal: AbortSignal,
): Promise<MessageNode | null> {
  const cfg = providers.config.compaction;
  const prev = summaryFor(path, store.summaryNodes(conv.id));
  const history = prev ? path.slice(prev.cut + 1) : path;
  const prefix = compactablePrefix(history, cfg.keepTurns);
  if (!prefix.length) return null;
  await hooks?.emit("before_compact", { conversationId: conv.id });

  const lastModel = [...path].reverse().find((n) => n.role === "assistant" && n.modelRef)?.modelRef;
  // the project's summary preferences (what to keep, how long, which model)
  const prefs = conv.projectId && projects?.exists(conv.projectId) ? projects.get(conv.projectId).summary : undefined;
  const ref = opts.modelRef ?? prefs?.model ?? cfg.model ?? opts.chatModelRef ?? lastModel;
  if (!ref) throw new Error("no model to summarize with");
  const model = await providers.model(ref);
  const provider = providers.get(parseModelRef(ref).provider);
  if (!model || !provider || !model.capabilities.chat) throw new Error(`summarizer model "${ref}" is not available`);
  const anthropic = providers.typeOf(model.provider) === "anthropic";
  const o = providers.override(ref);

  const previous = prev ? summaryText(prev.summary) : null;
  const text = await summarize(
    {
      llm: (req, s) =>
        privacyChat(privacy?.(conv, model.provider) ?? null, (r, sig) => provider.chat(r, sig))(
          {
            model: model.model,
            messages: req.messages,
            effort: req.effort,
            keepAlive: o?.keepAlive,
            options: { numCtx: o?.numCtx, maxOutputTokens: anthropic ? 8000 : undefined },
          },
          s,
        ),
      onUsage: (u) =>
        store.insertUsage(
          usageEvent(
            { conversationId: conv.id, provider: model.provider, modelRef: ref, kind: "compaction", billing: providers.billingOf(model.provider), contextWindow: model.contextWindow },
            u,
          ),
        ),
    },
    { previous, prefs, nodes: prefix, focus: opts.focus, summarizerWindow: (await context.windowInfo(model, provider)).window ?? undefined, effort: clampEffort(model.capabilities.effortLevels, "low") },
    signal,
  );
  const upTo = prefix.at(-1)!;
  return store.insertNode({
    conversationId: conv.id,
    parentId: upTo.id,
    role: "summary",
    modelRef: ref,
    content: [
      { type: "text", text },
      {
        type: "compaction",
        info: {
          upToNodeId: upTo.id,
          ...compactionStats(prefix, previous, text),
          modelRef: ref,
          focus: opts.focus?.trim() || undefined,
          auto: opts.auto,
          // rules and kept messages go on word for word, with what earlier summaries kept
          kept: keptFrom(prefix, prev ? (compactionInfo(prev.summary)?.kept ?? []) : []),
        },
      },
    ],
  });
}

const ContextBody = z.object({
  conversationId: z.string().optional(),
  parentId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  modelRef: z.string().min(3),
  draft: z.string().max(1_000_000).optional(),
  includeMessages: z.boolean().optional(),
  /** chat-level system prompt of a chat not created yet */
  systemPrompt: z.string().max(200_000).nullable().optional(),
  attachments: z.array(z.object({ sha: z.string(), name: z.string() })).max(20).optional(),
  /** privacy switches of a chat not created yet */
  pseudonymize: z.boolean().nullable().optional(),
  mask: z.boolean().nullable().optional(),
  library: z.boolean().nullable().optional(),
});

export async function handleContext(c: Context, { store, providers, context, uploads }: Ctx & { uploads?: Uploads }): Promise<Response> {
  const parsed = ContextBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid body" }, 400);
  const b = parsed.data;
  const model = await providers.model(b.modelRef);
  if (!model) return c.json({ error: `model "${b.modelRef}" not found` }, 404);
  let conv: Conversation | null = null;
  let path: MessageNode[] = [];
  if (b.conversationId) {
    conv = store.getConversation(b.conversationId) ?? null;
    if (!conv) return c.json({ error: "conversation not found" }, 404);
    const leaf = b.parentId !== undefined ? b.parentId : conv.activeLeafId;
    if (leaf && !store.isVisible(conv, leaf)) return c.json({ error: "message not found" }, 404);
    path = leaf ? activePath(store.visibleNodes(conv), leaf) : [];
  }
  return c.json(
    await context.view({
      conv,
      path,
      projectId: b.projectId,
      systemPrompt: b.systemPrompt,
      pseudonymize: b.pseudonymize,
      mask: b.mask,
      library: b.library,
      model,
      draft: b.draft,
      draftAttachments: (b.attachments ?? []).flatMap((a) => {
        const r = uploads?.ref(a.sha, a.name);
        return r ? [r] : [];
      }),
      includeMessages: b.includeMessages,
    }),
  );
}

const CompactBody = z.object({ modelRef: z.string().min(3).optional(), focus: z.string().max(2000).optional() });

export async function handleCompact(c: Context, ctx: Ctx): Promise<Response> {
  const parsed = CompactBody.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return c.json({ error: "invalid body" }, 400);
  const conv = ctx.store.getConversation(c.req.param("id")!);
  if (!conv) return c.json({ error: "conversation not found" }, 404);
  const path = conv.activeLeafId ? activePath(ctx.store.visibleNodes(conv), conv.activeLeafId) : [];
  const abort = new AbortController();
  c.req.raw.signal.addEventListener("abort", () => abort.abort());
  try {
    const node = await runCompaction(ctx, conv, path, { auto: false, modelRef: parsed.data.modelRef, focus: parsed.data.focus }, abort.signal);
    if (!node) return c.json({ error: `Nothing to compact yet: the last ${ctx.providers.config.compaction.keepTurns} turns are always kept verbatim.` }, 400);
    return c.json({ node });
  } catch (err) {
    return c.json({ error: (err as Error).message }, abort.signal.aborted ? 400 : 502);
  }
}
