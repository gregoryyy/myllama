import {
  activePath,
  nodeText,
  type ConversationDetail,
  type Conversation,
  type MessageNode,
  type ModelInfo,
  type StopReason,
  type Usage,
} from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, streamMessage } from "../api.ts";
import { navigate } from "../router.ts";
import { storage } from "../util.ts";
import { Composer } from "./Composer.tsx";
import { AssistantMessage, UserMessage } from "./Message.tsx";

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
}

interface Props {
  conversationId: string | null;
  models: ModelInfo[];
  modelsLoading: boolean;
  onRefreshModels: () => void;
  defaultModel: string | null;
  ollamaError?: string;
}

const MODEL_KEY = "myllama.model";
const THINK_KEY = "myllama.think";

export function ChatView({ conversationId, models, modelsLoading, onRefreshModels, defaultModel, ollamaError }: Props) {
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
  const [sendError, setSendError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bufRef = useRef({ text: "", thinking: "", scheduled: false });

  // ----- model selection -----
  const chatModels = useMemo(() => models.filter((m) => m.capabilities.chat), [models]);
  const [modelRef, setModelRef] = useState<string | null>(() => storage.get(MODEL_KEY));
  const [think, setThink] = useState(() => storage.get(THINK_KEY) !== "off");

  const path = useMemo(
    () => (detail.data ? activePath(detail.data.nodes, detail.data.conversation.activeLeafId) : []),
    [detail.data],
  );

  // When opening a conversation, continue with the model it last used.
  const lastModelInConv = [...path].reverse().find((n) => n.role === "assistant" && n.modelRef)?.modelRef;
  useEffect(() => {
    if (lastModelInConv && chatModels.some((m) => m.ref === lastModelInConv)) setModelRef(lastModelInConv);
  }, [conversationId, lastModelInConv]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fall back when the stored model is gone.
  useEffect(() => {
    if (!chatModels.length) return;
    if (modelRef && chatModels.some((m) => m.ref === modelRef)) return;
    const fallback = chatModels.find((m) => m.ref === defaultModel) ?? chatModels[0]!;
    setModelRef(fallback.ref);
  }, [chatModels, modelRef, defaultModel]);

  const chooseModel = (ref: string) => {
    setModelRef(ref);
    storage.set(MODEL_KEY, ref);
  };
  const chooseThink = (v: boolean) => {
    setThink(v);
    storage.set(THINK_KEY, v ? "on" : "off");
  };

  // ----- cache helpers -----
  const patchDetail = useCallback(
    (id: string, fn: (d: ConversationDetail) => ConversationDetail) =>
      qc.setQueryData<ConversationDetail>(["conversation", id], (d) => (d ? fn(d) : d)),
    [qc],
  );
  const upsertNode = (id: string, node: MessageNode, leaf?: boolean) =>
    patchDetail(id, (d) => ({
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

  const streaming = live !== null && live.stopReason === undefined;

  const send = async () => {
    const text = draft;
    if (!text.trim() || !modelRef || abortRef.current) return;
    const model = chatModels.find((m) => m.ref === modelRef);
    const ac = new AbortController();
    abortRef.current = ac;
    setSendError(null);
    setDraft("");
    setPendingUser({ conversationId, text });
    let convId = conversationId;

    try {
      for await (const ev of streamMessage(
        {
          conversationId: conversationId ?? undefined,
          text,
          modelRef,
          think: model?.capabilities.thinking ? think : undefined,
        },
        ac.signal,
      )) {
        switch (ev.type) {
          case "conversation":
            convId = ev.conversation.id;
            if (!conversationId) {
              qc.setQueryData<ConversationDetail>(["conversation", convId], { conversation: ev.conversation, nodes: [] });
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
        if (convId) await qc.invalidateQueries({ queryKey: ["conversation", convId] });
      } else {
        setSendError(err instanceof ApiError || err instanceof Error ? err.message : String(err));
        setDraft((d) => d || text);
        if (convId) await qc.invalidateQueries({ queryKey: ["conversation", convId] });
      }
    } finally {
      abortRef.current = null;
      setPendingUser(null);
      setLive(null);
    }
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
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  });
  useEffect(() => {
    stickRef.current = true;
  }, [conversationId]);

  const liveHere = live && live.conversationId === conversationId ? live : null;
  const pendingHere = pendingUser && pendingUser.conversationId === conversationId ? pendingUser : null;
  const empty = !conversationId && !pendingHere;
  const busyElsewhere = abortRef.current !== null && !liveHere && !pendingHere;

  const notice = (
    <>
      {ollamaError && (
        <div className="mb-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          {ollamaError}
        </div>
      )}
      {sendError && (
        <div className="mb-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {sendError}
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
      streaming={streaming && !!liveHere}
      canSend={!!modelRef && !busyElsewhere && !abortRef.current}
      models={models}
      modelRef={modelRef}
      onModelChange={chooseModel}
      onRefreshModels={onRefreshModels}
      modelsLoading={modelsLoading}
      think={think}
      onThinkChange={chooseThink}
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
            if (n.role === "user") return <UserMessage key={n.id} text={nodeText(n)} />;
            if (n.role !== "assistant") return null;
            const l = liveHere?.nodeId === n.id ? liveHere : null;
            return (
              <AssistantMessage
                key={n.id}
                text={l ? l.text : nodeText(n)}
                thinking={l ? l.thinking : nodeText(n, "thinking")}
                streaming={!!l && l.stopReason === undefined}
                thinkingMs={l?.firstTextAt && l.thinking ? Math.round(l.firstTextAt - l.startedAt) : undefined}
                modelRef={n.modelRef}
                usage={l ? l.usage : n.usage}
                stopReason={l ? l.stopReason : n.stopReason}
                error={l ? l.error : n.error}
              />
            );
          })}
          {pendingHere && <UserMessage text={pendingHere.text} pending />}
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-4 pb-4">{composer}</div>
    </div>
  );
}
