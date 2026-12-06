// Deep research (DESIGN.md §8): the run's card above the answer — status, each sub-question, what it
// cost, and the job's controls: Stop, Resume, editing the plan when the run waits for review, and
// opening the report in the canvas.
import { formatTokens, type ClarifyAnswer, type ResearchState, type ResearchStepStatus } from "@myllama/core";
import { useEffect, useState } from "react";
import { IconAlert, IconCheck, IconChevronRight, IconFlask } from "@myllama/ui/icons";
import { formatMs } from "@myllama/ui/util";

const STEP_LABEL: Record<ResearchStepStatus, string> = {
  pending: "Waiting",
  searching: "Searching",
  reading: "Reading pages",
  writing: "Taking notes",
  done: "Done",
  error: "Failed",
  skipped: "Skipped",
};

const RUNNING: ResearchState["status"][] = ["queued", "planning", "researching", "writing"];

export interface ResearchActions {
  /** this tab is following the run */
  live: boolean;
  busy: boolean;
  onStop: () => void;
  onResume: (plan?: Array<{ question: string; query?: string }>) => void;
  /** answers to the clarifying questions ([] skips them; M14) */
  onAnswer: (answers: ClarifyAnswer[]) => void;
  onOpenReport: (documentId: string) => void;
}

const btn =
  "rounded-lg border border-neutral-200 px-2.5 py-1 text-xs hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800";
const btnPrimary =
  "rounded-lg bg-neutral-900 px-2.5 py-1 text-xs text-white hover:bg-neutral-700 disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900";

function elapsed(state: ResearchState, now: number): string {
  const end = state.finishedAt ? Date.parse(state.finishedAt) : now;
  return formatMs(Math.max(0, end - Date.parse(state.startedAt)));
}

function usd(n: number): string {
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

/** Clarifying questions before planning (M14): each comes with the answer the model would assume, so starting
 *  right away accepts those; change any, clear one to leave it open, or skip them all. */
function QuestionsForm({ state, actions }: { state: ResearchState; actions?: ResearchActions }) {
  const questions = state.clarify?.questions ?? [];
  const [answers, setAnswers] = useState(() => questions.map((q) => q.suggestion));
  const start = () => actions?.onAnswer(questions.map((q, i) => ({ question: q.question, answer: answers[i]?.trim() ?? "" })));
  return (
    <form
      className="space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        start();
      }}
    >
      <p className="text-xs text-neutral-500">
        A few questions first, so the research covers what you mean. The suggested answers are what it assumes if you don't change them.
      </p>
      {questions.map((q, i) => (
        <label key={i} className="block space-y-0.5">
          <span className="block text-sm">{q.question}</span>
          <input
            value={answers[i] ?? ""}
            onChange={(e) => setAnswers((a) => a.map((x, k) => (k === i ? e.target.value : x)))}
            placeholder={q.suggestion || "leave open"}
            aria-label={q.question}
            className="w-full rounded-md border border-neutral-200 bg-white px-2 py-1 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900"
          />
        </label>
      ))}
      <div className="flex gap-2 pt-0.5">
        <button type="submit" className={btnPrimary} disabled={!actions || actions.busy}>
          Start research
        </button>
        <button type="button" className={btn} disabled={!actions || actions.busy} onClick={() => actions?.onAnswer([])}>
          Skip the questions
        </button>
      </div>
    </form>
  );
}

/** The plan while the run waits for review: edit, remove or add sub-questions, then start. */
function PlanEditor({ state, actions }: { state: ResearchState; actions?: ResearchActions }) {
  const [plan, setPlan] = useState(() => state.steps.map((s) => ({ question: s.question, query: s.query })));
  const set = (i: number, patch: Partial<{ question: string; query: string }>) => setPlan((p) => p.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-neutral-500">Edit the sub-questions (and their search queries), then start. Each one is researched separately.</p>
      {plan.map((p, i) => (
        <div key={i} className="flex items-start gap-1.5">
          <span className="mt-1.5 w-4 shrink-0 text-right text-xs text-neutral-400">{i + 1}</span>
          <div className="min-w-0 flex-1 space-y-1">
            <input
              value={p.question}
              onChange={(e) => set(i, { question: e.target.value })}
              aria-label={`Sub-question ${i + 1}`}
              className="w-full rounded-md border border-neutral-200 bg-white px-2 py-1 text-sm outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900"
            />
            <input
              value={p.query}
              onChange={(e) => set(i, { query: e.target.value })}
              aria-label={`Search query ${i + 1}`}
              placeholder="search query"
              className="w-full rounded-md border border-neutral-200 bg-white px-2 py-0.5 font-mono text-xs text-neutral-600 outline-none focus:border-neutral-400 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
            />
          </div>
          <button
            type="button"
            className="mt-1 text-xs text-neutral-400 hover:text-red-600"
            aria-label={`Remove sub-question ${i + 1}`}
            onClick={() => setPlan((x) => x.filter((_, k) => k !== i))}
          >
            ✕
          </button>
        </div>
      ))}
      <div className="flex gap-2 pl-5">
        {plan.length < 8 && (
          <button type="button" className={btn} onClick={() => setPlan((x) => [...x, { question: "", query: "" }])}>
            Add a sub-question
          </button>
        )}
        <button
          type="button"
          className={btnPrimary}
          disabled={!actions || actions.busy || !plan.some((p) => p.question.trim())}
          onClick={() =>
            actions?.onResume(plan.filter((p) => p.question.trim()).map((p) => ({ question: p.question.trim(), query: p.query.trim() || undefined })))
          }
        >
          Start research
        </button>
      </div>
    </div>
  );
}

/** Live view of a deep research run: overall status, then each sub-question and its progress. */
export function ResearchCard({ state, actions }: { state: ResearchState; actions?: ResearchActions }) {
  const running = RUNNING.includes(state.status);
  const waiting = state.status === "awaiting_plan" || state.status === "awaiting_answers";
  const [open, setOpen] = useState(running || waiting);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setOpen(true);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => {
    if (waiting) setOpen(true);
  }, [waiting]);

  const done = state.steps.filter((s) => s.status === "done").length;
  const headline =
    state.status === "queued"
      ? "Waiting for other research runs to finish"
      : state.status === "planning"
        ? "Planning the research…"
        : state.status === "awaiting_answers"
          ? `${state.clarify?.questions.length ?? 0} question${state.clarify?.questions.length === 1 ? "" : "s"} before the research starts`
          : state.status === "awaiting_plan"
            ? `Plan ready: ${state.steps.length} sub-questions to review`
            : state.status === "researching"
              ? `Researching ${done}/${state.steps.length} sub-questions`
              : state.status === "writing"
                ? "Writing the report…"
                : state.status === "done"
                  ? `Researched ${done} sub-question${done === 1 ? "" : "s"} · ${state.sources} sources`
                  : state.status === "stopped"
                    ? state.limited
                      ? "Research paused at a budget"
                      : "Research stopped"
                    : state.status === "interrupted"
                      ? "Research was interrupted"
                      : "Research failed";
  const spend = [
    state.tokens && state.tokens.input + state.tokens.output > 0 ? `${formatTokens(state.tokens.input + state.tokens.output)} tokens` : null,
    state.spentUsd ? `${usd(state.spentUsd)}${state.maxCostUsd ? ` of ${usd(state.maxCostUsd)}` : ""}` : null,
  ].filter(Boolean);
  // a run can continue unless it finished cleanly (a limited one can gather the rest)
  const resumable = !running && !waiting && state.steps.length > 0 && (state.status !== "done" || !!state.limited);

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
      {(running || resumable || state.documentId) && actions && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 pl-6">
          {running && actions.live && (
            <button type="button" className={btn} onClick={actions.onStop}>
              Stop
            </button>
          )}
          {resumable && (
            <button type="button" className={btn} disabled={actions.busy} onClick={() => actions.onResume()}>
              {state.limited ? "Continue research" : "Resume"}
            </button>
          )}
          {state.documentId && !running && (
            <button type="button" className={btn} onClick={() => actions.onOpenReport(state.documentId!)}>
              Open report
            </button>
          )}
          {spend.length > 0 && <span className="text-xs text-neutral-500">{spend.join(" · ")}</span>}
        </div>
      )}
      {state.graph && (
        <div className="mt-1 ml-6 text-xs text-neutral-500" title="The planner got this part of the graph, and the report cites its places (M17)">
          Started from the {state.graph.from}: {state.graph.entities} {state.graph.entities === 1 ? "entity" : "entities"}, {state.graph.relations}{" "}
          {state.graph.relations === 1 ? "relation" : "relations"}
        </div>
      )}
      {state.clarify?.answers
        ?.filter((a) => a.answer.trim())
        .map((a, i) => (
          <div
            key={`clarified-${i}`}
            className="mt-1.5 ml-6 flex items-start gap-2 rounded-lg bg-violet-50/70 px-2.5 py-1 text-sm dark:bg-violet-950/30"
            title="Your answer to a question before the research"
          >
            <span className="min-w-0 text-neutral-700 dark:text-neutral-300">
              <span className="text-neutral-500">{a.question}</span> {a.answer}
            </span>
          </div>
        ))}
      {state.added?.map((t, i) => (
        <div
          key={`added-${i}`}
          className="mt-1.5 ml-6 flex items-start gap-2 rounded-lg bg-amber-50/70 px-2.5 py-1 text-sm dark:bg-amber-950/30"
          title="Taken into account by the steps after it and the report"
        >
          <span className="shrink-0 text-xs font-medium leading-5 text-amber-700 dark:text-amber-300">You added</span>
          <span className="min-w-0 whitespace-pre-wrap text-neutral-700 dark:text-neutral-300">{t}</span>
        </div>
      ))}
      {open && (
        <div className="mt-2 space-y-1.5 pl-6">
          {state.status === "awaiting_answers" ? (
            <QuestionsForm state={state} actions={actions} />
          ) : state.status === "awaiting_plan" ? (
            <PlanEditor state={state} actions={actions} />
          ) : (
            <>
              {state.steps.length === 0 && <div className="text-sm text-neutral-500">Breaking the question into sub-questions…</div>}
              {state.steps.map((s, i) => (
                <div key={i} className="flex items-start gap-2 text-sm">
                  <span className="mt-0.5 w-4 shrink-0 text-center">
                    {s.status === "done" ? (
                      <IconCheck size={14} className="text-green-600" />
                    ) : s.status === "error" ? (
                      <IconAlert size={14} className="text-red-600" />
                    ) : s.status === "pending" || s.status === "skipped" ? (
                      <span className="text-neutral-300">○</span>
                    ) : (
                      <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-blue-500" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block ${s.status === "skipped" ? "text-neutral-400" : ""}`}>{s.question}</span>
                    <span className="block text-xs text-neutral-500">
                      {STEP_LABEL[s.status]}
                      {s.sources ? ` · ${s.sources} sources` : ""}
                      {s.error ? ` · ${s.error}` : ""}
                    </span>
                  </span>
                </div>
              ))}
            </>
          )}
          {state.limited && (
            <div className="text-xs text-amber-700 dark:text-amber-400">Stopped gathering at the {state.limited}. Continue to research the rest.</div>
          )}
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
