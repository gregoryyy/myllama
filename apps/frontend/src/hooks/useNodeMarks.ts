// Marking messages in a chat: star an answer, keep a message through compaction, and /remember a line
// into memory (with a short confirmation). Split out of ChatView.
import type { ConversationDetail, MessageNode } from "@myllama/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api.ts";

export function useNodeMarks(o: {
  conversationId: string | null;
  projectId: string | null;
  patchDetail: (id: string, fn: (d: ConversationDetail) => ConversationDetail) => void;
  setActionError: (e: string | null) => void;
}) {
  const qc = useQueryClient();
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
    toggleStar: async (n: MessageNode) => {
      if (!conversationId) return;
      try {
        const node = await api.starNode(n.id, !n.starredAt);
        patchNode(n.id, { starredAt: node.starredAt });
        void qc.invalidateQueries({ queryKey: ["starred"] });
      } catch (err) {
        setActionError(`Couldn't star: ${(err as Error).message}`);
      }
    },
    toggleKeep: async (n: MessageNode) => {
      if (!conversationId) return;
      try {
        const node = await api.keepNode(n.id, !n.kept);
        patchNode(n.id, { kept: node.kept });
      } catch (err) {
        setActionError(`Couldn't keep it: ${(err as Error).message}`);
      }
    },
    /** /remember: one line into memory (a project chat's goes to the project's memory) */
    remember: async (text: string) => {
      const pid = o.projectId;
      try {
        const r = await api.remember(text, pid);
        if (!r.enabled) setActionError("Saved, but memory is turned off (Settings → Memory), so chats don't get it.");
        else setInfo(r.added ? `Remembered${pid ? " for this project" : ""}: ${text}` : `Already remembered: ${text}`);
        void qc.invalidateQueries({ queryKey: ["context"] });
      } catch (err) {
        setActionError(`Couldn't remember that: ${(err as Error).message}`);
      }
    },
  };
}
