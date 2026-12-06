// The research workspace (ROAD.md M17): a project's tree of research questions. You and the model
// add, edit, nest and order them; each runs as its own research chat in the project (with the
// project's research basis from the knowledge graph); one report is written from the answered tree.
import type { AppInfo, ModelInfo, ProjectDetail, ResearchLimits, ServerChatEvent } from "@myllama/core";
import { onServerEvent } from "@myllama/ui/events";
import { IconChevronLeft, IconFlask, IconPlus, IconTrash } from "@myllama/ui/icons";
import { fetchApi, json, request } from "@myllama/ui/request";
import { navigate } from "@myllama/ui/router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

const base = "/api/ext/research";
const btn =
  "rounded-lg border border-neutral-300 px-2.5 py-0.5 text-xs hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800";
const field = "rounded-lg border border-neutral-200 bg-transparent px-2 py-1 text-sm dark:border-neutral-700";

interface QuestionView {
  id: string;
  parentId: string | null;
  depth: number;
  question: string;
  notes: string | null;
  modelRef: string | null;
  budget: ResearchLimits | null;
  suggested: boolean;
  conversationId: string | null;
  nodeId: string | null;
  run: {
    status: string;
    steps: number;
    sources: number;
    documentId: string | null;
    answer: string | null;
    graph: { from: string; entities: number; relations: number } | null;
    error: string | null;
  } | null;
  entities: string[];
  claims: Claim[];
}
interface Claim {
  text: string;
  sources: Array<{ title: string; url: string }>;
  entities: string[];
}
interface Report {
  documentId: string | null;
  status: "writing" | "done" | "error";
  error: string | null;
  updatedAt: string;
}

const RUNNING = ["queued", "planning", "researching", "writing"];
const STATUS: Record<string, string> = {
  queued: "waiting for other runs",
  planning: "planning…",
  researching: "researching…",
  writing: "writing…",
  awaiting_answers: "has questions for you",
  awaiting_plan: "plan to review",
  done: "answered",
  error: "failed",
  stopped: "stopped",
  interrupted: "interrupted",
  missing: "chat deleted",
};

const api = {
  tree: (pid: string) => request<{ questions: QuestionView[]; report: Report | null }>(`${base}/projects/${pid}/tree`),
  add: (pid: string, body: { question: string; parentId?: string | null }) => request(`${base}/projects/${pid}/questions`, json("POST", body)),
  patch: (id: string, body: Partial<Pick<QuestionView, "question" | "notes" | "modelRef" | "budget">> & { suggested?: false }) =>
    request(`${base}/questions/${id}`, json("PATCH", body)),
  move: (id: string, dir: "up" | "down" | "in" | "out") => request(`${base}/questions/${id}/move`, json("POST", { dir })),
  remove: (id: string) => request(`${base}/questions/${id}`, { method: "DELETE" }),
  linkRun: (id: string, conversationId: string, nodeId: string) => request(`${base}/questions/${id}/run`, json("POST", { conversationId, nodeId })),
  suggest: (id: string, modelRef: string) => request<{ added: unknown[] }>(`${base}/questions/${id}/suggest`, json("POST", { modelRef })),
  report: (pid: string, modelRef: string, title: string) => request(`${base}/projects/${pid}/report`, json("POST", { modelRef, title })),
};

/**
 * Start a question's research chat through the normal send endpoint and keep which answer runs it.
 * The stream is let go once the run has started; the run goes on as a background job.
 */
async function startRun(q: QuestionView, o: { projectId: string; modelRef: string; path: string[]; clarify?: boolean }): Promise<void> {
  const text = [
    q.question,
    o.path.length ? `This is part of the research question: ${o.path.join(" → ")}` : "",
    q.notes?.trim() ? `Notes: ${q.notes.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const ac = new AbortController();
  const res = await fetchApi("/api/messages", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text,
      modelRef: q.modelRef ?? o.modelRef,
      projectId: o.projectId,
      research: true,
      ...(q.budget ? { researchBudget: q.budget } : {}),
      ...(o.clarify === false ? { researchClarify: false } : {}),
    }),
    signal: ac.signal,
  });
  if (!res.ok || !res.body) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let conversationId: string | null = null;
  let nodeId: string | null = null;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let sep: number;
      while ((sep = buf.indexOf("\n\n")) >= 0) {
        const data = buf
          .slice(0, sep)
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .join("\n");
        buf = buf.slice(sep + 2);
        if (!data) continue;
        const ev = JSON.parse(data) as ServerChatEvent;
        if (ev.type === "conversation") conversationId = ev.conversation.id;
        else if (ev.type === "assistant_node") {
          nodeId = ev.node.id;
          if (conversationId) await api.linkRun(q.id, conversationId, nodeId);
        } else if (ev.type === "research" || ev.type === "final" || ev.type === "done") {
          // the job runs on its own now (or it failed to start, and the chat says why)
          return;
        }
      }
    }
  } finally {
    ac.abort();
  }
}

/** Go on without the clarifying questions (M14): resume the run, and let go of its stream once it goes on. */
async function skipQuestions(nodeId: string): Promise<void> {
  const ac = new AbortController();
  const res = await fetchApi(`${base}/${nodeId}/resume`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ skip: true }),
    signal: ac.signal,
  });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
  // the resumed job sends its state first; the run goes on without this stream
  await res.body?.getReader().read();
  ac.abort();
}

/** A source of a claim: library places open in the app, web pages in a new tab. */
function openSource(url: string) {
  if (url.startsWith("/")) navigate(url);
  else window.open(url, "_blank", "noopener");
}

/** A question and everything under it, in tree order. */
function subtree(all: QuestionView[], id: string): QuestionView[] {
  const i = all.findIndex((q) => q.id === id);
  if (i < 0) return [];
  const out = [all[i]!];
  for (let k = i + 1; k < all.length && all[k]!.depth > all[i]!.depth; k++) out.push(all[k]!);
  return out;
}

/** A run that a branch run starts again: none yet, or one that didn't finish. */
const needsRun = (q: QuestionView) => !q.suggested && (!q.run || ["error", "stopped", "missing", "interrupted"].includes(q.run.status));

function Claims({ claims, onEntity }: { claims: Claim[]; onEntity: (e: string) => void }) {
  return (
    <ul className="flex flex-col gap-1">
      {claims.map((c, i) => (
        <li key={i} className="text-xs text-neutral-700 dark:text-neutral-300">
          {c.text}{" "}
          {c.sources.map((s, k) => (
            <button key={k} type="button" className="mr-1 text-violet-700 hover:underline dark:text-violet-400" title={s.url} onClick={() => openSource(s.url)}>
              [{s.title}]
            </button>
          ))}
          {c.entities.map((e) => (
            <button
              key={e}
              type="button"
              className="mr-1 rounded bg-neutral-100 px-1 text-neutral-600 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-400"
              onClick={() => onEntity(e)}
            >
              {e}
            </button>
          ))}
        </li>
      ))}
    </ul>
  );
}

function useTree(projectId: string) {
  const qc = useQueryClient();
  useEffect(
    () =>
      onServerEvent((ev) => {
        if ((ev.type === "research_tree_changed" && ev.projectId === projectId) || ev.type === "research_changed")
          void qc.invalidateQueries({ queryKey: ["research-tree", projectId] });
      }),
    [qc, projectId],
  );
  return useQuery({
    queryKey: ["research-tree", projectId],
    queryFn: () => api.tree(projectId),
    // a run's progress also shows without events (another server window)
    refetchInterval: (q) =>
      q.state.data?.questions.some((x) => x.run && RUNNING.includes(x.run.status)) || q.state.data?.report?.status === "writing" ? 5000 : false,
  });
}

export function Workspace({ projectId }: { projectId: string; path: string }) {
  const tree = useTree(projectId);
  const project = useQuery({ queryKey: ["project", projectId], queryFn: () => request<ProjectDetail>(`/api/projects/${projectId}`) });
  const info = useQuery({ queryKey: ["info"], queryFn: () => request<AppInfo>("/api/info") });
  const models = useQuery({ queryKey: ["models"], queryFn: () => request<ModelInfo[]>("/api/models"), select: (ms) => ms.filter((m) => m.capabilities.chat) });
  const [model, setModel] = useState<string | null>(null);
  const [newQ, setNewQ] = useState("");
  const [entity, setEntity] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const defaultModel = model ?? project.data?.defaults.model ?? info.data?.defaultModel ?? null;
  const refresh = () => void tree.refetch();
  const act = (p: Promise<unknown>) =>
    p.then(refresh).catch((err: Error) => {
      setError(err.message);
      refresh();
    });

  const questions = tree.data?.questions ?? [];
  const pathOf = (q: QuestionView) => {
    const out: string[] = [];
    for (let p = questions.find((x) => x.id === q.parentId); p && out.length < 20; p = questions.find((x) => x.id === p!.parentId)) out.unshift(p.question);
    return out;
  };
  const answered = questions.filter((q) => q.run?.status === "done" && !q.suggested).length;
  // the entities the findings name, the most claimed first, and the claims about the one picked
  const byEntity = new Map<string, Array<{ q: QuestionView; c: Claim }>>();
  for (const q of questions) for (const c of q.claims) for (const e of c.entities) byEntity.set(e, [...(byEntity.get(e) ?? []), { q, c }]);
  const index = [...byEntity].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const runBranch = async (q: QuestionView) => {
    if (!defaultModel) return setError("Pick a model first.");
    // without clarifying questions, so the branch runs through; more than two runs wait for their turn
    for (const x of subtree(questions, q.id).filter(needsRun)) await startRun(x, { projectId, modelRef: defaultModel, path: pathOf(x), clarify: false });
  };
  const report = tree.data?.report ?? null;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-4 px-6 py-6">
        <header className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => navigate(`/p/${projectId}`)}
            className="text-neutral-500 hover:text-neutral-800"
            aria-label="Back to the project"
          >
            <IconChevronLeft size={18} />
          </button>
          <h1 className="flex flex-1 items-center gap-2 text-xl font-semibold">
            <IconFlask size={18} /> Research · {project.data?.name ?? projectId}
          </h1>
          <label className="flex items-center gap-1.5 text-sm text-neutral-500">
            Model
            <select
              className={field}
              value={defaultModel ?? ""}
              onChange={(e) => setModel(e.target.value)}
              aria-label="Model for runs, suggestions and the report"
            >
              {(models.data ?? []).map((m) => (
                <option key={m.ref} value={m.ref}>
                  {m.displayName ?? m.ref}
                </option>
              ))}
            </select>
          </label>
        </header>
        <p className="text-sm text-neutral-500">
          A tree of research questions. Each runs as its own deep research chat in this project, starting from the project's research basis in the knowledge
          graph (with the Library on). The model can suggest sub-questions before a run and follow-ups after it. <b>Write report</b> turns the answered
          questions into one cited report.
        </p>
        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            {error}{" "}
            <button type="button" className="underline" onClick={() => setError(null)}>
              dismiss
            </button>
          </div>
        )}

        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newQ.trim()) return;
            void act(api.add(projectId, { question: newQ.trim() })).then(() => setNewQ(""));
          }}
        >
          <input
            className={`${field} flex-1`}
            value={newQ}
            onChange={(e) => setNewQ(e.target.value)}
            placeholder="A research question"
            aria-label="New research question"
          />
          <button type="submit" className={btn} disabled={!newQ.trim()}>
            <span className="flex items-center gap-1">
              <IconPlus size={12} /> Add
            </span>
          </button>
        </form>

        {index.length > 0 && (
          <section className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-800">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-neutral-500">Entities in the findings</span>
              {index.map(([e, list]) => (
                <button
                  key={e}
                  type="button"
                  aria-pressed={entity === e}
                  onClick={() => setEntity(entity === e ? null : e)}
                  className={`rounded px-1.5 py-0.5 text-xs ${entity === e ? "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300" : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-400"}`}
                >
                  {e} <span className="text-neutral-400">{list.length}</span>
                </button>
              ))}
            </div>
            {entity && (
              <div className="flex flex-col gap-2">
                <div className="text-xs font-medium">What the findings say about {entity}</div>
                {[...new Set((byEntity.get(entity) ?? []).map((x) => x.q))].map((q) => (
                  <div key={q.id}>
                    <div className="text-xs text-neutral-500">{q.question}</div>
                    <Claims claims={(byEntity.get(entity) ?? []).filter((x) => x.q === q).map((x) => x.c)} onEntity={setEntity} />
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        <div className="flex flex-col gap-1.5">
          {questions.map((q) => (
            <QuestionRow
              key={q.id}
              q={q}
              projectId={projectId}
              models={models.data ?? []}
              act={act}
              onRun={() => {
                if (!defaultModel) return setError("Pick a model first.");
                void act(startRun(q, { projectId, modelRef: defaultModel, path: pathOf(q) }));
              }}
              onSuggest={() => (defaultModel ? act(api.suggest(q.id, defaultModel)) : Promise.resolve(setError("Pick a model first.")))}
              branch={subtree(questions, q.id).length > 1 ? subtree(questions, q.id).filter(needsRun).length : null}
              onRunBranch={() => act(runBranch(q))}
              onEntity={setEntity}
            />
          ))}
          {!questions.length && tree.isSuccess && (
            <div className="text-sm text-neutral-500">No questions yet: add the one this project is about, then let the model suggest sub-questions.</div>
          )}
        </div>

        <section className="flex flex-wrap items-center gap-2 border-t border-neutral-200 pt-3 text-sm dark:border-neutral-800">
          <button
            type="button"
            className={btn}
            disabled={!answered || report?.status === "writing" || !defaultModel}
            onClick={() => void act(api.report(projectId, defaultModel!, `Research report: ${project.data?.name ?? projectId}`))}
            title="One report from the answered questions, with their sources numbered together"
          >
            Write report
          </button>
          <span className="text-neutral-500">
            {report?.status === "writing"
              ? "Writing the report…"
              : report?.status === "error"
                ? `The report failed: ${report.error}`
                : `${answered} of ${questions.filter((q) => !q.suggested).length} questions answered`}
          </span>
          {report?.documentId && report.status !== "writing" && (
            <button type="button" className={btn} onClick={() => navigate(`/d/${report.documentId}`)}>
              Open report
            </button>
          )}
        </section>
      </div>
    </div>
  );
}

function QuestionRow({
  q,
  projectId,
  models,
  act,
  onRun,
  onSuggest,
  branch,
  onRunBranch,
  onEntity,
}: {
  q: QuestionView;
  projectId: string;
  models: ModelInfo[];
  act: (p: Promise<unknown>) => Promise<unknown>;
  onRun: () => void;
  onSuggest: () => Promise<unknown>;
  /** questions under it (and itself) a branch run would start; null without questions under it */
  branch: number | null;
  onRunBranch: () => Promise<unknown>;
  onEntity: (e: string) => void;
}) {
  const [showClaims, setShowClaims] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(q.question);
  const [notes, setNotes] = useState(q.notes ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [sub, setSub] = useState("");
  useEffect(() => setText(q.question), [q.question]);
  useEffect(() => setNotes(q.notes ?? ""), [q.notes]);
  const running = !!q.run && RUNNING.includes(q.run.status);
  const doing = (what: string, p: Promise<unknown>) => {
    setBusy(what);
    void p.finally(() => setBusy(null));
  };
  const limit = (k: keyof ResearchLimits, v: string) => {
    const n = Number(v);
    const budget = { ...(q.budget ?? {}) };
    if (v.trim() && Number.isFinite(n) && n > 0) budget[k] = n;
    else delete budget[k];
    void act(api.patch(q.id, { budget: Object.keys(budget).length ? budget : null }));
  };

  if (q.suggested)
    return (
      <div
        className="flex items-center gap-2 rounded-lg border border-dashed border-neutral-300 px-3 py-1.5 text-sm text-neutral-500 dark:border-neutral-700"
        style={{ marginLeft: `${q.depth * 1.5}rem` }}
      >
        <span className="flex-1">
          <span className="mr-1.5 text-xs text-violet-600 dark:text-violet-400">suggested</span>
          {q.question}
        </span>
        <button type="button" className={btn} onClick={() => void act(api.patch(q.id, { suggested: false }))}>
          Accept
        </button>
        <button type="button" className={btn} onClick={() => void act(api.remove(q.id))}>
          Dismiss
        </button>
      </div>
    );

  return (
    <div className="rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-800" style={{ marginLeft: `${q.depth * 1.5}rem` }}>
      <div className="flex items-start gap-2">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="mt-0.5 text-xs text-neutral-400" aria-label="Details">
          {open ? "▾" : "▸"}
        </button>
        <div className="min-w-0 flex-1">
          {editing ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setEditing(false);
                if (text.trim() && text.trim() !== q.question) void act(api.patch(q.id, { question: text.trim() }));
              }}
            >
              <input
                autoFocus
                className={`${field} w-full`}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onBlur={() => setEditing(false)}
                aria-label="Edit question"
              />
            </form>
          ) : (
            <button type="button" className="text-left font-medium" onClick={() => setEditing(true)} title="Click to edit">
              {q.question}
            </button>
          )}
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-neutral-500">
            <span
              className={
                q.run?.status === "done"
                  ? "text-emerald-700 dark:text-emerald-400"
                  : q.run?.status === "error"
                    ? "text-red-600"
                    : running
                      ? "animate-pulse"
                      : ""
              }
            >
              {q.run ? (STATUS[q.run.status] ?? q.run.status) : "not run yet"}
            </span>
            {q.run && q.run.status !== "missing" && (
              <span>
                {q.run.steps} sub-questions · {q.run.sources} sources
                {q.run.graph ? ` · from ${q.run.graph.entities} graph entities` : ""}
              </span>
            )}
            {q.entities.map((e) => (
              <span key={e} className="rounded bg-neutral-100 px-1.5 dark:bg-neutral-800" title="In the knowledge graph">
                {e}
              </span>
            ))}
          </div>
          {q.run?.status === "done" && q.run.answer && (
            // its [n] point into the run's own sources (in its chat and report), not anywhere here
            <p className="mt-1 text-neutral-700 dark:text-neutral-300">{q.run.answer.replace(/ ?\[\d+\](?:\[\d+\])*/g, "")}</p>
          )}
          {q.claims.length > 0 && (
            <div className="mt-1">
              <button type="button" className="text-xs text-neutral-500 hover:underline" onClick={() => setShowClaims((v) => !v)} aria-expanded={showClaims}>
                {showClaims ? "▾" : "▸"} {q.claims.length} {q.claims.length === 1 ? "claim" : "claims"} with sources
              </button>
              {showClaims && (
                <div className="mt-1">
                  <Claims claims={q.claims} onEntity={onEntity} />
                </div>
              )}
            </div>
          )}
          {q.run?.error && q.run.status !== "done" && <p className="mt-1 text-xs text-red-600">{q.run.error}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          <button type="button" className={btn} disabled={running || !!busy} onClick={onRun} title="Research this question in its own chat in the project">
            {q.run ? "Run again" : "Run"}
          </button>
          {branch !== null && (
            <button
              type="button"
              className={btn}
              disabled={!branch || !!busy}
              onClick={() => doing("branch", onRunBranch())}
              title="Research every question in this branch that has no finished run, without clarifying questions; two run at a time, the rest wait"
            >
              {busy === "branch" ? "Starting…" : `Run branch (${branch})`}
            </button>
          )}
          {q.run?.status === "awaiting_answers" && q.nodeId && (
            <button
              type="button"
              className={btn}
              disabled={!!busy}
              onClick={() => doing("skip", act(skipQuestions(q.nodeId!)))}
              title="Go on without answering; or answer them in the chat"
            >
              Skip questions
            </button>
          )}
          {q.conversationId && (
            <button type="button" className={btn} onClick={() => navigate(`/c/${q.conversationId}`)}>
              {q.run?.status === "awaiting_answers" || q.run?.status === "awaiting_plan" ? "Answer in chat" : "Chat"}
            </button>
          )}
          {q.run?.documentId && (
            <button type="button" className={btn} onClick={() => navigate(`/d/${q.run!.documentId}`)}>
              Report
            </button>
          )}
          <button
            type="button"
            className={btn}
            disabled={!!busy}
            onClick={() => doing("suggest", onSuggest())}
            title={q.run?.status === "done" ? "Follow-up questions from what the run found" : "Sub-questions that together answer this one"}
          >
            {busy === "suggest" ? "Suggesting…" : "Suggest"}
          </button>
        </div>
      </div>
      {open && (
        <div className="mt-2 flex flex-col gap-2 border-t border-neutral-100 pt-2 dark:border-neutral-800">
          <label className="flex flex-col gap-1 text-xs text-neutral-500">
            Notes (what to look for, sources to prefer; sent with the run)
            <textarea
              className={`${field} h-16`}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              onBlur={() => notes !== (q.notes ?? "") && void act(api.patch(q.id, { notes: notes || null }))}
            />
          </label>
          <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-500">
            <label className="flex items-center gap-1">
              Model
              <select className={field} value={q.modelRef ?? ""} onChange={(e) => void act(api.patch(q.id, { modelRef: e.target.value || null }))}>
                <option value="">the workspace's</option>
                {models.map((m) => (
                  <option key={m.ref} value={m.ref}>
                    {m.displayName ?? m.ref}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1">
              at most
              <input
                className={`${field} w-14`}
                type="number"
                min={1}
                max={60}
                defaultValue={q.budget?.maxMinutes ?? ""}
                onBlur={(e) => limit("maxMinutes", e.target.value)}
                placeholder="—"
              />
              min
            </label>
            <label className="flex items-center gap-1">
              $
              <input
                className={`${field} w-16`}
                type="number"
                min={0}
                step={0.5}
                defaultValue={q.budget?.maxCostUsd ?? ""}
                onBlur={(e) => limit("maxCostUsd", e.target.value)}
                placeholder="—"
              />
            </label>
            <label className="flex items-center gap-1">
              <input
                className={`${field} w-12`}
                type="number"
                min={1}
                max={8}
                defaultValue={q.budget?.maxSubquestions ?? ""}
                onBlur={(e) => limit("maxSubquestions", e.target.value)}
                placeholder="—"
              />
              sub-questions
            </label>
          </div>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (sub.trim()) void act(api.add(projectId, { question: sub.trim(), parentId: q.id })).then(() => setSub(""));
            }}
          >
            <input
              className={`${field} flex-1`}
              value={sub}
              onChange={(e) => setSub(e.target.value)}
              placeholder="A sub-question of your own"
              aria-label="New sub-question"
            />
            <button type="submit" className={btn} disabled={!sub.trim()}>
              Add
            </button>
          </form>
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 text-xs text-neutral-500">Move</span>
            {(
              [
                ["up", "↑", "Up among its siblings"],
                ["down", "↓", "Down among its siblings"],
                ["in", "→", "Under the question above"],
                ["out", "←", "Out to its parent's level"],
              ] as const
            ).map(([dir, label, title]) => (
              <button key={dir} type="button" className={btn} title={title} onClick={() => void act(api.move(q.id, dir))}>
                {label}
              </button>
            ))}
            <button
              type="button"
              className={`${btn} ml-auto flex items-center gap-1`}
              onClick={() => {
                if (window.confirm("Delete this question and the ones under it? Their chats stay.")) void act(api.remove(q.id));
              }}
            >
              <IconTrash size={12} /> Delete
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
