// Renaming a chat: inline title editing (header and sidebar).
import type { Conversation, ConversationDetail } from "@myllama/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api.ts";

/** Save a new title and update every cached copy of the chat. */
export function useRenameChat() {
  const qc = useQueryClient();
  return async (id: string, title: string) => {
    const t = title.trim();
    if (!t) return;
    const conv = await api.patchConversation(id, { title: t.slice(0, 200) });
    qc.setQueryData<Conversation[]>(["conversations"], (list) => list?.map((c) => (c.id === id ? conv : c)));
    qc.setQueryData<ConversationDetail>(["conversation", id], (d) => (d ? { ...d, conversation: conv } : d));
  };
}

/** A title that turns into a text field on click (Enter saves, Esc cancels). */
export function EditableTitle({ id, title, className }: { id: string; title: string; className?: string }) {
  const rename = useRenameChat();
  const [editing, setEditing] = useState(false);
  if (editing) return <TitleInput initial={title} onDone={(t) => (setEditing(false), t !== null && t !== title && void rename(id, t))} className={className} />;
  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      title="Rename chat"
      className={`min-w-0 truncate text-left hover:text-neutral-900 dark:hover:text-white ${className ?? ""}`}
    >
      {title}
    </button>
  );
}

export function TitleInput({ initial, onDone, className }: { initial: string; onDone: (title: string | null) => void; className?: string }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (t: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(t === null || !t.trim() ? null : t.trim());
  };
  return (
    <input
      ref={ref}
      value={value}
      aria-label="Chat title"
      maxLength={200}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(value);
        if (e.key === "Escape") finish(null);
      }}
      className={`min-w-0 rounded-md border border-neutral-300 bg-white px-1.5 py-0.5 outline-none dark:border-neutral-600 dark:bg-neutral-900 ${className ?? ""}`}
    />
  );
}
