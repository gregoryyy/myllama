// Streaming chat request: runs send/edit/retry/research via SSE, folds the events into the query
// cache and the `live` answer state, and batches token deltas to one render per frame. Answers run on
// the server (M33): switching to another chat only stops following this one (it goes on), and Stop
// asks the server to end it.
import type { ConversationDetail, ResearchState, StopReason, ToolCallRecord, Usage } from "@myllama/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { api, streamChat, type StreamRequest } from "../api.ts";
import type { LiveDoc } from "../components/canvas/Canvas.tsx";
import type { SourcesPart } from "../components/chat/AssistantMessage.tsx";
import { navigate } from "../router.ts";
import { useChatCache } from "./useChatCache.ts";

export interface Live {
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
  approval?: { id: string; callId: string; remember?: boolean | string; secret?: { label: string; url?: string | null } } | null;
  /** documents offered in the answer while it is written (canvas.auto: ask, M33) */
  offers?: Array<{ title: string; docType: string; content: string; streaming?: boolean }>;
  /** messages you added while it ran, which it took (steering), at the text length then */
  steers?: Array<{ text: string; at: number }>;
}

export function useChatStream(o: {
  conversationId: string | null;
  setActionError: (msg: string | null) => void;
  setDraft: Dispatch<SetStateAction<string>>;
  setLiveDocs: Dispatch<SetStateAction<Record<string, LiveDoc>>>;
  /** bring a document to the front of the canvas */
  showDoc: (id: string) => void;
  /** the running answer took a steering message */
  onSteered?: (text: string) => void;
}) {
  const { conversationId, setActionError, setDraft, setLiveDocs, showDoc } = o;
  const onSteered = useRef(o.onSteered);
  onSteered.current = o.onSteered;
  /** how the last run ended (the message queue moves on only after one that finished) */
  const [lastOutcome, setLastOutcome] = useState<"done" | "aborted" | "error" | null>(null);
  const qc = useQueryClient();
  const { patchDetail, upsertNode, touchList } = useChatCache();
  const [pendingUser, setPendingUser] = useState<{ conversationId: string | null; text: string } | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const bufRef = useRef({ text: "", thinking: "", scheduled: false });
  /** the chat the running stream belongs to, and whether we stopped following it (it runs on) */
  const runConv = useRef<string | null>(null);
  const detached = useRef(false);
  const liveNode = useRef<string | null>(null);
  // another chat opened: stop following this one's answer; it goes on on the server
  useEffect(() => {
    if (abortRef.current && runConv.current && runConv.current !== conversationId) {
      detached.current = true;
      abortRef.current.abort();
    }
  }, [conversationId]);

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
    detached.current = false;
    runConv.current = conversationId;
    setBusy(true);
    setActionError(null);
    if (opts.optimisticText !== undefined) setPendingUser({ conversationId, text: opts.optimisticText });
    let convId = conversationId;
    let outcome: "done" | "aborted" | "error" = "done";

    try {
      for await (const ev of streamChat(req, ac.signal)) {
        switch (ev.type) {
          case "conversation":
            convId = ev.conversation.id;
            runConv.current = convId;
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
            liveNode.current = ev.node.id;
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
              showDoc(docId);
            } else {
              setLiveDocs((m) => {
                const { [docId]: _done, ...rest } = m;
                return rest;
              });
              qc.setQueryData(["document", docId, null], undefined);
              void qc.invalidateQueries({ queryKey: ["document", docId] });
              if (ev.ref && ev.ref.action !== "created") {
                showDoc(docId);
              }
            }
            break;
          }
          case "tool":
            setLive((l) => {
              if (!l) return l;
              const list = l.tools ?? [];
              const tools = list.some((t) => t.id === ev.call.id) ? list.map((t) => (t.id === ev.call.id ? ev.call : t)) : [...list, ev.call];
              const approval = ev.approval
                ? {
                    id: ev.approval.id,
                    callId: ev.call.id,
                    remember: ev.approval.remember ? (ev.approval.rememberLabel ?? true) : undefined,
                    secret: ev.approval.secret,
                  }
                : l.approval?.callId === ev.call.id
                  ? null
                  : l.approval;
              return { ...l, tools, approval };
            });
            break;
          case "offer":
            setLive((l) => {
              if (!l) return l;
              const list = l.offers ?? [];
              if (ev.status === "streaming") return { ...l, offers: [...list, { title: ev.title, docType: ev.docType, content: "", streaming: true }] };
              return { ...l, offers: list.map((o, i) => (i === list.length - 1 ? { ...o, content: ev.content ?? o.content, streaming: false } : o)) };
            });
            break;
          case "offer_delta":
            setLive((l) =>
              l?.offers?.length ? { ...l, offers: l.offers.map((o, i) => (i === l.offers!.length - 1 ? { ...o, content: o.content + ev.text } : o)) } : l,
            );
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
          case "steered":
            flush();
            setLive((l) => (l ? { ...l, steers: [...(l.steers ?? []), { text: ev.text, at: l.text.length }] } : l));
            onSteered.current?.(ev.text);
            break;
          case "done":
            flush();
            if (ev.stopReason === "error") outcome = "error";
            else if (ev.stopReason === "aborted") outcome = "aborted";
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
      outcome = ac.signal.aborted ? "aborted" : "error";
      if (detached.current) {
        // we went to another chat: the answer runs on, and its chat follows it again when opened
        outcome = "aborted";
      } else if (req.kind === "follow" && err instanceof Error && /isn't running/.test(err.message)) {
        // it ended before we got there: the chat shows it saved
        outcome = "done";
      } else if (ac.signal.aborted) {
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
      runConv.current = null;
      liveNode.current = null;
      setLastOutcome(outcome);
      setBusy(false);
      setPendingUser(null);
      setLive(null);
    }
  };

  const liveHere = live && live.conversationId === conversationId ? live : null;
  // (a research job runs on the server: its extension stops it, and the stream delivers the result)
  // Stop ends the answer on the server (its partial text is saved); the stream then ends by itself
  const stop = () => {
    if (liveNode.current) void api.stopAnswer(liveNode.current).catch(() => abortRef.current?.abort());
    else abortRef.current?.abort();
  };

  return { run, stop, live, setLive, liveHere, busy, pendingUser, lastOutcome };
}
