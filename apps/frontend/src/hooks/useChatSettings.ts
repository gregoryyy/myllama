// Chat-level settings (system prompt, agent folder, pseudonymization, project). A chat that does not
// exist yet holds them as pending values that are sent with its first message.
import type { AgentSettings, Conversation, ConversationDetail, PrivacySwitches, RetrievalMode } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api.ts";
import { navigate } from "../router.ts";

const NO_PRIVACY: PrivacySwitches = { pseudonymize: null, mask: null };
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

  // agent mode (DESIGN.md §1.5): a working folder for Claude Code / Codex; for a new chat it's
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

  // privacy (names, identifiers): per chat, else the project's default; a new chat sends them with its first message
  const [pendingPrivacy, setPendingPrivacy] = useState<PrivacySwitches>(NO_PRIVACY);
  // the library: per chat, else the project's default (off outside projects)
  const [pendingLibrary, setPendingLibrary] = useState<boolean | null>(null);
  // …and its folders (M31): per chat, else the project's, else the whole library
  const [pendingFolders, setPendingFolders] = useState<string[] | null>(null);
  useEffect(() => {
    if (!conversationId) return;
    setPendingPrivacy(NO_PRIVACY);
    setPendingLibrary(null);
    setPendingFolders(null);
  }, [conversationId]);
  const projectQ = useQuery({ queryKey: ["project", projectId], queryFn: () => api.project(projectId!), enabled: !!projectId });
  const privacyValue: PrivacySwitches = conversationId
    ? { pseudonymize: conversation?.pseudonymize ?? null, mask: conversation?.mask ?? null }
    : pendingPrivacy;
  const savePrivacy = async (patch: Partial<PrivacySwitches>) => {
    if (!conversationId) {
      setPendingPrivacy((p) => ({ ...p, ...patch }));
      return;
    }
    const conv = await api.patchConversation(conversationId, patch);
    patchDetail(conversationId, (d) => ({ ...d, conversation: conv }));
  };
  const libraryOn = (conversationId ? (conversation?.library ?? null) : pendingLibrary) ?? !!projectQ.data?.library;
  const saveLibrary = async (v: boolean) => {
    if (!conversationId) {
      setPendingLibrary(v);
      return;
    }
    const conv = await api.patchConversation(conversationId, { library: v });
    patchDetail(conversationId, (d) => ({ ...d, conversation: conv }));
  };

  const libraryFolders: string[] = (conversationId ? (conversation?.libraryFolders ?? null) : pendingFolders) ?? projectQ.data?.libraryFolders ?? [];
  const saveLibraryFolders = async (v: string[]) => {
    if (!conversationId) {
      setPendingFolders(v.length ? v : null);
      return;
    }
    const conv = await api.patchConversation(conversationId, { libraryFolders: v.length ? v : null });
    patchDetail(conversationId, (d) => ({ ...d, conversation: conv }));
  };

  // how documents reach the model (M21): the chat's choice, else its project's (eager outside projects)
  const retrieval: RetrievalMode = conversation?.retrieval ?? projectQ.data?.retrieval?.mode ?? "eager";
  const retrievalOwn = conversation?.retrieval ?? null;
  const saveRetrieval = async (v: RetrievalMode | null) => {
    if (!conversationId) return;
    const conv = await api.patchConversation(conversationId, { retrieval: v });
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
    projectPrivacy: { pseudonymize: !!projectQ.data?.pseudonymize, mask: !!projectQ.data?.mask },
    pendingSystem,
    systemPrompt,
    saveSystemPrompt,
    pendingAgent,
    agent,
    saveAgent,
    pendingPrivacy,
    privacyValue,
    savePrivacy,
    pendingLibrary,
    libraryOn,
    saveLibrary,
    pendingFolders,
    libraryFolders,
    saveLibraryFolders,
    retrieval,
    retrievalOwn,
    saveRetrieval,
    moveToProject,
  };
}
