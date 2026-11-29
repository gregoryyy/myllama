// Marking messages in a chat: keep a message through compaction; short notes under the chat (which
// extensions use too: "Remembered…"). Split out of ChatView.
import type { ConversationDetail, MessageNode } from "@myllama/core";
import { useEffect, useState } from "react";
import { api } from "../api.ts";

export function useNodeMarks(o: {
  conversationId: string | null;
  projectId: string | null;
  patchDetail: (id: string, fn: (d: ConversationDetail) => ConversationDetail) => void;
  setActionError: (e: string | null) => void;
}) {
  const { conversationId, patchDetail, setActionError } = o;
  const [info, setInfo] = useState<string | null>(null);
  useEffect(() => {
    if (!info) return;
    const t = setTimeout(() => setInfo(null), 4000);
    return () => clearTimeout(t);
  }, [info]);

  const patchNode = (id: string, patch: Partial<MessageNode>) => {
    if (conversationId) patchDetail(conversationId, (d) => ({ ...d, nodes: d.nodes.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  };

  return {
    info,
    patchNode,
    toggleKeep: async (n: MessageNode) => {
      if (!conversationId) return;
      try {
        const node = await api.keepNode(n.id, !n.kept);
        patchNode(n.id, { kept: node.kept });
      } catch (err) {
        setActionError(`Couldn't keep it: ${(err as Error).message}`);
      }
    },
    /** a short note under the chat (extensions use it too) */
    notify: (message: string, kind: "info" | "error" = "info") => (kind === "error" ? setActionError(message) : setInfo(message)),
  };
}
