// Canvas documents of a chat (DESIGN.md §12.2): which are open, the active one, layout, live streaming
// content, and the actions that open, close and create documents.
import { nodeText, type Conversation, type DocType, type MessageNode } from "@myllama/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api.ts";
import type { CanvasLayout, LiveDoc } from "../components/canvas/Canvas.tsx";
import { useChatCache } from "./useChatCache.ts";

export function useCanvas(o: { conversationId: string | null; conversation: Conversation | undefined; setActionError: (msg: string | null) => void }) {
  const { conversationId, conversation, setActionError } = o;
  const qc = useQueryClient();
  const { patchDetail } = useChatCache();
  const openDocs = useMemo(() => conversation?.openDocuments ?? [], [conversation?.openDocuments]);
  const [activeDoc, setActiveDoc] = useState<string | null>(null);
  const [canvasHidden, setCanvasHidden] = useState(false);
  const [layout, setLayout] = useState<CanvasLayout>("side");
  const [liveDocs, setLiveDocs] = useState<Record<string, LiveDoc>>({});
  const [docFocus, setDocFocus] = useState<{ id: string; versionId?: string; diff?: boolean; nonce: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the canvas resets when another chat opens
  useEffect(() => {
    setActiveDoc(null);
    setCanvasHidden(false);
    setLayout("side");
    setLiveDocs({});
  }, [conversationId]);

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
      patchDetail(conversationId, (d) => ({
        ...d,
        conversation: { ...d.conversation, openDocuments: [...openDocs.filter((x) => x !== v.document.id), v.document.id] },
      }));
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  const codeActions = useMemo(
    () => ({
      openInCanvas: (code: string, lang: string) => {
        const l = lang.toLowerCase();
        const type: DocType =
          l === "mermaid"
            ? "mermaid"
            : l === "svg"
              ? "svg"
              : l === "html"
                ? "html"
                : l === "csv"
                  ? "csv"
                  : l === "markdown" || l === "md"
                    ? "markdown"
                    : "code";
        void newDocument({ title: titleFromText(code), type, language: type === "code" ? l || undefined : undefined, content: code });
      },
    }),
    [conversationId, openDocs, conversation?.activeLeafId],
  );

  /** bring a document to the front of the canvas */
  const showDoc = (id: string) => {
    setActiveDoc(id);
    setCanvasHidden(false);
  };

  return {
    openDocs,
    activeDoc,
    setActiveDoc,
    canvasHidden,
    setCanvasHidden,
    layout,
    setLayout,
    liveDocs,
    setLiveDocs,
    docFocus,
    showDoc,
    openDoc,
    closeDoc,
    newDocument,
    openAnswerInCanvas,
    codeActions,
  };
}

function titleFromText(text: string): string {
  const line =
    text
      .trim()
      .split("\n")
      .find((l) => l.trim()) ?? "Untitled";
  const clean = line.replace(/^[#>*\-\s`]+/, "").trim();
  return clean.length > 60 ? `${clean.slice(0, 57).trimEnd()}…` : clean || "Untitled";
}
