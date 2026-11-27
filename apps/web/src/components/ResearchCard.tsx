import type { ResearchState, ResearchStepStatus } from "@myllama/core";
import { useEffect, useState } from "react";
import { formatMs } from "../util.ts";
import { IconAlert, IconCheck, IconChevronRight, IconFlask } from "./icons.tsx";

const STEP_LABEL: Record<ResearchStepStatus, string> = {
  pending: "Waiting",
  searching: "Searching",
  reading: "Reading pages",
  writing: "Taking notes",
  done: "Done",
  error: "Failed",
};

function elapsed(state: ResearchState, now: number): string {
  const end = state.finishedAt ? Date.parse(state.finishedAt) : now;
  return formatMs(Math.max(0, end - Date.parse(state.startedAt)));
}

/** Live view of a deep research run: overall status, then each sub-question and its progress. */
export function ResearchCard({ state }: { state: ResearchState }) {
  const running = state.status === "planning" || state.status === "researching" || state.status === "writing";
  const [open, setOpen] = useState(running);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setOpen(true);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  const done = state.steps.filter((s) => s.status === "done").length;
  const headline =
    state.status === "planning"
      ? "Planning the research…"
      : state.status === "researching"
        ? `Researching ${done}/${state.steps.length} sub-questions`
        : state.status === "writing"
          ? "Writing the report…"
          : state.status === "done"
            ? `Researched ${state.steps.length} sub-question${state.steps.length === 1 ? "" : "s"} · ${state.sources} sources`
            : state.status === "stopped"
              ? "Research stopped"
              : "Research failed";

  return (
    <div className="mb-4 rounded-xl border border-neutral-200 px-3 py-2 dark:border-neutral-800">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-2 text-left text-sm">
        <IconChevronRight size={14} className={`shrink-0 text-neutral-400 transition-transform ${open ? "rotate-90" : ""}`} />
        <IconFlask size={15} className="shrink-0 text-neutral-500" />
        <span className={`flex-1 font-medium ${running ? "animate-pulse" : ""}`}>{headline}</span>
        <span className="shrink-0 text-xs tabular-nums text-neutral-500">
          {elapsed(state, now)} · {state.mode === "native" ? "model's search" : "myllama search"}
        </span>
      </button>
      {open && (
        <div className="mt-2 space-y-1.5 pl-6">
          {state.steps.length === 0 && <div className="text-sm text-neutral-500">Breaking the question into sub-questions…</div>}
          {state.steps.map((s, i) => (
            <div key={i} className="flex items-start gap-2 text-sm">
              <span className="mt-0.5 w-4 shrink-0 text-center">
                {s.status === "done" ? (
                  <IconCheck size={14} className="text-green-600" />
                ) : s.status === "error" ? (
                  <IconAlert size={14} className="text-red-600" />
                ) : s.status === "pending" ? (
                  <span className="text-neutral-300">○</span>
                ) : (
                  <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-blue-500" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block">{s.question}</span>
                <span className="block text-xs text-neutral-500">
                  {STEP_LABEL[s.status]}
                  {s.sources ? ` · ${s.sources} sources` : ""}
                  {s.error ? ` · ${s.error}` : ""}
                </span>
              </span>
            </div>
          ))}
          {state.limited && <div className="text-xs text-amber-700 dark:text-amber-400">Stopped gathering at the {state.limited}.</div>}
          {state.error && <div className="text-xs text-red-700 dark:text-red-400">{state.error}</div>}
          {state.notesPath && (
            <div className="truncate text-xs text-neutral-500" title={state.notesPath}>
              Notes saved to <code className="break-all">{state.notesPath}</code>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
