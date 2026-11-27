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
} from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, streamChat, type StreamRequest } from "../api.ts";
import { navigate } from "../router.ts";
import { storage } from "../util.ts";
import { Composer } from "./Composer.tsx";
import { IconBranch } from "./icons.tsx";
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

  const send = () => {
    const text = draft;
    if (!text.trim() || !modelRef) return;
    setDraft("");
    void run(
      { kind: "send", body: { conversationId: conversationId ?? undefined, text, modelRef, effort: effortFor(modelRef), webSearch: webSearchFor(modelRef), ...researchFor(modelRef) } },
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
      autoFocusKey={conversationId ?? "new"}
      notice={notice}
    />
  );

  if (empty) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-4">
        <div className="w-full max-w-3xl">
          <h1 className="mb-6 text-center text-3xl font-semibold tracking-tight">What can I help with?</h1>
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

            if (n.role === "user") {
              return [
                <UserMessage key={n.id} text={nodeText(n)} siblings={siblingNav(n)} onEdit={(t) => edit(n, t)} busy={busy} />,
                divider,
              ];
            }
            if (n.role !== "assistant") return null;
            const l = liveHere?.nodeId === n.id ? liveHere : null;
            return [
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
            ];
          })}
          {pendingHere && <UserMessage text={pendingHere.text} pending />}
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-4 pb-4">{composer}</div>
    </div>
  );
}
