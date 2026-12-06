// POST /api/nodes/:id/check-citations — run the claim check on an answer and store the result with it.
import type { Context } from "hono";
import { z } from "zod";
import { citationBasis, citedClaims, clampEffort, nodeText, parseModelRef, type ContentPart } from "@myllama/core";
import { checkCitationClaims } from "@myllama/research/citationCheck";
import type { Store } from "@myllama/store/db";
import type { Uploads } from "@myllama/retrieval/uploads";
import type { Providers } from "../providers.ts";
import { HttpError } from "@myllama/extension-api/http";
import type { ModelCalls } from "@myllama/extension-api/server";

const Body = z.object({ conversationId: z.string(), modelRef: z.string().min(3).optional() });

export async function handleCheckCitations(
  c: Context,
  { store, providers, calls, uploads }: { store: Store; providers: Providers; calls: ModelCalls; uploads: Pick<Uploads, "readPage"> },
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
  const { provider: providerId } = parseModelRef(modelRef);
  const provider = providers.get(providerId);
  const model = await providers.model(modelRef);
  if (!provider || !model?.capabilities.chat) return c.json({ error: `model "${modelRef}" is not available` }, 400);
  const effort = clampEffort(model.capabilities.effortLevels, "low");
  const anthropic = providers.typeOf(providerId) === "anthropic";

  // stop if the browser goes away
  const abort = new AbortController();
  c.req.raw.signal.addEventListener("abort", () => abort.abort());

  let checked: Awaited<ReturnType<typeof checkCitationClaims>>;
  try {
    checked = await checkCitationClaims(
      basis.body,
      sources,
      {
        // masked like the chat, within the budgets, counted as a citation check with this answer
        llm: (req, signal) =>
          calls.stream(
            modelRef,
            { messages: req.messages, effort: req.effort, options: anthropic ? { maxOutputTokens: 8000 } : undefined },
            { kind: "citation_check", conversation: conv, nodeId: node.id, signal },
          ),
        fetchPage: (url, signal) => uploads.readPage(url, { signal, maxChars: 20_000 }),
      },
      abort.signal,
      { modelRef, effort },
    );
  } catch (err) {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    throw err;
  }
  if (abort.signal.aborted) return c.json({ error: "stopped" }, 400);
  const result = { ...checked, basis: basis.fromAnswer ? ("answer" as const) : ("search" as const) };

  const content: ContentPart[] = [...node.content.filter((p) => p.type !== "citation_check"), { type: "citation_check", result }];
  return c.json({ node: store.setNodeContent(node.id, content) });
}
