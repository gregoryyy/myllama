// Agent memory in the browser: the Memory graph page with the inbox of suggested memories (M39), and
// under each answer what was suggested from it.
import { defineWebExtension, type ChatSlotProps, type MessageSlotProps } from "@myllama/extension-api/web";
import { onServerEvent } from "@myllama/ui/events";
import { IconLayers } from "@myllama/ui/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "./api.ts";
import { MemoryGraphPage } from "./MemoryGraphPage.tsx";
import { TurnMemories } from "./TurnMemories.tsx";

function Live() {
  const qc = useQueryClient();
  useEffect(() => onServerEvent((e) => e.type === "memory_changed" && void qc.invalidateQueries({ queryKey: ["agent-memory"] })), [qc]);
  return null;
}

function useMemoryChat(p: ChatSlotProps) {
  const cid = p.conversationId;
  const turns = useQuery({ queryKey: ["agent-memory", "turns", cid], queryFn: () => api.turns(cid!), enabled: !!cid, retry: false });
  return {
    message: (m: MessageSlotProps) => {
      if (!cid || m.live || m.node.role !== "assistant") return null;
      const c = turns.data?.turns[m.node.id];
      if (!c || !(c.pending || c.kept)) return null;
      return { actions: <TurnMemories nodeId={m.node.id} counts={c} /> };
    },
  };
}

export default defineWebExtension({
  App: Live,
  pages: [{ path: "memory-graph", title: () => "Memory graph", Component: MemoryGraphPage, nav: { label: "Memory graph", icon: IconLayers } }],
  useChat: useMemoryChat,
});
