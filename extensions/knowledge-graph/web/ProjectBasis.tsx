// A project's research basis (ROAD.md M17): which part of a knowledge graph deep research in this
// project starts from. Kept in the project's knowledge-graph.yaml; a run can choose another next to
// the Research switch.
import type { GraphSelection } from "@myllama/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "./api.ts";

const btn = "rounded-lg border border-neutral-300 px-3 py-1 text-sm hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800";
const field = "rounded-lg border border-neutral-200 bg-transparent px-2 py-1 text-sm dark:border-neutral-700";

const list = (s: string) =>
  s
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);

export function ProjectBasis({ projectId }: { projectId: string; path: string }) {
  const saved = useQuery({ queryKey: ["kg-project-basis", projectId], queryFn: () => api.projectBasis(projectId), retry: false });
  const graphs = useQuery({ queryKey: ["kg-graphs"], queryFn: api.graphs, retry: false });
  const [sel, setSel] = useState<GraphSelection>({});
  const [note, setNote] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.previewBasis>>["basis"] | undefined>(undefined);
  useEffect(() => {
    if (saved.data) setSel(saved.data.selection);
  }, [saved.data]);
  const graph = graphs.data?.graphs.find((g) => g.id === (sel.graph ?? graphs.data?.default)) ?? null;
  const overview = useQuery({
    queryKey: ["kg", "basis-types", graph?.id ?? "", sel.snapshot ?? ""],
    queryFn: () => api.overviewOf({ graph: graph!.id, snapshot: sel.snapshot ?? null }),
    enabled: !!graph,
  });
  if (saved.isError || graphs.isError || !graphs.data) return null;

  const set = (patch: Partial<GraphSelection>) => {
    setSel((s) => ({ ...s, ...patch }));
    setNote(null);
    setPreview(undefined);
  };
  const types = new Set(sel.types ?? []);
  const save = async () => {
    const r = await api.saveProjectBasis(projectId, sel);
    setSel(r.selection);
    setNote(`Saved in ${r.file}.`);
    void saved.refetch();
  };
  const show = async () => setPreview((await api.previewBasis({ question, projectId, selection: sel })).basis);

  return (
    <section>
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className="text-sm font-semibold">Research basis</h2>
        <span className="text-xs text-neutral-500">
          the part of a knowledge graph deep research in this project starts from (with the Library on); a run can pick another next to Research
        </span>
      </div>
      <div className="flex flex-col gap-3 rounded-xl border border-neutral-200 p-3 text-sm dark:border-neutral-800">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5">
            Graph
            <select className={field} value={sel.graph ?? ""} onChange={(e) => set({ graph: e.target.value || null, snapshot: null, types: [] })}>
              <option value="">the one chats use</option>
              {graphs.data.graphs.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            State
            <select className={field} value={sel.snapshot ?? ""} onChange={(e) => set({ snapshot: e.target.value || null })}>
              <option value="">current</option>
              {graph?.snapshots.map((s) => (
                <option key={s.id} value={s.id}>
                  snapshot {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5" title="How many relations away from the entities a question names">
            Steps around
            <select className={field} value={sel.hops ?? 1} onChange={(e) => set({ hops: Number(e.target.value) })}>
              {[0, 1, 2].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5">
            At most
            <input
              type="number"
              min={1}
              max={200}
              className={`${field} w-16`}
              value={sel.limit ?? 30}
              onChange={(e) => set({ limit: Number(e.target.value) || 30 })}
            />
            entities
          </label>
        </div>
        <div>
          <div className="mb-1 text-neutral-500">Entity types (none ticked: all; a type includes the narrower ones under it)</div>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {overview.data?.types.map((t) => (
              <label key={t.type} className="flex items-center gap-1" style={{ marginLeft: t.depth ? `${t.depth}rem` : undefined }}>
                <input
                  type="checkbox"
                  checked={types.has(t.type)}
                  onChange={(e) => set({ types: e.target.checked ? [...types, t.type] : [...types].filter((x) => x !== t.type) })}
                />
                {t.type.replace(/_/g, " ")} <span className="text-neutral-400">({t.all})</span>
              </label>
            ))}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-neutral-500">Relations (predicates, comma-separated; empty: all)</span>
            <input
              className={field}
              value={(sel.predicates ?? []).join(", ")}
              onChange={(e) => set({ predicates: list(e.target.value) })}
              placeholder="party_to, obliges, part_of"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-neutral-500">Found in these library files (folders or globs, one per line; empty: all)</span>
            <textarea
              className={`${field} h-16 font-mono text-xs`}
              value={(sel.files ?? []).join("\n")}
              onChange={(e) => set({ files: list(e.target.value) })}
              placeholder={"deals/acme\n**/*.pdf"}
            />
          </label>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className={btn} onClick={() => void save()}>
            Save
          </button>
          {note && <span className="text-xs text-neutral-500">{note}</span>}
        </div>
        <div className="flex flex-col gap-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <div className="flex items-center gap-2">
            <input
              className={`${field} flex-1`}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && question.trim() && void show()}
              placeholder="A research question, to see what it would start from"
              aria-label="Research question to preview"
            />
            <button type="button" className={btn} disabled={!question.trim()} onClick={() => void show()}>
              Preview
            </button>
          </div>
          {preview === null && (
            <div className="text-xs text-neutral-500">Nothing in the graph fits: the run would start from the library and the web alone.</div>
          )}
          {preview && (
            <div className="text-xs">
              <div className="mb-1 text-neutral-500">
                From the {preview.from}: {preview.entities.length} entities, {preview.relations} relations, {preview.sources.length} places
              </div>
              <pre className="max-h-64 overflow-auto rounded-lg bg-neutral-50 p-2 whitespace-pre-wrap dark:bg-neutral-900">
                {preview.text
                  .split("\n")
                  .filter((l) => l.startsWith("- "))
                  .join("\n")
                  .replace(/\[\[g(\d+)\]\]/g, "[$1]")}
              </pre>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
