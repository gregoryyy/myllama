// Actions on messages in a chat: edit, retry, citation check, branch, version switching.
import { latestLeaf, siblingsOf, type Effort, type MessageNode } from "@myllama/core";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type StreamRequest } from "../api.ts";
import type { SiblingNav } from "../components/chat/messageActions.tsx";
import { navigate } from "../router.ts";
import { useChatCache } from "./useChatCache.ts";
import type { useToolChoices } from "./useToolChoices.ts";

export function useMessageActions(o: {
  conversationId: string | null;
  modelRef: string | null;
  nodes: MessageNode[] | undefined;
  path: MessageNode[];
  busy: boolean;
  run: (req: StreamRequest) => Promise<void>;
  effortFor: (ref: string | null | undefined) => Effort | undefined;
  tc: ReturnType<typeof useToolChoices>;
  /** deep research is on (the research extension asks for it) */
  researchOn: () => boolean;
  setActionError: (msg: string | null) => void;
}) {
  const { conversationId, modelRef, nodes, busy, run, effortFor, tc, setActionError } = o;
  const qc = useQueryClient();
  const { patchDetail, upsertNode, touchList } = useChatCache();

  const edit = (node: MessageNode, text: string) => {
    if (!conversationId || !modelRef) return;
    // an edited message keeps its files
    const attachments = node.content.flatMap((p) => (p.type === "attachment" ? [{ sha: p.file.sha, name: p.file.name }] : []));
    void run({
      kind: "edit",
      nodeId: node.id,
      body: {
        conversationId,
        text,
        modelRef,
        effort: effortFor(modelRef),
        webSearch: tc.webSearchFor(modelRef),
        tools: tc.toolsFor(modelRef),
        ...tc.researchFor(modelRef, o.researchOn()),
        ...(attachments.length ? { attachments } : {}),
      },
    });
  };

  const retry = (node: MessageNode, withModel?: string) => {
    if (!conversationId) return;
    void run({
      kind: "retry",
      nodeId: node.id,
      // same model: the server reuses the node's thinking setting; another model: use the composer's
      body: { conversationId, modelRef: withModel, effort: withModel ? effortFor(withModel) : undefined, tools: tc.toolsFor(withModel ?? node.modelRef) },
    });
  };

  const [checkingId, setCheckingId] = useState<string | null>(null);
  const checkCitations = async (node: MessageNode) => {
    if (!conversationId) return;
    setCheckingId(node.id);
    setActionError(null);
    try {
      const { node: updated } = await api.checkCitations(node.id, { conversationId });
      upsertNode(conversationId, updated);
    } catch (err) {
      setActionError(`Couldn't check citations: ${(err as Error).message}`);
    } finally {
      setCheckingId(null);
    }
  };

  const branch = async (node: MessageNode) => {
    if (!conversationId) return;
    try {
      const conv = await api.branch(node.id, { conversationId });
      touchList(conv);
      navigate(`/c/${conv.id}`);
    } catch (err) {
      setActionError(`Couldn't branch: ${(err as Error).message}`);
    }
  };

  const switchTo = (target: MessageNode) => {
    if (!conversationId || !nodes) return;
    const leaf = latestLeaf(nodes, target.id);
    patchDetail(conversationId, (d) => ({ ...d, conversation: { ...d.conversation, activeLeafId: leaf } }));
    api.patchConversation(conversationId, { activeLeafId: leaf }).catch((err: Error) => {
      setActionError(`Couldn't switch version: ${err.message}`);
      void qc.invalidateQueries({ queryKey: ["conversation", conversationId] });
    });
  };

  const siblingNav = (n: MessageNode): SiblingNav | undefined => {
    if (!nodes) return undefined;
    const sibs = siblingsOf(nodes, n);
    if (sibs.length < 2) return undefined;
    const index = sibs.findIndex((s) => s.id === n.id);
    return {
      index,
      total: sibs.length,
      onPrev: () => sibs[index - 1] && switchTo(sibs[index - 1]!),
      onNext: () => sibs[index + 1] && switchTo(sibs[index + 1]!),
      disabled: busy,
    };
  };

  return { edit, retry, checkingId, checkCitations, branch, siblingNav, switchTo };
}
