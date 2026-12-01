// The context meter's data for a chat or a new chat (DESIGN.md §11.2): what would be sent with the
// draft (debounced), refreshed when the chat changes, plus compacting on demand. Split out of ChatView.
import type { Conversation, MessageNode, PrivacySwitches } from "@myllama/core";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api.ts";

export function useContextMeter(o: {
  conversationId: string | null;
  conversation: Conversation | undefined;
  nodeCount: number | undefined;
  loaded: boolean;
  newChatProject: string | undefined;
  pendingSystem: string;
  pendingPrivacy: PrivacySwitches;
  /** the composer's Library switch, as it stands */
  library: boolean;
  modelRef: string | null;
  draft: string;
  attachments: Array<{ sha: string; name: string }>;
  busy: boolean;
  upsertNode: (conversationId: string, node: MessageNode) => void;
  setActionError: (e: string | null) => void;
}) {
  const qc = useQueryClient();
  const { conversationId, conversation, pendingPrivacy, modelRef } = o;
  const [meterDraft, setMeterDraft] = useState(o.draft);
  useEffect(() => {
    const t = setTimeout(() => setMeterDraft(o.draft), 400);
    return () => clearTimeout(t);
  }, [o.draft]);
  const [open, setOpen] = useState(false);
  const [compacting, setCompacting] = useState(false);

  const request = modelRef
    ? {
        conversationId: conversationId ?? undefined,
        projectId: conversationId ? undefined : (o.newChatProject ?? null),
        systemPrompt: conversationId ? undefined : o.pendingSystem || null,
        ...(conversationId ? {} : pendingPrivacy),
        modelRef,
        library: o.library,
        draft: meterDraft.startsWith("/") ? "" : meterDraft,
        attachments: o.attachments.length ? o.attachments : undefined,
      }
    : null;
  const query = useQuery({
    queryKey: [
      "context",
      conversationId,
      conversation?.activeLeafId,
      conversation?.projectId,
      conversation?.systemPrompt,
      o.nodeCount,
      o.newChatProject,
      o.pendingSystem,
      pendingPrivacy.pseudonymize,
      pendingPrivacy.mask,
      conversation?.pseudonymize,
      conversation?.mask,
      o.library,
      modelRef,
      request?.draft,
      o.attachments.map((f) => f.sha).join(","),
    ],
    queryFn: ({ signal }) => api.context(request!, signal),
    enabled: !!request && !o.busy && (!conversationId || o.loaded),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    retry: false,
  });

  const compactNow = async (focus?: string) => {
    if (!conversationId) return;
    setCompacting(true);
    o.setActionError(null);
    try {
      const { node } = await api.compact(conversationId, { focus: focus?.trim() || undefined });
      o.upsertNode(conversationId, node);
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ["context"] });
    } catch (err) {
      o.setActionError(`Couldn't compact: ${(err as Error).message}`);
    } finally {
      setCompacting(false);
    }
  };

  return { request, view: query.data, open, setOpen, compacting, compactNow };
}
