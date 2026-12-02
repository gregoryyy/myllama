// Answers on the server (M33): a chat with an answer running (started in another tab, or before a
// reload) follows it when opened; and the helper model's guess at the next message, for this chat's
// latest answer, while nothing runs.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, type StreamRequest } from "../api.ts";
import { onServerEvent } from "../events.ts";

export function useServerAnswers(o: { conversationId: string | null; activeLeafId: string | null; busy: boolean; run: (req: StreamRequest) => Promise<void> }) {
  const { conversationId, busy, run } = o;
  const running = useQuery({ queryKey: ["answers"], queryFn: api.runningAnswers });
  const here = running.data?.find((a) => a.conversationId === conversationId)?.nodeId ?? null;
  useEffect(() => {
    if (here && !busy && conversationId) void run({ kind: "follow", url: `/api/answers/${here}/follow`, body: {} });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- follow when the running answer or the chat changes
  }, [here, conversationId, busy]);
  const [proposal, setProposal] = useState<{ conversationId: string; nodeId: string; text: string } | null>(null);
  useEffect(() => onServerEvent((e) => e.type === "next_prompt" && setProposal({ conversationId: e.conversationId, nodeId: e.nodeId, text: e.text })), []);
  const nextPrompt = proposal && proposal.conversationId === conversationId && proposal.nodeId === o.activeLeafId && !busy ? proposal.text : null;
  return { nextPrompt };
}
