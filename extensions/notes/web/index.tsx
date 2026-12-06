// Highlights and notes in the browser: highlighting in answers, tags and a colour on chats (the header
// menu and a dot in the sidebar), and the Notes page.
import { defineWebExtension, type ChatSlotProps } from "@myllama/extension-api/web";
import { onServerEvent } from "@myllama/ui/events";
import { IconNote } from "@myllama/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { Conversation } from "@myllama/core";
import { ChatLabelMenu, colorDot, HighlightLayer } from "./annotations.tsx";
import { NotesPage } from "./NotesPage.tsx";

function Live() {
  const qc = useQueryClient();
  useEffect(
    () =>
      onServerEvent((ev) => {
        if (ev.type !== "annotations_changed") return;
        void qc.invalidateQueries({ queryKey: ["annotations"] });
        void qc.invalidateQueries({ queryKey: ["tags"] });
      }),
    [qc],
  );
  return null;
}

function ChatColor({ conversation: c }: { conversation: Conversation }) {
  return c.color ? <span className={`ml-auto size-2 shrink-0 rounded-full ${colorDot[c.color]}`} role="img" aria-label={`${c.color} label`} /> : null;
}

function useNotesChat(p: ChatSlotProps) {
  return {
    headerActions: p.conversation ? <ChatLabelMenu conversation={p.conversation} /> : null,
    overlay: p.conversationId ? <HighlightLayer conversationId={p.conversationId} container={p.scrollRoot} /> : null,
  };
}

export default defineWebExtension({
  pages: [
    { path: "notes", title: (q) => (q.get("tag") ? `Notes · #${q.get("tag")}` : "Notes"), Component: NotesPage, nav: { label: "Notes", icon: IconNote } },
  ],
  App: Live,
  chatBadge: ChatColor,
  useChat: useNotesChat,
});
