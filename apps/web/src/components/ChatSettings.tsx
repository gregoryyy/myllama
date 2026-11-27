// Per-chat settings shown in the header: which project the chat belongs to, and its chat-level system
// prompt (DESIGN.md §6.1 item 6), edited in the shared markdown editor.
import { estimateTokens, formatTokens, type ProjectSummary } from "@myllama/core";
import { MarkdownEditor, type EditorMode } from "@myllama/editor";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { navigate } from "../router.ts";
import { IconChevronDown, IconFolder, IconLayers } from "./icons.tsx";

export function ProjectMenu({ projectId, onChange, disabled }: { projectId: string | null; onChange: (id: string | null) => void; disabled?: boolean }) {
  const { data: projects = [] } = useQuery<ProjectSummary[]>({ queryKey: ["projects"], queryFn: api.projects });
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  const current = projects.find((p) => p.id === projectId);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-100 disabled:opacity-50 dark:hover:bg-neutral-800"
        title={current ? `In project ${current.name}` : "Move to a project"}
      >
        <IconFolder size={14} />
        <span className="max-w-[10rem] truncate">{current?.name ?? "No project"}</span>
        <IconChevronDown size={12} />
      </button>
      {open && (
        <div className="absolute right-0 top-8 z-30 w-56 rounded-xl border border-neutral-200 bg-white p-1 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          {[{ id: null as string | null, name: "No project" }, ...projects].map((p) => (
            <button
              key={p.id ?? "none"}
              type="button"
              onClick={() => {
                setOpen(false);
                if (p.id !== projectId) onChange(p.id);
              }}
              className={`block w-full truncate rounded-lg px-2 py-1.5 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800 ${p.id === projectId ? "font-medium" : ""}`}
            >
              {p.name}
            </button>
          ))}
          {current && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                navigate(`/p/${current.id}`);
              }}
              className="mt-1 block w-full border-t border-neutral-100 px-2 pt-2 pb-1 text-left text-xs text-neutral-500 hover:underline dark:border-neutral-800"
            >
              Open project settings
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function SystemPromptButton({ value, onClick }: { value: string | null | undefined; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800 ${value ? "text-violet-700 dark:text-violet-300" : "text-neutral-500"}`}
      title={value ? `Chat system prompt (≈${formatTokens(estimateTokens(value))} tokens)` : "Add a system prompt for this chat (/system)"}
    >
      <IconLayers size={14} />
      System prompt{value ? " ·" : ""}
    </button>
  );
}

export function SystemPromptDialog({ value, onSave, onClose }: { value: string; onSave: (text: string) => Promise<void> | void; onClose: () => void }) {
  const [text, setText] = useState(value);
  const [mode, setMode] = useState<EditorMode>("source");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const save = async (t: string) => {
    setSaving(true);
    setError(null);
    try {
      await onSave(t);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label="Chat system prompt" className="flex h-[min(80vh,40rem)] w-full max-w-3xl flex-col gap-3 rounded-2xl bg-white p-4 shadow-2xl dark:bg-neutral-900">
        <div>
          <h2 className="font-semibold">System prompt for this chat</h2>
          <p className="text-sm text-neutral-500">Sent after the global and project instructions, in every turn of this chat (branches keep it).</p>
        </div>
        <MarkdownEditor className="min-h-0 flex-1" value={text} onChange={setText} mode={mode} onModeChange={setMode} autoFocus placeholder="e.g. You are reviewing a German contract. Answer in German." />
        {error && <div className="text-sm text-red-600">{error}</div>}
        <div className="flex items-center gap-2">
          {value && (
            <button type="button" onClick={() => void save("")} className="text-sm text-red-600 hover:underline" disabled={saving}>
              Remove
            </button>
          )}
          <div className="flex-1" />
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void save(text)}
            disabled={saving || text === value}
            className="rounded-lg bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
