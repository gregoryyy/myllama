// Side-by-side comparison: one message answered by several models at once. The first model answers
// through the normal stream; the others are retries of that answer (new versions of it), streamed in
// parallel here. The chat shows a compared message's versions in columns (ChatView), and you pick the
// one to continue with. The models to compare with are remembered per browser.
import type { MessageNode, RetryBody, StopReason, ToolCallRecord, Usage } from "@myllama/core";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { streamChat } from "../api.ts";
import { storage } from "../util.ts";
import { useChatCache } from "./useChatCache.ts";

const KEY = "myllama.compare";
/** at most this many extra models besides the composer's */
export const MAX_COMPARE = 2;

export interface CompareLive {
  text: string;
  thinking: string;
  startedAt: number;
  firstTextAt?: number;
  usage?: Usage;
  stopReason?: StopReason;
  error?: string;
  tools?: ToolCallRecord[];
}

function loadModels(): string[] {
  try {
    const v = JSON.parse(storage.get(KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, MAX_COMPARE) : [];
  } catch {
    return [];
  }
}

export function useCompare() {
  const qc = useQueryClient();
  const { upsertNode } = useChatCache();
  /** the models answering next to the composer's (empty: comparison off) */
  const [models, setModelsState] = useState<string[]>(loadModels);
  const setModels = (list: string[]) => {
    const next = [...new Set(list)].slice(0, MAX_COMPARE);
    setModelsState(next);
    storage.set(KEY, next.length ? JSON.stringify(next) : null);
  };
  /** answers streaming here, by node id */
  const [live, setLive] = useState<Record<string, CompareLive>>({});
  const [running, setRunning] = useState(0);
  const aborts = useRef(new Set<AbortController>());

  const patch = (id: string, f: (l: CompareLive) => CompareLive) => setLive((m) => (m[id] ? { ...m, [id]: f(m[id]!) } : m));

  /** One more answer to the message `first` answers, from `modelRef` (a retry of `first`). Resolves with its node. */
  const answer = async (conversationId: string, first: string, body: RetryBody): Promise<MessageNode | null> => {
    const ac = new AbortController();
    aborts.current.add(ac);
    setRunning((n) => n + 1);
    let nodeId: string | null = null;
    let final: MessageNode | null = null;
    try {
      for await (const ev of streamChat({ kind: "retry", nodeId: first, body }, ac.signal)) {
        if (ev.type === "assistant_node") {
          nodeId = ev.node.id;
          upsertNode(conversationId, ev.node);
          setLive((m) => ({ ...m, [ev.node.id]: { text: "", thinking: "", startedAt: performance.now() } }));
        } else if (!nodeId) continue;
        else if (ev.type === "text_delta") patch(nodeId, (l) => ({ ...l, text: l.text + ev.text, firstTextAt: l.firstTextAt ?? performance.now() }));
        else if (ev.type === "thinking_delta") patch(nodeId, (l) => ({ ...l, thinking: l.thinking + ev.text }));
        else if (ev.type === "usage") patch(nodeId, (l) => ({ ...l, usage: ev.usage }));
        else if (ev.type === "tool") patch(nodeId, (l) => ({ ...l, tools: [...(l.tools ?? []).filter((t) => t.id !== ev.call.id), ev.call] }));
        else if (ev.type === "done") patch(nodeId, (l) => ({ ...l, stopReason: ev.stopReason, error: ev.error }));
        else if (ev.type === "final") {
          final = ev.node;
          upsertNode(conversationId, ev.node);
        }
      }
    } catch (err) {
      if (nodeId && !ac.signal.aborted) patch(nodeId, (l) => ({ ...l, stopReason: "error", error: (err as Error).message }));
    } finally {
      aborts.current.delete(ac);
      setRunning((n) => n - 1);
      if (nodeId) {
        const id = nodeId;
        setLive((m) => {
          const { [id]: _done, ...rest } = m;
          return rest;
        });
      }
      void qc.invalidateQueries({ queryKey: ["convStats", conversationId] });
    }
    return final;
  };

  /** Answer the message `first` answers with each model, in parallel. */
  const start = (conversationId: string, first: string, bodies: RetryBody[]) => Promise.all(bodies.map((b) => answer(conversationId, first, b)));

  const stop = () => {
    for (const ac of aborts.current) ac.abort();
  };

  return { models, setModels, live, busy: running > 0, start, stop };
}
