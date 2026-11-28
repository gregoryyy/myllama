// POST /api/nodes/:id/check-citations — run the claim check on an answer and store the result with it.
import type { Context } from "hono";
import { z } from "zod";
import { citationBasis, citedClaims, clampEffort, nodeText, parseModelRef, type ContentPart } from "@myllama/core";
import { checkCitationClaims } from "./citationCheck.ts";
import type { Store } from "./db.ts";
import { fetchPageText } from "./pages.ts";
import type { Providers } from "./providers.ts";
import { privacyChat, type NameMap } from "./pseudonyms.ts";
import type { Conversation } from "@myllama/core";

const Body = z.object({ conversationId: z.string(), modelRef: z.string().min(3).optional() });

export async function handleCheckCitations(
  c: Context,
  { store, providers, privacy }: { store: Store; providers: Providers; privacy?: (conv: Conversation, providerId: string) => NameMap | null },
): Promise<Response> {
  const parsed = Body.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid body" }, 400);
  const conv = store.getConversation(parsed.data.conversationId);
  const node = store.getNode(c.req.param("id")!);
  if (!conv || !node || !store.isVisible(conv, node.id)) return c.json({ error: "message not found" }, 404);
  if (node.role !== "assistant") return c.json({ error: "only answers can be checked" }, 400);

  const text = nodeText(node);
  const stored = node.content.find((p): p is Extract<ContentPart, { type: "sources" }> => p.type === "sources")?.results ?? [];
  // the numbers may refer to a reference list the answer wrote itself rather than the stored results
  const basis = citationBasis(text, stored);
  const sources = basis.sources;
  if (!sources.length) return c.json({ error: "This answer has no sources to check against." }, 400);
  if (!citedClaims(basis.body, sources.length).length) return c.json({ error: "This answer doesn't cite any of its sources." }, 400);

  const modelRef = parsed.data.modelRef ?? node.modelRef;
  if (!modelRef) return c.json({ error: "no model to check with" }, 400);
  const { provider: providerId, model: modelId } = parseModelRef(modelRef);
  const provider = providers.get(providerId);
  const model = await providers.model(modelRef);
  if (!provider || !model?.capabilities.chat) return c.json({ error: `model "${modelRef}" is not available` }, 400);
  const effort = clampEffort(model.capabilities.effortLevels, "low");
  const anthropic = providers.typeOf(providerId) === "anthropic";

  // stop if the browser goes away
  const abort = new AbortController();
  c.req.raw.signal.addEventListener("abort", () => abort.abort());

  const checked = await checkCitationClaims(
    basis.body,
    sources,
    {
      llm: (req, signal) =>
        privacyChat(privacy?.(conv, providerId) ?? null, (r, s) => provider.chat(r, s))(
          { model: modelId, messages: req.messages, effort: req.effort, options: anthropic ? { maxOutputTokens: 8000 } : undefined },
          signal,
        ),
      fetchPage: (url, signal) => fetchPageText(url, { signal, maxChars: 20_000 }),
      onUsage: (u) =>
        store.insertUsage({
          conversationId: conv.id,
          nodeId: node.id,
          provider: providerId,
          modelRef,
          kind: "citation_check",
          billing: providers.billingOf(providerId),
          inputTokens: u.inputTokens,
          outputTokens: u.outputTokens,
          reasoningTokens: u.reasoningTokens,
          cacheReadTokens: u.cacheReadTokens,
          cacheWriteTokens: u.cacheWriteTokens,
          contextWindow: model.contextWindow,
          ttftMs: u.ttftMs,
          durationMs: u.durationMs,
          outputTokensPerSec: u.outputTokensPerSec,
          estimated: u.estimated ?? false,
        }),
    },
    abort.signal,
    { modelRef, effort },
  );
  if (abort.signal.aborted) return c.json({ error: "stopped" }, 400);
  const result = { ...checked, basis: basis.fromAnswer ? ("answer" as const) : ("search" as const) };

  const content: ContentPart[] = [...node.content.filter((p) => p.type !== "citation_check"), { type: "citation_check", result }];
  return c.json({ node: store.setNodeContent(node.id, content) });
}
