import {
  type AgentSettings,
  NATIVE_SEARCH_LABEL,
  activePath,
  isToggleEffort,
  latestLeaf,
  nodeSources,
  nodeText,
  siblingsOf,
  type Conversation,
  type ConversationDetail,
  type Effort,
  type MessageNode,
  type ModelInfo,
  type ProviderStatus,
  type StopReason,
  type Usage,
  type WebSearchMode,
  type ResearchState,
  type CompactionInfo,
  type ToolCallRecord,
  formatTokens,
} from "@myllama/core";
import { CodeActionsContext, Markdown } from "@myllama/markdown";
import type { DocType, DocumentRef, DocumentView } from "@myllama/core";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, streamChat, type StreamRequest } from "../api.ts";
import { navigate } from "../router.ts";
import { storage } from "../util.ts";
import { ProjectMenu, SystemPromptButton, SystemPromptDialog } from "./ChatSettings.tsx";
import { AgentMenu, folderName } from "./AgentMode.tsx";
import { PrivacyMenu } from "./Privacy.tsx";
import { Composer } from "./Composer.tsx";
import { ContextPanel, ContextRing } from "./ContextMeter.tsx";
import { Canvas, type CanvasLayout, type LiveDoc, type SelectionActions } from "./Canvas.tsx";
import { DocumentsMenu } from "./DocumentsMenu.tsx";
import { ToolsMenu, useToolSelection, type WebHow } from "./Tools.tsx";
import { AttachmentViewer, PendingChip, useAttachments } from "./Attachments.tsx";
import { IconBranch, IconChevronRight, IconLayers } from "./icons.tsx";
import { AssistantMessage, UserMessage, type SiblingNav, type SourcesPart } from "./Message.tsx";

interface Live {
  conversationId: string;
  nodeId: string;
  text: string;
  thinking: string;
  startedAt: number;
  firstTextAt?: number;
  usage?: Usage;
  stopReason?: StopReason;
  error?: string;
  searching?: string;
  sources?: SourcesPart;
  research?: ResearchState;
  /** auto compaction running before this answer */
  compacting?: boolean;
  tools?: ToolCallRecord[];
  approval?: { id: string; callId: string } | null;
}

interface Props {
  conversationId: string | null;
  models: ModelInfo[];
  modelsLoading: boolean;
  onRefreshModels: () => void;
  defaultModel: string | null;
  defaultEffort: Effort;
  ollamaError?: string;
  /** providers that offer no models right now */
  unavailable: ProviderStatus[];
  searchProvider: string | null;
  /** new chat inside this project (/p/:id/new) */
  projectId?: string;
}

const MODEL_KEY = "myllama.model";
const THINK_KEY = "myllama.think";
const EFFORT_KEY = "myllama.effort";
const WEB_KEY = "myllama.web";
const WEB_NATIVE_KEY = "myllama.webNative";
const RESEARCH_KEY = "myllama.research";
const WEB_HOW_KEY = "myllama.webHow";
const LIBRARY_KEY = "myllama.library";

export function ChatView({
  conversationId,
  models,
  modelsLoading,
  onRefreshModels,
  defaultModel,
  defaultEffort,
  ollamaError,
  unavailable,
  searchProvider,
  projectId: newChatProject,
}: Props) {
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: ["conversation", conversationId],
    queryFn: () => api.conversation(conversationId!),
    enabled: !!conversationId,
    staleTime: 30_000,
  });

  const [draft, setDraft] = useState("");
  const [pendingUser, setPendingUser] = useState<{ conversationId: string | null; text: string } | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bufRef = useRef({ text: "", thinking: "", scheduled: false });

  // ----- model selection -----
  const chatModels = useMemo(() => models.filter((m) => m.capabilities.chat), [models]);
  const [modelRef, setModelRef] = useState<string | null>(() => storage.get(MODEL_KEY));
  const [think, setThink] = useState(() => storage.get(THINK_KEY) !== "off");
  const [storedEffort, setStoredEffort] = useState<Effort | null>(() => storage.get(EFFORT_KEY) as Effort | null);
  const effort = storedEffort ?? defaultEffort;
  const [webSearchOn, setWebSearchOn] = useState(() => storage.get(WEB_KEY) === "on");
  const chooseWebSearch = (v: boolean) => {
    setWebSearchOn(v);
    storage.set(WEB_KEY, v ? "on" : "off");
  };
  // how to search the web: the provider's own search, the model calling web_search/web_fetch, or
  // myllama searching first; the choice falls back to what the current model can do
  const [webHow, setWebHow] = useState<WebHow>(() => (storage.get(WEB_HOW_KEY) as WebHow | null) ?? (storage.get(WEB_NATIVE_KEY) === "off" ? "model" : "native"));
  const chooseWebHow = (h: WebHow) => {
    setWebHow(h);
    storage.set(WEB_HOW_KEY, h);
  };
  const [libraryOn, setLibraryOn] = useState(() => storage.get(LIBRARY_KEY) === "on");
  const chooseLibrary = (v: boolean) => {
    setLibraryOn(v);
    storage.set(LIBRARY_KEY, v ? "on" : "off");
  };
  const libraryStatus = useQuery({ queryKey: ["library", "status"], queryFn: api.libraryStatus, staleTime: 30_000 });
  const libraryReady = (libraryStatus.data?.indexed ?? 0) > 0;
  /** What a model can do: its own search, calling tools (not on the subscription), myllama's search. */
  const abilities = (ref: string | null | undefined) => {
    const m = chatModels.find((x) => x.ref === ref);
    const tools = !!m?.capabilities.tools;
    return { native: !!m?.capabilities.nativeWebSearch, tools, provider: !!searchProvider, nativeLabel: m ? (NATIVE_SEARCH_LABEL[m.provider] ?? null) : null };
  };
  /** models that can work in a folder (agent mode) */
  const agentCapable = (ref: string | null | undefined) => {
    const p = chatModels.find((x) => x.ref === ref)?.provider;
    return p === "claude-code" || p === "codex";
  };
  const webModesFor = (ref: string | null | undefined): WebHow[] => {
    const a = abilities(ref);
    return [...(a.native ? (["native"] as const) : []), ...(a.tools && a.provider ? (["model"] as const) : []), ...(a.provider ? (["first"] as const) : [])];
  };
  const effectiveHow = (ref: string | null | undefined): WebHow | null => {
    const modes = webModesFor(ref);
    return modes.includes(webHow) ? webHow : (modes[0] ?? null);
  };
  const [researchOn, setResearchOn] = useState(() => storage.get(RESEARCH_KEY) === "on");
  const chooseResearch = (v: boolean) => {
    setResearchOn(v);
    storage.set(RESEARCH_KEY, v ? "on" : "off");
  };
  /** Research request fields: research always searches, with the Web control's engine choice. */
  const researchFor = (ref: string | null | undefined): { research?: boolean; webSearch?: WebSearchMode } => {
    if (!researchOn) return {};
    const native = !!chatModels.find((m) => m.ref === ref)?.capabilities.nativeWebSearch;
    if (!native && !searchProvider) return {};
    return { research: true, webSearch: native && (effectiveHow(ref) === "native" || !searchProvider) ? "native" : true };
  };
  /** How to search for a model: its own tool when it has one (and that's preferred or the only option). */
  const webSearchFor = (ref: string | null | undefined): WebSearchMode => {
    if (!webSearchOn) return false;
    const how = effectiveHow(ref);
    return how === "native" ? "native" : how === "first" ? true : false; // "model": the web tools do it
  };

  const nodes = detail.data?.nodes;
  const path = useMemo(
    () => (detail.data ? activePath(detail.data.nodes, detail.data.conversation.activeLeafId) : []),
    [detail.data],
  );

  // When opening a conversation, continue with the model it last used. Only once per opened chat:
  // retrying with another model or switching versions must not change the composer's model.
  const appliedModelFor = useRef<string | null>(null);
  useEffect(() => {
    if (!conversationId || !detail.data || !chatModels.length || appliedModelFor.current === conversationId) return;
    appliedModelFor.current = conversationId;
    const last = [...path].reverse().find((n) => n.role === "assistant" && n.modelRef)?.modelRef;
    if (last && chatModels.some((m) => m.ref === last)) setModelRef(last);
  }, [conversationId, detail.data, chatModels, path]);

  // Fall back when the stored model is gone.
  useEffect(() => {
    if (!chatModels.length) return;
    if (modelRef && chatModels.some((m) => m.ref === modelRef)) return;
    const fallback = chatModels.find((m) => m.ref === defaultModel) ?? chatModels[0]!;
    setModelRef(fallback.ref);
  }, [chatModels, modelRef, defaultModel]);

  useEffect(() => setActionError(null), [conversationId]);

  // ----- projects: a new chat in a project starts with the project's model and effort
  const newProject = useQuery({ queryKey: ["project", newChatProject], queryFn: () => api.project(newChatProject!), enabled: !conversationId && !!newChatProject });
  const appliedProject = useRef<string | null>(null);
  useEffect(() => {
    const p = newProject.data;
    if (conversationId || !p || !chatModels.length || appliedProject.current === p.id) return;
    appliedProject.current = p.id;
    if (p.defaults.model && chatModels.some((m) => m.ref === p.defaults.model)) setModelRef(p.defaults.model);
    if (p.defaults.effort) setStoredEffort(p.defaults.effort);
  }, [conversationId, newProject.data, chatModels]);
  useEffect(() => {
    if (!newChatProject) appliedProject.current = null;
  }, [newChatProject]);
  const conversation = detail.data?.conversation;
  const projectId = conversationId ? (conversation?.projectId ?? null) : (newChatProject ?? null);
  const skillsQ = useQuery({ queryKey: ["skills", "chat", projectId], queryFn: () => api.skills(projectId), staleTime: 60_000 });

  // ----- chat-level system prompt; for a chat not created yet it's sent with the first message
  const [pendingSystem, setPendingSystem] = useState("");
  const [systemOpen, setSystemOpen] = useState(false);
  useEffect(() => {
    if (conversationId) setPendingSystem("");
  }, [conversationId]);
  const systemPrompt = conversationId ? (conversation?.systemPrompt ?? "") : pendingSystem;

  // ----- agent mode (DESIGN.md §3.5): a working folder for Claude Code / Codex; for a new chat it's
  // sent with the first message
  const [pendingAgent, setPendingAgent] = useState<AgentSettings | null>(null);
  useEffect(() => {
    if (conversationId) setPendingAgent(null);
  }, [conversationId]);
  const agent = conversationId ? (conversation?.agent ?? null) : pendingAgent;

  // ----- pseudonymization: per chat, else the project's default; a new chat sends it with its first message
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
  const saveAgent = async (v: AgentSettings | null) => {
    if (!conversationId) {
      setPendingAgent(v);
      return;
    }
    const conv = await api.patchConversation(conversationId, { agent: v });
    patchDetail(conversationId, (d) => ({ ...d, conversation: conv }));
    touchList(conv);
  };

  // ----- context meter (DESIGN.md §6.2)
  const [meterDraft, setMeterDraft] = useState(draft);
  useEffect(() => {
    const t = setTimeout(() => setMeterDraft(draft), 400);
    return () => clearTimeout(t);
  }, [draft]);
  const [contextOpen, setContextOpen] = useState(false);
  const files = useAttachments();
  const [selectedTools, setSelectedTools] = useToolSelection();
  /** tools for a model: only models that call tools (the Claude subscription uses its own) */
  const toolsFor = (ref: string | null | undefined): string[] | undefined => {
    if (!abilities(ref).tools) return undefined;
    const web = webSearchOn && effectiveHow(ref) === "model" ? ["web_search", "web_fetch"] : [];
    return [...selectedTools.filter((t) => t === "calculator" || t.startsWith("mcp:")), ...web];
  };
  const libraryFor = () => (libraryOn && libraryReady ? { library: true } : {});
  const [viewing, setViewing] = useState<{ sha: string; name: string } | null>(null);
  const convStats = useQuery({
    queryKey: ["convStats", conversationId, conversation?.activeLeafId],
    queryFn: () => api.conversationStats(conversationId!, conversation?.activeLeafId),
    enabled: !!conversationId && !busy,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });

  // ----- canvas (DESIGN.md §7.2): open documents are stored with the chat and go into its context
  const openDocs = useMemo(() => conversation?.openDocuments ?? [], [conversation?.openDocuments]);
  const [activeDoc, setActiveDoc] = useState<string | null>(null);
  const [canvasHidden, setCanvasHidden] = useState(false);
  const [layout, setLayout] = useState<CanvasLayout>("side");
  const [liveDocs, setLiveDocs] = useState<Record<string, LiveDoc>>({});
  const [docFocus, setDocFocus] = useState<{ id: string; versionId?: string; diff?: boolean; nonce: number } | null>(null);
  const [composerFocus, setComposerFocus] = useState(0);
  useEffect(() => {
    setActiveDoc(null);
    setCanvasHidden(false);
    setLayout("side");
    setLiveDocs({});
  }, [conversationId]);
  const [compacting, setCompacting] = useState(false);
  const contextReq = modelRef
    ? {
        conversationId: conversationId ?? undefined,
        projectId: conversationId ? undefined : (newChatProject ?? null),
        systemPrompt: conversationId ? undefined : pendingSystem || null,
        pseudonymize: conversationId ? undefined : pendingPseudo,
        modelRef,
        draft: meterDraft.startsWith("/") ? "" : meterDraft,
        attachments: files.ready.length ? files.ready : undefined,
      }
    : null;
  const contextQ = useQuery({
    queryKey: [
      "context",
      conversationId,
      conversation?.activeLeafId,
      conversation?.projectId,
      conversation?.systemPrompt,
      detail.data?.nodes.length,
      newChatProject,
      pendingSystem,
      pendingPseudo,
      conversation?.pseudonymize,
      modelRef,
      contextReq?.draft,
      files.ready.map((f) => f.sha).join(","),
    ],
    queryFn: ({ signal }) => api.context(contextReq!, signal),
    enabled: !!contextReq && !busy && (!conversationId || !!detail.data),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    retry: false,
  });

  const chooseModel = (ref: string) => {
    setModelRef(ref);
    storage.set(MODEL_KEY, ref);
  };
  const chooseThink = (v: boolean) => {
    setThink(v);
    storage.set(THINK_KEY, v ? "on" : "off");
  };
  const chooseEffort = (e: Effort) => {
    setStoredEffort(e);
    storage.set(EFFORT_KEY, e);
  };
  /** What to request for a model: the Think switch for on/off models, the effort level otherwise. */
  const effortFor = (ref: string | null | undefined): Effort | undefined => {
    const levels = chatModels.find((m) => m.ref === ref)?.capabilities.effortLevels ?? [];
    if (!levels.length) return undefined;
    if (isToggleEffort(levels)) return think ? (effort === "off" ? "high" : effort) : "off";
    return effort;
  };

  // ----- cache helpers -----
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

  // Batch token deltas into one render per animation frame.
  const flush = () => {
    const b = bufRef.current;
    b.scheduled = false;
    const text = b.text;
    const thinking = b.thinking;
    b.text = "";
    b.thinking = "";
    if (!text && !thinking) return;
    setLive((l) =>
      l
        ? {
            ...l,
            text: l.text + text,
            thinking: l.thinking + thinking,
            firstTextAt: l.firstTextAt ?? (text ? performance.now() : undefined),
          }
        : l,
    );
  };
  const schedule = () => {
    if (!bufRef.current.scheduled) {
      bufRef.current.scheduled = true;
      requestAnimationFrame(flush);
    }
  };

  /** Run a streaming request (send, edit or retry) and fold its events into the cache. */
  const run = async (req: StreamRequest, opts: { optimisticText?: string; restoreDraft?: string } = {}) => {
    if (abortRef.current) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    setActionError(null);
    if (opts.optimisticText !== undefined) setPendingUser({ conversationId, text: opts.optimisticText });
    let convId = conversationId;

    try {
      for await (const ev of streamChat(req, ac.signal)) {
        switch (ev.type) {
          case "conversation":
            convId = ev.conversation.id;
            if (!conversationId) {
              qc.setQueryData<ConversationDetail>(["conversation", convId], { conversation: ev.conversation, nodes: [], origin: null });
              navigate(`/c/${convId}`);
            }
            touchList(ev.conversation);
            break;
          case "user_node":
            upsertNode(convId!, ev.node);
            setPendingUser(null);
            break;
          case "assistant_node":
            upsertNode(convId!, ev.node, true);
            bufRef.current = { text: "", thinking: "", scheduled: false };
            setLive({ conversationId: convId!, nodeId: ev.node.id, text: "", thinking: "", startedAt: performance.now() });
            break;
          case "text_delta":
            bufRef.current.text += ev.text;
            schedule();
            break;
          case "thinking_delta":
            bufRef.current.thinking += ev.text;
            schedule();
            break;
          case "research":
            setLive((l) => (l ? { ...l, research: ev.state } : l));
            break;
          case "document": {
            const docId = ev.document.id;
            if (ev.status === "streaming") {
              setLiveDocs((m) => ({ ...m, [docId]: { versionId: ev.version.id, content: ev.content ?? "", streaming: true } }));
              patchDetail(convId!, (d) =>
                d.conversation.openDocuments?.includes(docId)
                  ? d
                  : { ...d, conversation: { ...d.conversation, openDocuments: [...(d.conversation.openDocuments ?? []), docId] } },
              );
              setActiveDoc(docId);
              setCanvasHidden(false);
            } else {
              setLiveDocs((m) => {
                const { [docId]: _done, ...rest } = m;
                return rest;
              });
              qc.setQueryData(["document", docId, null], undefined);
              void qc.invalidateQueries({ queryKey: ["document", docId] });
              if (ev.ref && ev.ref.action !== "created") {
                setActiveDoc(docId);
                setCanvasHidden(false);
              }
            }
            break;
          }
          case "tool":
            setLive((l) => {
              if (!l) return l;
              const list = l.tools ?? [];
              const tools = list.some((t) => t.id === ev.call.id) ? list.map((t) => (t.id === ev.call.id ? ev.call : t)) : [...list, ev.call];
              const approval = ev.approval ? { id: ev.approval.id, callId: ev.call.id } : l.approval?.callId === ev.call.id ? null : l.approval;
              return { ...l, tools, approval };
            });
            break;
          case "document_delta":
            setLiveDocs((m) => (m[ev.documentId] ? { ...m, [ev.documentId]: { ...m[ev.documentId]!, content: m[ev.documentId]!.content + ev.text } } : m));
            break;
          case "compaction":
            setLive((l) => (l ? { ...l, compacting: ev.status === "running" } : l));
            if (ev.node) upsertNode(convId!, ev.node);
            if (ev.status === "error") setActionError(`Couldn't compact the history first (${ev.error}); sending it in full.`);
            break;
          case "search":
            setLive((l) =>
              l
                ? ev.status === "searching"
                  ? { ...l, searching: ev.query }
                  : {
                      ...l,
                      searching: undefined,
                      sources: { type: "sources", query: ev.query, provider: ev.provider, results: ev.results ?? [], error: ev.error },
                    }
                : l,
            );
            break;
          case "usage":
            setLive((l) => (l ? { ...l, usage: ev.usage } : l));
            break;
          case "done":
            flush();
            break;
          case "final":
            upsertNode(convId!, ev.node, true);
            touchList(ev.conversation);
            setLive(null);
            void qc.invalidateQueries({ queryKey: ["context"] });
            void qc.invalidateQueries({ queryKey: ["convStats", convId] });
            break;
        }
      }
    } catch (err) {
      if (ac.signal.aborted) {
        // the server saves the partial answer; reload it
        flush();
        setLive((l) => (l ? { ...l, stopReason: "aborted" } : l));
        await new Promise((r) => setTimeout(r, 300));
      } else {
        setActionError(err instanceof Error ? err.message : String(err));
        if (opts.restoreDraft !== undefined) setDraft((d) => d || opts.restoreDraft!);
      }
      if (convId) await qc.invalidateQueries({ queryKey: ["conversation", convId] });
    } finally {
      abortRef.current = null;
      setBusy(false);
      setPendingUser(null);
      setLive(null);
    }
  };

  const compactNow = async (focus?: string) => {
    if (!conversationId) return;
    setCompacting(true);
    setActionError(null);
    try {
      const { node } = await api.compact(conversationId, { focus: focus?.trim() || undefined });
      upsertNode(conversationId, node);
      setContextOpen(false);
      void qc.invalidateQueries({ queryKey: ["context"] });
    } catch (err) {
      setActionError(`Couldn't compact: ${(err as Error).message}`);
    } finally {
      setCompacting(false);
    }
  };

  const saveSystemPrompt = async (text: string) => {
    if (!conversationId) {
      setPendingSystem(text.trim());
      return;
    }
    const conv = await api.patchConversation(conversationId, { systemPrompt: text.trim() || null });
    patchDetail(conversationId, (d) => ({ ...d, conversation: conv }));
    touchList(conv);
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

  /** /compact [focus] and /system [text] run here instead of being sent */
  const command = (text: string): boolean => {
    const m = /^\/(compact|system|canvas)(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (!m) return false;
    setDraft("");
    if (m[1] === "canvas") void newDocument({ title: m[2]?.trim() || "Untitled", type: "markdown", content: "" });
    else if (m[1] === "compact") {
      if (!conversationId) setActionError("Nothing to compact in a new chat.");
      else void compactNow(m[2]);
    } else if (m[2]?.trim()) void saveSystemPrompt(m[2]).catch((err: Error) => setActionError(err.message));
    else setSystemOpen(true);
    return true;
  };

  const send = (override?: string) => {
    const text = override ?? draft;
    const attachments = override === undefined ? files.ready : [];
    if ((!text.trim() && !attachments.length) || !modelRef) return;
    if (files.busy && override === undefined) {
      setActionError("Wait for the files to finish uploading.");
      return;
    }
    if (override === undefined && command(text)) return;
    if (override === undefined) {
      setDraft("");
      files.clear();
    }
    void run(
      {
        kind: "send",
        body: {
          conversationId: conversationId ?? undefined,
          text: text.trim() ? text : attachments.length === 1 ? `(attached ${attachments[0]!.name})` : `(attached ${attachments.length} files)`,
          modelRef,
          effort: effortFor(modelRef),
          webSearch: webSearchFor(modelRef),
          ...researchFor(modelRef),
          ...(attachments.length ? { attachments } : {}),
          tools: toolsFor(modelRef),
          ...libraryFor(),
          ...(conversationId ? {} : { projectId: newChatProject ?? null, systemPrompt: pendingSystem || null, agent: pendingAgent, pseudonymize: pendingPseudo }),
        },
      },
      { optimisticText: text, restoreDraft: override === undefined ? text : undefined },
    );
  };

  // ----- canvas actions
  const setOpenDocs = (ids: string[]) => {
    if (!conversationId) return;
    patchDetail(conversationId, (d) => ({ ...d, conversation: { ...d.conversation, openDocuments: ids } }));
    api.patchConversation(conversationId, { openDocuments: ids }).catch((err: Error) => setActionError(`Couldn't update the canvas: ${err.message}`));
  };
  const openDoc = (id: string, focus?: { versionId?: string; diff?: boolean }) => {
    if (!openDocs.includes(id)) setOpenDocs([...openDocs, id]);
    setActiveDoc(id);
    setCanvasHidden(false);
    setDocFocus({ id, ...focus, nonce: Date.now() });
  };
  const closeDoc = (id: string) => {
    setOpenDocs(openDocs.filter((x) => x !== id));
    if (activeDoc === id) setActiveDoc(null);
  };
  const newDocument = async (input: { title: string; type?: DocType; language?: string; content?: string; nodeId?: string | null }) => {
    if (!conversationId) {
      setActionError("Send a first message, then open documents in the canvas.");
      return;
    }
    try {
      const v = await api.createDocument({ ...input, conversationId, nodeId: input.nodeId ?? conversation?.activeLeafId ?? null });
      patchDetail(conversationId, (d) => ({ ...d, conversation: { ...d.conversation, openDocuments: [...openDocs.filter((x) => x !== v.document.id), v.document.id] } }));
      qc.setQueryData(["document", v.document.id, conversation?.activeLeafId ?? null], v);
      setActiveDoc(v.document.id);
      setCanvasHidden(false);
    } catch (err) {
      setActionError(`Couldn't open the canvas: ${(err as Error).message}`);
    }
  };
  const openAnswerInCanvas = (n: MessageNode) => {
    const text = nodeText(n);
    const heading = /^#{1,3}\s+(.+)$/m.exec(text)?.[1];
    void newDocument({ title: (heading ?? titleFromText(text)).slice(0, 80), type: "markdown", content: text, nodeId: n.id });
  };
  const codeActions = useMemo(
    () => ({
      openInCanvas: (code: string, lang: string) => {
        const l = lang.toLowerCase();
        const type: DocType = l === "mermaid" ? "mermaid" : l === "svg" ? "svg" : l === "html" ? "html" : l === "csv" ? "csv" : l === "markdown" || l === "md" ? "markdown" : "code";
        void newDocument({ title: titleFromText(code), type, language: type === "code" ? l || undefined : undefined, content: code });
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversationId, openDocs, conversation?.activeLeafId],
  );
  const quote = (t: string) => t.split("\n").map((l) => `> ${l}`).join("\n");
  const selectionActions: SelectionActions = {
    ask: (_doc: DocumentView, text: string) => {
      setDraft((d) => `${d ? `${d}\n\n` : ""}${quote(text)}\n\n`);
      setComposerFocus((n) => n + 1);
    },
    instruct: (doc: DocumentView, text: string, instruction: string) =>
      send(`In the document "${doc.document.title}", change only this part:\n\n${quote(text)}\n\n${instruction}`),
    explain: (doc: DocumentView, text: string) => send(`Explain this part of "${doc.document.title}":\n\n${quote(text)}`),
  };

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
        webSearch: webSearchFor(modelRef),
        tools: toolsFor(modelRef),
        ...libraryFor(),
        ...researchFor(modelRef),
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
      body: { conversationId, modelRef: withModel, effort: withModel ? effortFor(withModel) : undefined, tools: toolsFor(withModel ?? node.modelRef), ...libraryFor() },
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

  const stop = () => {
    // a research job runs on the server: ask it to stop and let the stream deliver the result
    if (liveHere?.research && ["planning", "researching", "writing"].includes(liveHere.research.status)) {
      void api.stopResearch(liveHere.nodeId).catch(() => abortRef.current?.abort());
      return;
    }
    abortRef.current?.abort();
  };

  /** Continue a research job (after a stop, a limit or with an edited plan) in this tab. */
  const resumeResearch = (n: MessageNode, plan?: Array<{ question: string; query?: string }>) =>
    void run({ kind: "research-resume", nodeId: n.id, body: plan ? { plan } : {} });
  // a job still running from before (another tab, a reload): follow it here
  const watched = useRef(new Set<string>());
  useEffect(() => {
    if (busy || !conversationId) return;
    const last = path.at(-1);
    const st = last?.role === "assistant" ? last.content.find((p): p is Extract<typeof p, { type: "research" }> => p.type === "research")?.state : undefined;
    if (!last || !st || !["planning", "researching", "writing"].includes(st.status) || watched.current.has(last.id)) return;
    watched.current.add(last.id);
    void run({ kind: "research-watch", nodeId: last.id, body: {} });
  });

  // ----- scrolling: stick to bottom while streaming unless the user scrolled up -----
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const onScroll = () => {
    const el = scrollRef.current;
    if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current && live) el.scrollTop = el.scrollHeight;
  });
  useEffect(() => {
    stickRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [conversationId, detail.isSuccess]);

  const liveHere = live && live.conversationId === conversationId ? live : null;
  const pendingHere = pendingUser && pendingUser.conversationId === conversationId ? pendingUser : null;
  const empty = !conversationId && !pendingHere;
  const origin = detail.data?.origin;

  const notice = (
    <>
      {ollamaError && (
        <div className="mb-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {ollamaError}
        </div>
      )}
      {!!contextQ.data?.budgetWarnings?.length && (
        <div className="mb-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {contextQ.data.budgetWarnings
            .map(
              (b) =>
                `This send (about $${(contextQ.data!.estimatedCostUsd ?? 0).toFixed(3)}) would go over your ${b.period === "day" ? "daily" : "monthly"} ${b.scope === "total" ? "" : `${b.id} `}budget of $${b.limitUsd.toFixed(2)} ($${b.spentUsd.toFixed(2)} spent).`,
            )
            .join(" ")}{" "}
          <a href="/stats" onClick={(e) => (e.preventDefault(), navigate("/stats"))} className="underline">
            Budgets
          </a>
        </div>
      )}
      {actionError && (
        <div className="mb-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {actionError}
        </div>
      )}
    </>
  );

  const composer = (
    <Composer
      value={draft}
      onChange={setDraft}
      onSend={() => send()}
      onStop={stop}
      streaming={busy && !!liveHere}
      canSend={!!modelRef && !busy}
      models={models}
      modelRef={modelRef}
      onModelChange={chooseModel}
      onRefreshModels={onRefreshModels}
      modelsLoading={modelsLoading}
      effort={effort}
      onEffortChange={chooseEffort}
      think={think}
      onThinkChange={chooseThink}
      searchProvider={searchProvider}
      research={researchOn}
      onResearchChange={chooseResearch}
      unavailable={unavailable}
      autoFocusKey={`${conversationId ?? newChatProject ?? "new"}-${composerFocus}`}
      notice={notice}
      placeholder={
        agent && agentCapable(modelRef)
          ? `Message — working in ${folderName(agent.cwd)}`
          : newProject.data && !conversationId
            ? `Message in ${newProject.data.name}`
            : undefined
      }
      onAttach={(list) => void files.add(list)}
      hasAttachments={files.ready.length > 0}
      skills={skillsQ.data?.filter((s) => s.enabled)}
      tools={
        <ToolsMenu
          web={{
            on: webSearchOn,
            onChange: chooseWebSearch,
            how: effectiveHow(modelRef),
            onHow: chooseWebHow,
            modes: webModesFor(modelRef),
            nativeLabel: abilities(modelRef).nativeLabel,
            provider: searchProvider,
          }}
          library={{ on: libraryOn, onChange: chooseLibrary, ready: libraryReady, byTool: abilities(modelRef).tools }}
          calculator={{
            on: selectedTools.includes("calculator"),
            onChange: (v) => setSelectedTools([...selectedTools.filter((t) => t !== "calculator"), ...(v ? ["calculator"] : [])]),
            available: abilities(modelRef).tools,
          }}
          mcp={{
            on: selectedTools.flatMap((t) => (t.startsWith("mcp:") ? [t.slice(4)] : [])),
            onChange: (names) => setSelectedTools([...selectedTools.filter((t) => !t.startsWith("mcp:")), ...names.map((n) => `mcp:${n}`)]),
            available: abilities(modelRef).tools,
          }}
          attachments={abilities(modelRef).tools && (files.files.length > 0 || path.some((n) => n.content.some((p) => p.type === "attachment")))}
        />
      }
      attachments={
        files.files.length ? (
          <div className="flex flex-wrap gap-1.5 px-1 pb-1">
            {files.files.map((f) => (
              <PendingChip key={f.id} f={f} onRemove={() => files.remove(f.id)} onOpen={() => f.info && setViewing({ sha: f.info.sha, name: f.name })} />
            ))}
          </div>
        ) : null
      }
      meter={<ContextRing view={contextQ.data} open={contextOpen} onClick={() => setContextOpen((o) => !o)} />}
      overlay={
        contextOpen && contextQ.data ? (
          <ContextPanel
            view={contextQ.data}
            onClose={() => setContextOpen(false)}
            onCompact={conversationId ? (focus) => void compactNow(focus) : null}
            compacting={compacting}
            loadMessages={async () => (contextReq ? (await api.context({ ...contextReq, includeMessages: true })).messages : [])}
            stats={convStats.data}
          />
        ) : null
      }
    />
  );

  // header: project and chat system prompt (rendered into the app header)
  const [headerEl, setHeaderEl] = useState<HTMLElement | null>(null);
  useEffect(() => setHeaderEl(document.getElementById("header-actions")), []);
  const header = headerEl
    ? createPortal(
        <>
          {conversationId && (
            <DocumentsMenu
              conversationId={conversationId}
              openIds={openDocs}
              canvasShown={!canvasHidden && openDocs.length > 0}
              onOpen={(id) => openDoc(id)}
              onToggleCanvas={() => setCanvasHidden((h) => !h)}
              onNew={() => void newDocument({ title: "Untitled", type: "markdown", content: "" })}
            />
          )}
          <PrivacyMenu
            value={pseudoValue}
            projectDefault={!!projectQ.data?.pseudonymize}
            onChange={savePseudo}
            conversationId={conversationId}
            localModel={chatModels.find((m) => m.ref === modelRef)?.provider === "ollama"}
            agent={!!agent}
            disabled={busy}
          />
          <AgentMenu value={agent} onChange={saveAgent} supported={agentCapable(modelRef)} disabled={busy} />
          <SystemPromptButton value={systemPrompt} onClick={() => setSystemOpen(true)} />
          <ProjectMenu projectId={projectId} onChange={(id) => void moveToProject(id)} disabled={busy} />
        </>,
        headerEl,
      )
    : null;
  const systemDialog = (
    <>
      {systemOpen && <SystemPromptDialog value={systemPrompt} onSave={saveSystemPrompt} onClose={() => setSystemOpen(false)} />}
      {viewing && <AttachmentViewer sha={viewing.sha} name={viewing.name} onClose={() => setViewing(null)} />}
    </>
  );

  // compactions hang off the last node they summarize; show a divider after that node
  const summariesAfter = useMemo(() => {
    const m = new Map<string, MessageNode[]>();
    const onPath = new Set(path.map((n) => n.id));
    for (const n of nodes ?? []) {
      if (n.role !== "summary" || !n.parentId || !onPath.has(n.parentId)) continue;
      m.set(n.parentId, [...(m.get(n.parentId) ?? []), n]);
    }
    return m;
  }, [nodes, path]);

  if (empty) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-4">
        {header}
        {systemDialog}
        <div className="w-full max-w-3xl">
          <h1 className="mb-6 text-center text-3xl font-semibold tracking-tight">
            {newProject.data ? `New chat in ${newProject.data.name}` : "What can I help with?"}
          </h1>
          {composer}
        </div>
      </div>
    );
  }

  if (conversationId && detail.isError) {
    return (
      <div className="flex h-full items-center justify-center text-neutral-500">
        Chat not found.{" "}
        <button type="button" className="ml-1 underline" onClick={() => navigate("/")}>
          Start a new one
        </button>
      </div>
    );
  }

  const showCanvas = !!conversationId && openDocs.length > 0 && !canvasHidden && layout !== "window";
  const canvas = showCanvas ? (
    <Canvas
      openIds={openDocs}
      activeId={activeDoc}
      onActivate={setActiveDoc}
      onCloseDoc={closeDoc}
      leafId={conversation?.activeLeafId}
      live={liveDocs}
      layout={layout}
      onLayout={(l) => {
        if (l === "window") {
          const id = activeDoc && openDocs.includes(activeDoc) ? activeDoc : openDocs.at(-1);
          if (id) window.open(`/d/${id}`, `myllama-doc-${id}`, "width=900,height=900");
          setCanvasHidden(true);
          return;
        }
        setLayout(l);
      }}
      focus={docFocus}
      actions={selectionActions}
      busy={busy}
    />
  ) : null;

  return (
    <CodeActionsContext.Provider value={conversationId ? codeActions : null}>
    <div className="flex h-full">
    <div className="flex h-full min-w-0 flex-1 flex-col">
      {header}
      {systemDialog}
      <div ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6">
          {path.map((n) => {
            const divider =
              origin && n.id === origin.nodeId ? (
                <div className="flex items-center gap-3 text-xs text-neutral-500" key={`${n.id}-divider`}>
                  <div className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
                  <IconBranch size={13} />
                  {origin.title ? (
                    <span>
                      Branched from{" "}
                      <a
                        href={`/c/${origin.conversationId}`}
                        onClick={(e) => {
                          e.preventDefault();
                          navigate(`/c/${origin.conversationId}`);
                        }}
                        className="underline decoration-neutral-300 underline-offset-2 hover:text-neutral-800 dark:hover:text-neutral-200"
                      >
                        {origin.title}
                      </a>
                    </span>
                  ) : (
                    <span>Branched from a deleted chat</span>
                  )}
                  <div className="h-px flex-1 bg-neutral-200 dark:bg-neutral-800" />
                </div>
              ) : null;

            const compacted = summariesAfter.get(n.id)?.map((s) => <CompactionDivider key={s.id} node={s} />) ?? null;
            if (n.role === "user") {
              return [
                <UserMessage
                  key={n.id}
                  text={nodeText(n)}
                  siblings={siblingNav(n)}
                  onEdit={(t) => edit(n, t)}
                  busy={busy}
                  attachments={n.content.flatMap((p) => (p.type === "attachment" ? [p.file] : []))}
                  onOpenAttachment={(a) => setViewing({ sha: a.sha, name: a.name })}
                />,
                divider,
                compacted,
              ];
            }
            if (n.role !== "assistant") return null;
            const l = liveHere?.nodeId === n.id ? liveHere : null;
            return [
              l?.compacting ? (
                <div key={`${n.id}-compacting`} className="flex items-center gap-2 text-sm text-neutral-500">
                  <IconLayers size={14} />
                  <span className="animate-pulse">Compacting earlier messages to fit the context…</span>
                </div>
              ) : null,
              <AssistantMessage
                key={n.id}
                research={l ? l.research : n.content.find((p): p is Extract<typeof p, { type: "research" }> => p.type === "research")?.state}
                researchActions={{
                  live: !!l,
                  busy,
                  onStop: stop,
                  onResume: (plan) => resumeResearch(n, plan),
                  onOpenReport: (id) => openDoc(id),
                }}
                sources={l ? l.sources : nodeSources(n)}
                searching={l?.searching}
                text={l ? l.text : nodeText(n)}
                thinking={l ? l.thinking : nodeText(n, "thinking")}
                streaming={!!l && l.stopReason === undefined}
                thinkingMs={l?.firstTextAt && l.thinking ? Math.round(l.firstTextAt - l.startedAt) : undefined}
                modelRef={n.modelRef}
                usage={l ? l.usage : n.usage}
                stopReason={l ? l.stopReason : n.stopReason}
                error={l ? l.error : n.error}
                siblings={siblingNav(n)}
                models={chatModels}
                onRetry={(ref) => retry(n, ref)}
                onBranch={() => void branch(n)}
                busy={busy}
                citationCheck={n.content.find((p): p is Extract<typeof p, { type: "citation_check" }> => p.type === "citation_check")?.result}
                onCheckCitations={() => void checkCitations(n)}
                checkingCitations={checkingId === n.id}
                documents={n.content.flatMap((p) => (p.type === "document" ? [p.ref] : []))}
                calls={convStats.data?.perNode[n.id]}
                toolCalls={l ? l.tools : n.content.flatMap((p) => (p.type === "tool_call" ? [p.call] : []))}
                approval={l?.approval}
                onApprove={(id, ok) => {
                  setLive((x) => (x ? { ...x, approval: null } : x));
                  void api.approveTool(id, ok).catch((err: Error) => setActionError(err.message));
                }}
                onOpenDocument={(ref: DocumentRef) => openDoc(ref.documentId, { versionId: ref.versionId, diff: ref.action !== "created" })}
                onOpenInCanvas={conversationId ? () => openAnswerInCanvas(n) : undefined}
              />,
              divider,
              compacted,
            ];
          })}
          {pendingHere && <UserMessage text={pendingHere.text} pending />}
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-4 pb-4">{composer}</div>
    </div>
    {canvas &&
      (layout === "overlay" ? (
        <div className="fixed inset-0 z-40 flex bg-black/30 p-4">
          <div className="flex min-h-0 flex-1 overflow-hidden rounded-2xl shadow-2xl">{canvas}</div>
        </div>
      ) : (
        <div className="hidden h-full w-[min(52rem,50%)] shrink-0 border-l border-neutral-200 md:flex md:flex-col dark:border-neutral-800">{canvas}</div>
      ))}
    </div>
    </CodeActionsContext.Provider>
  );
}

function titleFromText(text: string): string {
  const line = text.trim().split("\n").find((l) => l.trim()) ?? "Untitled";
  const clean = line.replace(/^[#>*\-\s`]+/, "").trim();
  return clean.length > 60 ? `${clean.slice(0, 57).trimEnd()}…` : clean || "Untitled";
}

/** "Compacted here" marker in the chat; expands to the summary the model now gets instead. */
function CompactionDivider({ node }: { node: MessageNode }) {
  const [open, setOpen] = useState(false);
  const info = node.content.find((p): p is { type: "compaction"; info: CompactionInfo } => p.type === "compaction")?.info;
  return (
    <div className="text-xs text-neutral-500">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-3 hover:text-neutral-800 dark:hover:text-neutral-200">
        <div className="h-px flex-1 bg-teal-200 dark:bg-teal-900" />
        <IconLayers size={13} className="text-teal-600" />
        <span>
          {info?.auto ? "Compacted automatically" : "Compacted"} here: {info?.messages ?? "earlier"} messages above
          {info ? ` (≈${formatTokens(info.tokensBefore)} → ≈${formatTokens(info.tokensAfter)} tokens)` : ""} are sent as a summary
        </span>
        <IconChevronRight size={12} className={`transition-transform ${open ? "rotate-90" : ""}`} />
        <div className="h-px flex-1 bg-teal-200 dark:bg-teal-900" />
      </button>
      {open && (
        <div className="mt-2 rounded-xl border border-teal-200 bg-teal-50/50 px-4 py-3 text-sm text-neutral-800 dark:border-teal-900 dark:bg-teal-950/20 dark:text-neutral-200">
          <Markdown text={nodeText(node)} className="answer" />
          <div className="mt-2 text-xs text-neutral-500">
            Summarized by {node.modelRef ?? "a model"}
            {info?.focus ? ` · focus: ${info.focus}` : ""} · {new Date(node.createdAt).toLocaleString()}. The original messages stay as they are.
          </div>
        </div>
      )}
    </div>
  );
}
