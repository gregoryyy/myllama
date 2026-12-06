// A message you sent: its files, editing it, keeping it word for word through compaction.
import type { AttachmentRef, MessageNode } from "@myllama/core";
import { useChat } from "./chatContext.tsx";
import { useLayoutEffect, useRef, useState } from "react";
import { IconPencil, IconPin } from "../ui/icons.tsx";
import { AttachmentChip } from "./Attachments.tsx";

import { actionBtn, ActionButton, CopyIcon, Siblings, type SiblingNav } from "./messageActions.tsx";

// ---------- user ----------

interface UserProps {
  /** the stored message (none while it is being sent): editing and Keep act on it, through the chat */
  node?: MessageNode;
  /** element id, so a link can scroll to this message */
  anchorId?: string;
  text: string;
  pending?: boolean;
  siblings?: SiblingNav;
  attachments?: AttachmentRef[];
}

function EditBox({ initial, onCancel, onSave }: { initial: string; onCancel: () => void; onSave: (t: string) => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measures the box again when its text changes
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, window.innerHeight * 0.5)}px`;
  }, [value]);
  useLayoutEffect(() => {
    const el = ref.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const save = () => {
    if (value.trim() && value !== initial) onSave(value);
    else onCancel();
  };
  return (
    <div className="w-full rounded-3xl bg-neutral-100 p-3 dark:bg-neutral-800">
      <textarea
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            save();
          }
        }}
        aria-label="Edit message"
        className="block w-full resize-none bg-transparent px-1 leading-7 outline-none"
      />
      <div className="mt-2 flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-full px-3 py-1.5 text-sm hover:bg-neutral-200 dark:hover:bg-neutral-700">
          Cancel
        </button>
        <button
          type="button"
          onClick={save}
          disabled={!value.trim() || value === initial}
          className="rounded-full bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-30 dark:bg-neutral-100 dark:text-neutral-900"
        >
          Send
        </button>
      </div>
    </div>
  );
}

export function UserMessage({ node, text, pending, siblings, attachments, anchorId }: UserProps) {
  const chat = useChat();
  // `rule:` lines are kept word for word through compaction, like a message marked Keep
  const hasRule = /^[ \t]*(?:rule|regel|règle|regla)[ \t]*:/im.test(text);
  const [editing, setEditing] = useState(false);
  const onEdit = chat && node ? (t: string) => chat.edit(node, t) : undefined;
  const onKeep = chat?.toggleKeep && node ? () => chat.toggleKeep!(node) : undefined;
  const kept = node?.kept;
  const busy = chat?.busy;
  if (editing && onEdit) {
    return (
      <EditBox
        initial={text}
        onCancel={() => setEditing(false)}
        onSave={(t) => {
          setEditing(false);
          onEdit(t);
        }}
      />
    );
  }
  return (
    <div id={anchorId} className="group flex flex-col items-end gap-1">
      {attachments && attachments.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-1.5">
          {attachments.map((a) => (
            <AttachmentChip key={`${a.sha}-${a.name}`} a={a} onOpen={() => chat?.openAttachment(a)} />
          ))}
        </div>
      )}
      <div
        data-hl
        className={`max-w-[85%] whitespace-pre-wrap break-words rounded-3xl bg-neutral-100 px-4 py-2.5 leading-7 dark:bg-neutral-800 ${
          pending ? "opacity-70" : ""
        }`}
      >
        {text}
      </div>
      {!pending && (
        <div
          className={`flex items-center transition-opacity focus-within:opacity-100 group-hover:opacity-100 ${
            siblings && siblings.total > 1 ? "opacity-100" : "opacity-0"
          }`}
        >
          <Siblings nav={siblings} />
          {onEdit && (
            <ActionButton title="Edit" onClick={() => setEditing(true)} disabled={busy}>
              <IconPencil size={15} />
            </ActionButton>
          )}
          {onKeep && (
            <button
              type="button"
              title={kept ? "Kept word for word when the chat is summarized (click to stop)" : "Keep this message word for word when the chat is summarized"}
              aria-label={kept ? "Stop keeping" : "Keep"}
              aria-pressed={!!kept}
              onClick={onKeep}
              className={kept ? `${actionBtn} !text-teal-600 !opacity-100 dark:!text-teal-400` : actionBtn}
            >
              <IconPin size={15} />
            </button>
          )}
          <CopyIcon text={text} />
        </div>
      )}
      {!pending && (kept || hasRule) && (
        <div className="text-xs text-teal-700 dark:text-teal-400" title="Summaries of this chat carry it on word for word">
          {kept ? "Kept word for word" : "Rule kept word for word"}
        </div>
      )}
    </div>
  );
}
