// Chat-level settings (system prompt, agent folder, pseudonymization, project). A chat that does not
// exist yet holds them as pending values that are sent with its first message.
import type { AgentSettings, Conversation, ConversationDetail } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api.ts";
import { navigate } from "../router.ts";

export function useChatSettings(o: {
  conversationId: string | null;
  conversation: Conversation | undefined;
  newChatProject: string | undefined;
  patchDetail: (id: string, fn: (d: ConversationDetail) => ConversationDetail) => unknown;
  touchList: (conv: Conversation) => void;
  setActionError: (msg: string | null) => void;
}) {
  const { conversationId, conversation, newChatProject, patchDetail, touchList, setActionError } = o;
  const projectId = conversationId ? (conversation?.projectId ?? null) : (newChatProject ?? null);

  // chat-level system prompt; for a chat not created yet it's sent with the first message
  const [pendingSystem, setPendingSystem] = useState("");
  useEffect(() => {
    if (conversationId) setPendingSystem("");
  }, [conversationId]);
  const systemPrompt = conversationId ? (conversation?.systemPrompt ?? "") : pendingSystem;
  const saveSystemPrompt = async (text: string) => {
    if (!conversationId) {
      setPendingSystem(text.trim());
      return;
    }
    const conv = await api.patchConversation(conversationId, { systemPrompt: text.trim() || null });
    patchDetail(conversationId, (d) => ({ ...d, conversation: conv }));
    touchList(conv);
  };

  // agent mode (DESIGN.md §3.5): a working folder for Claude Code / Codex; for a new chat it's
  // sent with the first message
  const [pendingAgent, setPendingAgent] = useState<AgentSettings | null>(null);
  useEffect(() => {
    if (conversationId) setPendingAgent(null);
  }, [conversationId]);
  const agent = conversationId ? (conversation?.agent ?? null) : pendingAgent;
  const saveAgent = async (v: AgentSettings | null) => {
    if (!conversationId) {
      setPendingAgent(v);
      return;
    }
    const conv = await api.patchConversation(conversationId, { agent: v });
    patchDetail(conversationId, (d) => ({ ...d, conversation: conv }));
    touchList(conv);
  };

  // pseudonymization: per chat, else the project's default; a new chat sends it with its first message
  const [pendingPseudo, setPendingPseudo] = useState<boolean | null>(null);
  useEffect(() => {
    if (conversationId) setPendingPseudo(null);
  }, [conversationId]);
  const projectQ = useQuery({ queryKey: ["project", projectId], queryFn: () => api.project(projectId!), enabled: !!projectId });
  const pseudoValue = conversationId ? (conversation?.pseudonymize ?? null) : pendingPseudo;
  const savePseudo = async (v: boolean | null) => {
    if (!conversationId) {
      setPendingPseudo(v);
      return;
    }
    const conv = await api.patchConversation(conversationId, { pseudonymize: v });
    patchDetail(conversationId, (d) => ({ ...d, conversation: conv }));
  };

  const moveToProject = async (id: string | null) => {
    if (!conversationId) {
      navigate(id ? `/p/${id}/new` : "/");
      return;
    }
    try {
      const conv = await api.patchConversation(conversationId, { projectId: id });
      patchDetail(conversationId, (d) => ({ ...d, conversation: conv }));
      touchList(conv);
    } catch (err) {
      setActionError(`Couldn't move the chat: ${(err as Error).message}`);
    }
  };

  return {
    projectId,
    projectDefaultPseudo: !!projectQ.data?.pseudonymize,
    pendingSystem,
    systemPrompt,
    saveSystemPrompt,
    pendingAgent,
    agent,
    saveAgent,
    pendingPseudo,
    pseudoValue,
    savePseudo,
    moveToProject,
  };
}
