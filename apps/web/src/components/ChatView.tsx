import {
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
  formatTokens,
} from "@myllama/core";
import { Markdown } from "@myllama/markdown";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, streamChat, type StreamRequest } from "../api.ts";
import { navigate } from "../router.ts";
import { storage } from "../util.ts";
import { ProjectMenu, SystemPromptButton, SystemPromptDialog } from "./ChatSettings.tsx";
import { Composer } from "./Composer.tsx";
import { ContextPanel, ContextRing } from "./ContextMeter.tsx";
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
  const [preferNative, setPreferNative] = useState(() => storage.get(WEB_NATIVE_KEY) !== "off");
  const choosePreferNative = (v: boolean) => {
    setPreferNative(v);
    storage.set(WEB_NATIVE_KEY, v ? "on" : "off");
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
    return { research: true, webSearch: native && (preferNative || !searchProvider) ? "native" : true };
  };
  /** How to search for a model: its own tool when it has one (and that's preferred or the only option). */
  const webSearchFor = (ref: string | null | undefined): WebSearchMode => {
    if (!webSearchOn) return false;
    const native = !!chatModels.find((m) => m.ref === ref)?.capabilities.nativeWebSearch;
    if (native && (preferNative || !searchProvider)) return "native";
    return searchProvider ? true : false;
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

  // ----- chat-level system prompt; for a chat not created yet it's sent with the first message
  const [pendingSystem, setPendingSystem] = useState("");
  const [systemOpen, setSystemOpen] = useState(false);
  useEffect(() => {
    if (conversationId) setPendingSystem("");
  }, [conversationId]);
  const systemPrompt = conversationId ? (conversation?.systemPrompt ?? "") : pendingSystem;

  // ----- context meter (DESIGN.md §6.2)
  const [meterDraft, setMeterDraft] = useState(draft);
  useEffect(() => {
    const t = setTimeout(() => setMeterDraft(draft), 400);
    return () => clearTimeout(t);
  }, [draft]);
  const [contextOpen, setContextOpen] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const contextReq = modelRef
    ? {
        conversationId: conversationId ?? undefined,
        projectId: conversationId ? undefined : (newChatProject ?? null),
        systemPrompt: conversationId ? undefined : pendingSystem || null,
        modelRef,
        draft: meterDraft.startsWith("/") ? "" : meterDraft,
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
      modelRef,
      contextReq?.draft,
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
    const m = /^\/(compact|system)(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (!m) return false;
    setDraft("");
    if (m[1] === "compact") {
      if (!conversationId) setActionError("Nothing to compact in a new chat.");
      else void compactNow(m[2]);
    } else if (m[2]?.trim()) void saveSystemPrompt(m[2]).catch((err: Error) => setActionError(err.message));
    else setSystemOpen(true);
    return true;
  };

  const send = () => {
    const text = draft;
    if (!text.trim() || !modelRef) return;
    if (command(text)) return;
    setDraft("");
    void run(
      {
        kind: "send",
        body: {
          conversationId: conversationId ?? undefined,
          text,
          modelRef,
          effort: effortFor(modelRef),
          webSearch: webSearchFor(modelRef),
          ...researchFor(modelRef),
          ...(conversationId ? {} : { projectId: newChatProject ?? null, systemPrompt: pendingSystem || null }),
        },
      },
      { optimisticText: text, restoreDraft: text },
    );
  };

  const edit = (node: MessageNode, text: string) => {
    if (!conversationId || !modelRef) return;
    void run({ kind: "edit", nodeId: node.id, body: { conversationId, text, modelRef, effort: effortFor(modelRef), webSearch: webSearchFor(modelRef), ...researchFor(modelRef) } });
  };

  const retry = (node: MessageNode, withModel?: string) => {
    if (!conversationId) return;
    void run({
      kind: "retry",
      nodeId: node.id,
      // same model: the server reuses the node's thinking setting; another model: use the composer's
      body: { conversationId, modelRef: withModel, effort: withModel ? effortFor(withModel) : undefined },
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

  const stop = () => abortRef.current?.abort();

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
      onSend={send}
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
      webSearch={webSearchOn}
      onWebSearchChange={chooseWebSearch}
      searchProvider={searchProvider}
      preferNativeSearch={preferNative}
      onPreferNativeSearchChange={choosePreferNative}
      research={researchOn}
      onResearchChange={chooseResearch}
      unavailable={unavailable}
      autoFocusKey={conversationId ?? newChatProject ?? "new"}
      notice={notice}
      placeholder={newProject.data && !conversationId ? `Message in ${newProject.data.name}` : undefined}
      meter={<ContextRing view={contextQ.data} open={contextOpen} onClick={() => setContextOpen((o) => !o)} />}
      overlay={
        contextOpen && contextQ.data ? (
          <ContextPanel
            view={contextQ.data}
            onClose={() => setContextOpen(false)}
            onCompact={conversationId ? (focus) => void compactNow(focus) : null}
            compacting={compacting}
            loadMessages={async () => (contextReq ? (await api.context({ ...contextReq, includeMessages: true })).messages : [])}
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
          <SystemPromptButton value={systemPrompt} onClick={() => setSystemOpen(true)} />
          <ProjectMenu projectId={projectId} onChange={(id) => void moveToProject(id)} disabled={busy} />
        </>,
        headerEl,
      )
    : null;
  const systemDialog = systemOpen ? <SystemPromptDialog value={systemPrompt} onSave={saveSystemPrompt} onClose={() => setSystemOpen(false)} /> : null;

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

  return (
    <div className="flex h-full flex-col">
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
                <UserMessage key={n.id} text={nodeText(n)} siblings={siblingNav(n)} onEdit={(t) => edit(n, t)} busy={busy} />,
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
  );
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
