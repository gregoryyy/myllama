// Helpers that patch the TanStack Query cache for conversations (detail, nodes, sidebar list).
import type { Conversation, ConversationDetail, MessageNode } from "@myllama/core";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

export function useChatCache() {
  const qc = useQueryClient();
  const patchDetail = useCallback(
    (id: string, fn: (d: ConversationDetail) => ConversationDetail) =>
      qc.setQueryData<ConversationDetail>(["conversation", id], (d) => (d ? fn(d) : d)),
    [qc],
  );
  const upsertNode = (id: string, node: MessageNode, leaf?: boolean) =>
    patchDetail(id, (d) => ({
      ...d,
      conversation: leaf ? { ...d.conversation, activeLeafId: node.id } : d.conversation,
      nodes: d.nodes.some((n) => n.id === node.id) ? d.nodes.map((n) => (n.id === node.id ? node : n)) : [...d.nodes, node],
    }));
  const touchList = (conv: Conversation) =>
    qc.setQueryData<Conversation[]>(["conversations"], (list = []) => [conv, ...list.filter((c) => c.id !== conv.id)]);
  return { patchDetail, upsertNode, touchList };
}
