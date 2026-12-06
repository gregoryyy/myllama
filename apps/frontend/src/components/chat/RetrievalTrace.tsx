// What an answer pulled into its context, in order (ROAD.md §3 M21): the question, the searches,
// the outlines it looked at, the parts it read (with their size), the notes it kept, then the answer.
// A chip under the answer opens it.
import type { ReplyParams, ToolCallRecord } from "@myllama/core";
import { useRef, useState } from "react";
import { useDismiss } from "../../hooks/useDismiss.ts";

type Kind = "search" | "look" | "read" | "note";

const KIND: Record<string, Kind> = {
  library_search: "search",
  web_search: "search",
  search_scratch: "search",
  list_documents: "look",
  outline: "look",
  read_section: "read",
  read_pages: "read",
  read_attachment: "read",
  web_fetch: "read",
  save_note: "note",
};

const STYLE: Record<Kind, { dot: string; label: string }> = {
  search: { dot: "bg-amber-400", label: "searched" },
  look: { dot: "bg-sky-400", label: "looked" },
  read: { dot: "bg-teal-500", label: "read" },
  note: { dot: "bg-violet-400", label: "kept" },
};

/** The retrieval steps among an answer's tool calls. */
export function traceSteps(calls: ToolCallRecord[] | undefined): Array<ToolCallRecord & { kind: Kind }> {
  return (calls ?? []).flatMap((c) => (KIND[c.name] && c.status !== "running" ? [{ ...c, kind: KIND[c.name]! }] : []));
}

const fmt = (n: number) => n.toLocaleString("en-US");

export function RetrievalTrace({ calls, question, params }: { calls?: ToolCallRecord[]; question?: string; params?: ReplyParams }) {
  const steps = traceSteps(calls);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false), { escape: true });
  if (!steps.length) return null;
  const reads = steps.filter((s) => s.kind === "read" || (s.pulled ?? 0) > 0);
  const pulled = params?.retrieval?.pulled ?? steps.reduce((n, s) => n + (s.pulled ?? 0), 0);
  const budget = params?.retrieval?.budget;
  const chip = reads.length
    ? `Pulled ${reads.length} time${reads.length === 1 ? "" : "s"}${pulled ? ` · ≈${fmt(pulled)} tokens` : ""}`
    : `${steps.length} lookup${steps.length === 1 ? "" : "s"}`;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title="What this answer pulled into its context, in order"
        className="rounded-md px-1.5 py-0.5 text-xs text-teal-700 hover:bg-teal-50 dark:text-teal-400 dark:hover:bg-teal-950/40"
      >
        {chip}
      </button>
      {open && (
        <div className="absolute bottom-7 left-0 z-30 w-[26rem] max-w-[calc(100vw-2rem)] rounded-xl border border-neutral-200 bg-white p-3 text-sm shadow-lg dark:border-neutral-700 dark:bg-neutral-900">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <span className="font-medium">What this answer pulled</span>
            {budget ? (
              <span className="text-xs text-neutral-500">
                ≈{fmt(pulled)} of {fmt(budget)} tokens
                {params?.retrieval?.mode
                  ? ` · ${params.retrieval.mode === "lazy" ? "by handle" : params.retrieval.mode === "hybrid" ? "hybrid" : "whole"}`
                  : ""}
              </span>
            ) : null}
          </div>
          <ol className="relative ml-1.5 border-l border-neutral-200 pl-4 dark:border-neutral-700">
            {question && (
              <li className="relative pb-2">
                <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-neutral-400 bg-white dark:bg-neutral-900" />
                <span className="text-xs text-neutral-500">question</span>
                <div className="line-clamp-2">{question}</div>
              </li>
            )}
            {steps.map((s) => (
              <li key={s.id} className="relative pb-2">
                <span
                  className={`absolute -left-[20px] top-1.5 h-2 w-2 rounded-full ${STYLE[s.kind].dot} ${s.status === "error" || s.status === "denied" ? "opacity-40" : ""}`}
                />
                <span className="text-xs text-neutral-500">
                  {STYLE[s.kind].label}
                  {s.pulled ? ` · ≈${fmt(s.pulled)} tokens` : ""}
                  {s.status === "error" ? " · failed" : s.status === "denied" ? " · not run" : ""}
                </span>
                <div className="break-words">{s.summary ?? s.name}</div>
              </li>
            ))}
            <li className="relative">
              <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-neutral-700 dark:bg-neutral-300" />
              <span className="text-xs text-neutral-500">answer</span>
            </li>
          </ol>
        </div>
      )}
    </div>
  );
}
