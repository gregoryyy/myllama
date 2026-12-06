// Project templates in the browser (ROAD.md M27): the Templates page, where a project is made from
// one (a deal-room folder becomes a library folder), and a project's Template view with its steps,
// checklist and documents.
import type { AppInfo, LibraryStatus, ModelInfo, ProjectDetail } from "@myllama/core";
import { defineWebExtension } from "@myllama/extension-api/web";
import { onServerEvent } from "@myllama/ui/events";
import { IconLayers } from "@myllama/ui/icons";
import { json, request } from "@myllama/ui/request";
import { navigate } from "@myllama/ui/router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

const base = "/api/ext/templates";
const btn =
  "rounded-lg border border-neutral-300 px-2.5 py-1 text-xs hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800";
const field = "rounded-lg border border-neutral-200 bg-transparent px-2 py-1 text-sm dark:border-neutral-700";

interface TemplateInfo {
  id: string;
  name: string;
  description: string | null;
  source: "built-in" | "yours";
  error?: string;
}
interface Step {
  status: "pending" | "running" | "done" | "error" | "skipped" | "stopped";
  note: string | null;
  done: number;
  total: number;
}
interface Attempt {
  level: "library" | "web" | "research";
  verdict: { status: string; finding: string; confidence: string } | null;
  good: boolean;
  why: string[];
  sources: Array<{ n: number; title: string; url: string }>;
  nodeId?: string;
  retry?: boolean;
}
interface View {
  setup: { templateId: string; target: string; folder: string; modelRef: string; steps: Record<string, Step>; reportDoc: string | null } | null;
  template?: {
    name: string;
    documentTypes: Array<{ id: string; label: string }>;
    checklist: { items: Array<{ id: string; question: string; escalate: string[] }> };
  } | null;
  error?: string | null;
  documents?: Array<{ fileId: number; rel: string; type: string; summary: string | null }>;
  checklist?: Array<{ itemId: string; status: string | null; finding: string | null; level: string | null; good: boolean; attempts: Attempt[] }>;
  running?: boolean;
}

const STEP_LABEL: Record<string, string> = {
  index: "Index the deal-room folder",
  classify: "Sort the documents",
  graph: "Extract parties, dates and obligations (knowledge graph)",
  checklist: "Check the risks",
  questions: "Add the questions to the Research tab",
  report: "Write the report",
};
const LEVEL: Record<string, string> = { library: "deal room", web: "web", research: "deep research" };
const STATUS_STYLE: Record<string, string> = {
  risk: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  fine: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  unclear: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  not_found: "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400",
};

const openSource = (url: string) => (url.startsWith("/") ? navigate(url) : window.open(url, "_blank", "noopener"));

function useModels() {
  const models = useQuery({ queryKey: ["models"], queryFn: () => request<ModelInfo[]>("/api/models"), select: (ms) => ms.filter((m) => m.capabilities.chat) });
  const info = useQuery({ queryKey: ["info"], queryFn: () => request<AppInfo>("/api/info") });
  return { models: models.data ?? [], defaultModel: info.data?.defaultModel ?? null };
}

/** The Templates page: the templates there are, and a new project from one. */
function TemplatesPage() {
  const templates = useQuery({ queryKey: ["templates"], queryFn: () => request<{ templates: TemplateInfo[] }>(`${base}/templates`) });
  const { models, defaultModel } = useModels();
  const [pick, setPick] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [folder, setFolder] = useState("");
  const [model, setModel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = templates.data?.templates.find((t) => t.id === pick) ?? null;

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const project = await request<ProjectDetail>("/api/projects", json("POST", { name: name.trim(), description: `${chosen!.name}: ${target.trim()}` }));
      // the deal room becomes a library folder (if it isn't one), and the project's chats use the library
      const status = await request<LibraryStatus>("/api/library/status");
      if (!status.roots.some((r) => r.path === folder.trim())) {
        const roots = status.roots.map(({ path, name, include, exclude }) => ({
          path,
          ...(name ? { name } : {}),
          ...(include ? { include } : {}),
          ...(exclude ? { exclude } : {}),
        }));
        await request("/api/library/roots", json("PUT", { roots: [...roots, { path: folder.trim(), name: `Deal room: ${target.trim() || name.trim()}` }] }));
      }
      await request(`/api/projects/${project.id}`, json("PATCH", { library: true }));
      await request(
        `${base}/projects/${project.id}/apply`,
        json("POST", { templateId: chosen!.id, target: target.trim(), folder: folder.trim(), modelRef: model ?? defaultModel }),
      );
      navigate(`/p/${project.id}/template`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <IconLayers size={18} /> Project templates
        </h1>
        <p className="text-sm text-neutral-500">
          A template is a research strategy for a project: what documents to expect, what to extract, which risks to check and which questions to research.
          Built-in ones ship with myllama; your own go in <code>~/.myllama/templates/&lt;name&gt;/template.yaml</code>. A project made from one keeps its own
          copy, which you can edit.
        </p>
        <div className="flex flex-col gap-2">
          {templates.data?.templates.map((t) => (
            <button
              key={t.id}
              type="button"
              disabled={!!t.error}
              onClick={() => setPick(t.id)}
              aria-pressed={pick === t.id}
              className={`rounded-xl border px-4 py-3 text-left text-sm ${pick === t.id ? "border-violet-400 bg-violet-50 dark:border-violet-700 dark:bg-violet-950/40" : "border-neutral-200 hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-neutral-900"}`}
            >
              <div className="font-medium">
                {t.name} <span className="text-xs font-normal text-neutral-400">{t.source}</span>
              </div>
              {t.description && <div className="mt-0.5 text-neutral-500">{t.description}</div>}
              {t.error && <div className="mt-0.5 text-xs text-red-600">{t.error}</div>}
            </button>
          ))}
        </div>
        {chosen && (
          <form
            className="flex flex-col gap-3 rounded-xl border border-neutral-200 p-4 text-sm dark:border-neutral-800"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <div className="font-medium">New project from “{chosen.name}”</div>
            <label className="flex flex-col gap-1">
              <span className="text-neutral-500">Project name</span>
              <input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme acquisition" required />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-neutral-500">The company it is about</span>
              <input className={field} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="Acme Corp" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-neutral-500">The deal-room folder (added to the library if it isn't there)</span>
              <input
                className={`${field} font-mono`}
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                placeholder="~/Deals/Acme/data room"
                required
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-neutral-500">Model for sorting, extracting, checking and writing</span>
              <select className={field} value={model ?? defaultModel ?? ""} onChange={(e) => setModel(e.target.value)}>
                {models.map((m) => (
                  <option key={m.ref} value={m.ref}>
                    {m.displayName ?? m.ref}
                  </option>
                ))}
              </select>
            </label>
            {error && <div className="text-red-600">{error}</div>}
            <div>
              <button type="submit" className={btn} disabled={busy || !name.trim() || !folder.trim()}>
                {busy ? "Creating…" : "Create the project and start"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

/** A finding with its [n] as links to the sources of the attempt it came from. */
function Finding({ text, sources }: { text: string; sources: Attempt["sources"] }) {
  const parts = text.split(/(\[\d+\])/g);
  return (
    <span>
      {parts.map((p, i) => {
        const m = /^\[(\d+)\]$/.exec(p);
        const s = m ? sources.find((x) => x.n === Number(m[1])) : null;
        return s ? (
          <button key={i} type="button" className="text-violet-700 hover:underline dark:text-violet-400" title={s.title} onClick={() => openSource(s.url)}>
            [{s.title}]
          </button>
        ) : (
          <span key={i}>{p}</span>
        );
      })}
    </span>
  );
}

/** A project's Template view: its steps, risk checklist and documents. */
function TemplateView({ projectId }: { projectId: string; path: string }) {
  const qc = useQueryClient();
  const v = useQuery({
    queryKey: ["template-project", projectId],
    queryFn: () => request<View>(`${base}/projects/${projectId}`),
    refetchInterval: (q) => (q.state.data?.running ? 4000 : false),
  });
  useEffect(
    () =>
      onServerEvent(
        (ev) => ev.type === "template_changed" && ev.projectId === projectId && void qc.invalidateQueries({ queryKey: ["template-project", projectId] }),
      ),
    [qc, projectId],
  );
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (body: object) =>
    request(`${base}/projects/${projectId}/run`, json("POST", body))
      .then(() => v.refetch())
      .catch((err: Error) => setError(err.message));
  const d = v.data;
  if (!d) return <div className="p-8 text-sm text-neutral-500">Loading…</div>;
  if (!d.setup)
    return (
      <div className="mx-auto max-w-3xl px-6 py-8 text-sm text-neutral-500">
        This project doesn't follow a template.{" "}
        <button type="button" className="underline" onClick={() => navigate("/templates")}>
          Make a project from one
        </button>
        .
      </div>
    );
  const s = d.setup;
  const rows = d.checklist ?? [];
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-4 px-6 py-6 text-sm">
        <header className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => navigate(`/p/${projectId}`)}
            className="text-neutral-500 hover:text-neutral-800"
            aria-label="Back to the project"
          >
            ‹
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold">{d.template?.name ?? s.templateId}</h1>
            <div className="text-xs text-neutral-500">
              {s.target && <>about {s.target} · </>}
              deal room <code>{s.folder}</code> · {s.modelRef}
            </div>
          </div>
          {d.running ? (
            <button
              type="button"
              className={btn}
              onClick={() => void request(`${base}/projects/${projectId}/stop`, { method: "POST" }).then(() => v.refetch())}
            >
              Stop
            </button>
          ) : (
            <button type="button" className={btn} onClick={() => void run({})}>
              Run all steps again
            </button>
          )}
          {s.reportDoc && (
            <button type="button" className={btn} onClick={() => navigate(`/d/${s.reportDoc}`)}>
              Open report
            </button>
          )}
          <button type="button" className={btn} onClick={() => navigate(`/p/${projectId}/research`)}>
            Research tab
          </button>
        </header>
        {(error || d.error) && <div className="rounded-lg bg-red-50 px-3 py-1.5 text-red-800 dark:bg-red-950/40 dark:text-red-300">{error ?? d.error}</div>}

        <section className="flex flex-col gap-1 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
          {Object.entries(STEP_LABEL).map(([id, label]) => {
            const st = s.steps[id];
            return (
              <div key={id} className="flex items-center gap-2">
                <span
                  className={`w-20 shrink-0 text-xs ${st?.status === "error" ? "text-red-600" : st?.status === "done" ? "text-emerald-700 dark:text-emerald-400" : st?.status === "running" ? "animate-pulse text-violet-700" : "text-neutral-400"}`}
                >
                  {st?.status ?? "pending"}
                </span>
                <span className="flex-1">
                  {label}
                  {st?.status === "running" && st.total > 0 && (
                    <span className="text-neutral-500">
                      {" "}
                      · {st.done}/{st.total}
                    </span>
                  )}
                  {st?.note && <span className="text-xs text-neutral-500"> · {st.note}</span>}
                </span>
                <button type="button" className={btn} disabled={d.running} onClick={() => void run({ from: id })} title="Run this step and the ones after it">
                  From here
                </button>
              </div>
            );
          })}
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="font-medium">Risk checklist</h2>
          {d.template?.checklist.items.map((item) => {
            const r = rows.find((x) => x.itemId === item.id);
            const kept = r?.attempts.find((a) => a.good) ?? r?.attempts.filter((a) => a.verdict?.status === r.status && a.level === r.level).at(-1);
            return (
              <div key={item.id} className="rounded-lg border border-neutral-200 px-3 py-2 dark:border-neutral-800">
                <div className="flex items-start gap-2">
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1.5 text-xs ${STATUS_STYLE[r?.status ?? ""] ?? "bg-neutral-100 text-neutral-500 dark:bg-neutral-800"}`}
                  >
                    {r?.status?.replace("_", " ") ?? (r ? "checking…" : "not checked")}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{item.question}</div>
                    {r?.finding && kept && (
                      <div className="mt-0.5 text-neutral-700 dark:text-neutral-300">
                        <Finding text={r.finding} sources={kept.sources} />
                      </div>
                    )}
                    {r && r.attempts.length > 0 && (
                      <div className="mt-0.5 text-xs text-neutral-500">
                        from {LEVEL[r.level ?? ""] ?? r.level}
                        {!r.good && " · not settled"} · looked in {[...new Set(r.attempts.map((a) => LEVEL[a.level]))].join(" → ")}
                        {item.escalate.length > new Set(r.attempts.map((a) => a.level)).size &&
                          ` (may go on to ${item.escalate.map((l) => LEVEL[l]).join(" → ")})`}{" "}
                        <button type="button" className="underline" onClick={() => setOpen(open === item.id ? null : item.id)}>
                          {open === item.id ? "hide" : "why"}
                        </button>
                      </div>
                    )}
                    {open === item.id && r && (
                      <ul className="mt-1 flex flex-col gap-0.5 text-xs text-neutral-500">
                        {r.attempts.map((a, i) => (
                          <li key={i}>
                            {LEVEL[a.level]}
                            {a.retry ? " (asked again)" : ""}:{" "}
                            {a.verdict ? `${a.verdict.status.replace("_", " ")}, ${a.verdict.confidence} confidence` : "no answer"} —{" "}
                            {a.good ? "good enough" : a.why.join("; ")}
                            {a.sources.length > 0 && ` · ${a.sources.length} sources`}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <button type="button" className={btn} disabled={d.running} onClick={() => void run({ only: "checklist", items: [item.id] })}>
                    Check again
                  </button>
                </div>
              </div>
            );
          })}
        </section>

        {d.documents && d.documents.length > 0 && (
          <section className="flex flex-col gap-1">
            <h2 className="font-medium">Documents</h2>
            {d.template?.documentTypes.map((t) => {
              const docs = d.documents!.filter((x) => x.type === t.id);
              return docs.length ? (
                <div key={t.id}>
                  <div className="text-xs text-neutral-500">
                    {t.label} ({docs.length})
                  </div>
                  <ul className="ml-3">
                    {docs.map((x) => (
                      <li key={x.fileId}>
                        <button type="button" className="font-medium hover:underline" onClick={() => navigate(`/library/f/${x.fileId}`)}>
                          {x.rel}
                        </button>
                        {x.summary && <span className="text-neutral-500"> — {x.summary}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null;
            })}
          </section>
        )}
      </div>
    </div>
  );
}

export default defineWebExtension({
  pages: [{ path: "templates", title: () => "Templates", Component: TemplatesPage, nav: { label: "Templates", icon: IconLayers } }],
  projectViews: [{ id: "template", label: "Template", icon: IconLayers, Component: TemplateView }],
});
