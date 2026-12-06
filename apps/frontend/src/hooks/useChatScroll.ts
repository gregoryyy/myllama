// Scrolling in a chat: stick to the bottom while an answer streams (unless you scrolled up), and open a
// link to one message (?node=…, from Starred, Search or Notes) on its version, scrolled to and
// highlighted. Split out of ChatView.
import { latestLeaf, type ConversationDetail, type MessageNode } from "@myllama/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api.ts";

export function useChatScroll(o: {
  conversationId: string | null;
  detail: ConversationDetail | undefined;
  loaded: boolean;
  path: MessageNode[];
  streaming: boolean;
  patchDetail: (id: string, fn: (d: ConversationDetail) => ConversationDetail) => void;
  setActionError: (e: string | null) => void;
}) {
  const { conversationId, detail, path } = o;
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const onScroll = () => {
    const el = scrollRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stick.current && o.streaming) el.scrollTop = el.scrollHeight;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: to the end when a chat opens or finishes loading
  useEffect(() => {
    stick.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [conversationId, o.loaded]);

  // a link to one message: show its branch, scroll to it, highlight it
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs only when the listed values change, on purpose
  useEffect(() => {
    const target = new URLSearchParams(location.search).get("node");
    const nodes = detail?.nodes;
    if (!target || !conversationId || !nodes?.some((n) => n.id === target)) return;
    if (!path.some((n) => n.id === target)) {
      const leaf = latestLeaf(nodes, target);
      o.patchDetail(conversationId, (d) => ({ ...d, conversation: { ...d.conversation, activeLeafId: leaf } }));
      void api.patchConversation(conversationId, { activeLeafId: leaf }).catch((err: Error) => o.setActionError(`Couldn't switch version: ${err.message}`));
      return; // runs again with the new path
    }
    history.replaceState(null, "", `/c/${conversationId}`);
    stick.current = false;
    requestAnimationFrame(() => document.getElementById(`node-${target}`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
    setHighlightId(target);
    const t = setTimeout(() => setHighlightId(null), 2500);
    return () => clearTimeout(t);
  }, [conversationId, detail, path]);

  return { scrollRef, onScroll, highlightId };
}
