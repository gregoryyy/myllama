// canvas.auto: ask (ROAD.md M33): a document the model offered in its answer becomes a canvas
// document when you open it: version 1 is what it wrote, tied to that answer like any other.
import { normalizeDocType } from "@myllama/documents/documents";
import { HttpError, withErrors } from "./http.ts";
import type { ChatCtx } from "./models.ts";

export const handleOpenOffer = withErrors<ChatCtx>(async (c, { store, documents }) => {
  const node = store.getNode(c.req.param("id")!);
  const at = Number(c.req.param("index"));
  if (!node) throw new HttpError(404, "answer not found");
  const offers = node.content.filter((p) => p.type === "document_offer");
  const offer = offers[at];
  if (!offer || offer.type !== "document_offer") throw new HttpError(404, "no such offered document");
  const conv = store.getConversation(node.conversationId);
  if (!conv) throw new HttpError(404, "conversation not found");
  // opened before: the same document
  if (offer.documentId && documents.get(offer.documentId)) return c.json({ documentId: offer.documentId });
  const view = documents.create({
    title: offer.title,
    type: normalizeDocType(offer.docType),
    language: offer.language,
    content: offer.content,
    conversationId: conv.id,
    author: "model",
    nodeId: node.id,
    modelRef: node.modelRef ?? undefined,
  });
  offer.documentId = view.document.id;
  store.setNodeContent(node.id, node.content);
  if (!conv.openDocuments?.includes(view.document.id)) store.updateConversation(conv.id, { openDocuments: [...(conv.openDocuments ?? []), view.document.id] }, { touch: false });
  return c.json({ documentId: view.document.id });
});
