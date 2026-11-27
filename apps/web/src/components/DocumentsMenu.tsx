// Header menu: this chat's canvas documents (open or closed), a new document, show/hide the canvas.
import type { CanvasDocument } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { IconChevronDown } from "./icons.tsx";

export function DocumentsMenu(p: {
  conversationId: string;
  openIds: string[];
  canvasShown: boolean;
  onOpen: (id: string) => void;
  onToggleCanvas: () => void;
  onNew: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const docs = useQuery<CanvasDocument[]>({ queryKey: ["documents", p.conversationId, p.openIds.length], queryFn: () => api.documents(p.conversationId), enabled: open });
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs hover:bg-neutral-100 dark:hover:bg-neutral-800 ${p.openIds.length ? "text-sky-700 dark:text-sky-300" : "text-neutral-500"}`}
        title="Canvas documents of this chat"
      >
        Canvas{p.openIds.length ? ` · ${p.openIds.length}` : ""}
        <IconChevronDown size={12} />
      </button>
      {open && (
        <div className="absolute right-0 top-8 z-30 w-64 rounded-xl border border-neutral-200 bg-white p-1 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          {(docs.data ?? []).map((d) => (
            <button
              key={d.id}
              type="button"
              onClick={() => {
                setOpen(false);
                p.onOpen(d.id);
              }}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              <span className="truncate">{d.title}</span>
              <span className="shrink-0 text-[11px] text-neutral-500">{p.openIds.includes(d.id) ? "open" : d.type}</span>
            </button>
          ))}
          {docs.data?.length === 0 && <div className="px-2 py-1.5 text-xs text-neutral-500">No documents in this chat yet.</div>}
          <div className="mt-1 border-t border-neutral-100 pt-1 dark:border-neutral-800">
            <button type="button" onClick={() => (setOpen(false), p.onNew())} className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800">
              New document <span className="text-xs text-neutral-500">(/canvas title)</span>
            </button>
            {p.openIds.length > 0 && (
              <button type="button" onClick={() => (setOpen(false), p.onToggleCanvas())} className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800">
                {p.canvasShown ? "Hide the canvas" : "Show the canvas"}
              </button>
            )}
          </div>
          <p className="px-2 pb-1 pt-1 text-[11px] leading-4 text-neutral-500">Open documents are sent with every message of this chat; close a tab to stop that.</p>
        </div>
      )}
    </div>
  );
}
