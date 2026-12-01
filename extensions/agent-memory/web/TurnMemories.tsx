// Under an answer: "2 memories suggested" in its action row; the button opens that turn's suggestions
// to accept or turn down where they came up.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { IconLayers } from "@myllama/ui/icons";
import { useDismiss } from "@myllama/ui/useDismiss";
import { messageAction } from "@myllama/ui/ui";
import { api } from "./api.ts";
import { SuggestionRow } from "./Suggestion.tsx";

export function TurnMemories({ nodeId, counts }: { nodeId: string; counts: { pending: number; kept: number } }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useDismiss(ref, open, () => setOpen(false), { escape: true });
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["agent-memory", "proposals", "node", nodeId], queryFn: () => api.proposals({ nodeId }), enabled: open });
  const label = counts.pending ? `${counts.pending} suggested` : `${counts.kept} kept`;
  return (
    <span ref={ref} className="relative">
      <button
        type="button"
        title={counts.pending ? "Memories suggested from this turn: accept or turn them down" : "Memories kept from this turn"}
        onClick={() => setOpen((v) => !v)}
        className={`${messageAction} flex items-center gap-1 text-xs ${counts.pending ? "!text-sky-600 !opacity-100 dark:!text-sky-400" : ""}`}
      >
        <IconLayers size={14} />
        {label}
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-20 mb-1 w-[28rem] max-w-[90vw] rounded-xl border border-neutral-200 bg-white px-3 shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          <div className="divide-y divide-neutral-100 dark:divide-neutral-800">
            {list.data?.proposals.map((p) => (
              <SuggestionRow key={p.id} p={p} compact onDone={() => void qc.invalidateQueries({ queryKey: ["agent-memory"] })} />
            ))}
            {list.isLoading && <p className="py-2 text-sm text-neutral-500">Loading…</p>}
          </div>
        </div>
      )}
    </span>
  );
}
