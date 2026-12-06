// One suggested memory with what can be done with it: accept (with the wording corrected), turn down,
// or for a contradiction keep the new one, both, or the old one; a kept one can be taken back.
import { useState } from "react";
import { IconCheck, IconPencil, IconX } from "@myllama/ui/icons";
import { btnSm, input } from "@myllama/ui/ui";
import { api, type Proposal } from "./api.ts";

const KIND: Record<Proposal["kind"], string> = { item: "fact", relation: "relation", value: "value", retire: "outdated", api: "API" };

export function SuggestionRow({ p, onDone, compact }: { p: Proposal; onDone: () => void; compact?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(p.label);
  const [error, setError] = useState<string | null>(null);
  const run = (f: () => Promise<unknown>) => () =>
    void f()
      .then(() => {
        setEditing(false);
        onDone();
      })
      .catch((e: Error) => setError(e.message));
  const kind = p.kind === "item" ? (p.data.kind ?? "fact") : KIND[p.kind];
  const said =
    p.kind === "api"
      ? "learned and tested in a chat; once accepted, chats that name it can call it"
      : p.source === "user_said"
        ? "you said"
        : p.source === "reflection"
          ? "drawn from your chats"
          : "inferred";
  return (
    <div className="flex flex-col gap-1 py-2 text-sm">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 w-16 shrink-0 text-xs text-neutral-500">{kind}</span>
        {editing ? (
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={`${input} flex-1 !py-0.5`}
            aria-label="Wording"
            onKeyDown={(e) => e.key === "Enter" && run(() => api.accept(p.id, { text }))()}
          />
        ) : (
          <span className={`flex-1 ${p.status === "rejected" ? "text-neutral-400 line-through" : ""}`}>{p.label}</span>
        )}
      </div>
      {p.kind !== "retire" && p.bearing !== "new" && p.againstLabel && (
        <p className="ml-[4.5rem] text-xs text-neutral-500">
          {p.bearing === "updates" ? "replaces" : "contradicts"}: <span className="text-neutral-700 dark:text-neutral-300">{p.againstLabel}</span>
        </p>
      )}
      {!compact && p.quote && <p className="ml-[4.5rem] text-xs italic text-neutral-500">“{p.quote}”</p>}
      <div className="ml-[4.5rem] flex flex-wrap items-center gap-1.5 text-xs text-neutral-500">
        <span>
          {said}
          {p.date ? ` · since ${p.date}` : ""}
          {p.status === "accepted" ? (p.auto ? " · kept" : " · accepted") : p.status === "rejected" ? " · turned down" : ""}
        </span>
        <span className="flex-1" />
        {p.status === "pending" && p.bearing === "contradicts" && (
          <>
            <button type="button" className={btnSm} onClick={run(() => api.accept(p.id, { keep: "new" }))}>
              Use the new one
            </button>
            <button type="button" className={btnSm} onClick={run(() => api.accept(p.id, { keep: "both" }))}>
              Keep both
            </button>
            <button type="button" className={btnSm} onClick={run(() => api.reject(p.id))}>
              Keep the old one
            </button>
          </>
        )}
        {p.status === "pending" && p.bearing !== "contradicts" && (
          <>
            {p.kind === "retire" && p.againstLabel?.endsWith("(memory.md)") && <span>takes the line out of memory.md</span>}
            {p.kind === "item" && !editing && (
              <button type="button" className={btnSm} title="Correct the wording, then accept" aria-label="Edit" onClick={() => setEditing(true)}>
                <IconPencil size={13} />
              </button>
            )}
            <button type="button" className={btnSm} onClick={run(() => api.accept(p.id, editing ? { text } : {}))} aria-label="Accept">
              <IconCheck size={13} className="mr-1 inline" />
              {editing ? "Save" : "Accept"}
            </button>
            <button type="button" className={btnSm} onClick={run(() => api.reject(p.id))} aria-label="Turn down" title="Turn down">
              <IconX size={13} />
            </button>
          </>
        )}
        {p.status === "accepted" && (
          <button type="button" className={btnSm} onClick={run(() => api.undo(p.id))} title="Forget what it became">
            Undo
          </button>
        )}
      </div>
      {error && <p className="ml-[4.5rem] text-xs text-red-600">{error}</p>}
    </div>
  );
}
