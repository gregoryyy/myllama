// Side-by-side comparison in a chat (DESIGN.md §2.4): when a message is sent with Compare on, the
// composer's model answers as usual and, once its answer exists, the other models answer the same
// message in parallel; that message's versions then show in columns. Split out of ChatView.
import type { ConversationDetail, Effort, MessageNode, ModelInfo } from "@myllama/core";
import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import type { Live } from "./useChatStream.ts";
import type { useCompare } from "./useCompare.ts";
import type { useToolChoices } from "./useToolChoices.ts";

export function useCompareFlow(o: {
  cmp: ReturnType<typeof useCompare>;
  tc: ReturnType<typeof useToolChoices>;
  conversationId: string | null;
  nodes: MessageNode[] | undefined;
  liveHere: Live | null;
  modelRef: string | null;
  chatModels: ModelInfo[];
  agentOn: boolean;
  /** deep research is on for the next message (the research extension) */
  researchOn: boolean;
  effortFor: (ref: string) => Effort | undefined;
  patchDetail: (id: string, fn: (d: ConversationDetail) => ConversationDetail) => void;
}) {
  const { cmp, tc, conversationId, nodes, liveHere } = o;
  /** why comparing is off right now (research and agents use one model) */
  const reason = o.researchOn
    ? "Deep research answers with one model; turn Research off to compare."
    : o.agentOn
      ? "Agent mode works with one model; turn it off to compare."
      : null;
  /** the other models the next send is compared with */
  const compareWith = reason ? [] : cmp.models.filter((r) => r !== o.modelRef && o.chatModels.some((m) => m.ref === r));
  /** user messages whose answers show side by side */
  const [comparing, setComparing] = useState<Set<string>>(new Set());
  const toggle = (userNodeId: string) =>
    setComparing((s) => {
      const next = new Set(s);
      if (next.has(userNodeId)) next.delete(userNodeId);
      else next.add(userNodeId);
      return next;
    });
  const pending = useRef<string[] | null>(null);
  /** you picked a version to continue with while the comparison ran */
  const chosen = useRef(false);

  // once the composer model's answer exists, the other models answer the same message
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    const first = liveHere?.nodeId;
    const models = pending.current;
    if (!first || !models || !conversationId) return;
    const userNodeId = nodes?.find((n) => n.id === first)?.parentId;
    if (!userNodeId) return;
    pending.current = null;
    chosen.current = false;
    setComparing((s) => new Set(s).add(userNodeId));
    const conv = conversationId;
    const bodies = models.map((m) => ({ conversationId: conv, modelRef: m, effort: o.effortFor(m), webSearch: tc.webSearchFor(m), tools: tc.toolsFor(m) }));
    void cmp.start(conv, first, bodies).then(() => {
      // the chat continues from the composer model's answer unless you picked another
      if (chosen.current) return;
      o.patchDetail(conv, (d) => ({ ...d, conversation: { ...d.conversation, activeLeafId: first } }));
      void api.patchConversation(conv, { activeLeafId: first }).catch(() => undefined);
    });
  }, [liveHere?.nodeId, nodes, conversationId]);

  return {
    reason,
    comparing,
    toggle,
    /** called on send: compare this message if Compare is on */
    arm: () => {
      pending.current = compareWith.length ? compareWith : null;
    },
    choose: () => {
      chosen.current = true;
    },
    /** the answer for a node, live while it streams (the main stream, or a compared model's) */
    liveFor: (n: MessageNode): Live | null => {
      if (liveHere?.nodeId === n.id) return liveHere;
      const c = cmp.live[n.id];
      return c && conversationId ? { conversationId, nodeId: n.id, ...c } : null;
    },
  };
}
