// The Knowledge graph page (sidebar → Knowledge graph, ROAD.md M15): pick library files and a model,
// extract, then confirm merges, browse entities with their sources, and make a glossary, a taxonomy or
// a graph as canvas documents. Exports and the schema that steers extraction are here too.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { onServerEvent } from "@myllama/ui/events";
import { IconDownload, IconSearch } from "@myllama/ui/icons";
import { navigate } from "@myllama/ui/router";
import { api, select, sk, type SchemaTerm, type TypeCount, type Updates } from "./api.ts";
import { GraphBar, Ontologies, Vaults } from "./GraphSections.tsx";
import { byPlace } from "./GraphView.tsx";
import { EntityWikiButton, WikiPanel } from "./Wiki.tsx";

const box = "rounded-xl border border-neutral-200 dark:border-neutral-800";
const btn = "rounded-lg border border-neutral-300 px-3 py-1 text-sm hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800";
const primary = "rounded-lg bg-neutral-900 px-3 py-1 text-sm text-white hover:bg-neutral-700 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900";

function useLive(keys: string[][]) {
  const qc = useQueryClient();
  useEffect(() => onServerEvent((e) => e.type === "graph_changed" && keys.forEach((k) => void qc.invalidateQueries({ queryKey: k }))), [qc, keys]);
}

const KEYS = [["kg"], ["kg-files"], ["kg-merges"], ["kg-entities"]];

/** A small turning ring, for work that has started but shows no progress yet. */
const Spinner = () => (
  <span aria-hidden className="inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent opacity-70" />
);

export function GraphPage({ search }: { search: URLSearchParams }) {
  // which graph and snapshot (M16), from the page's address; every call and cached query is about it
  select({ graph: search.get("graph"), snapshot: search.get("snapshot") });
  useLive(KEYS);
  const overview = useQuery({ queryKey: ["kg", sk()], queryFn: api.overview });
  const o = overview.data;
  const running = o?.run.status === "running";
  const [inGraph, setInGraph] = useState(false);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-4xl flex-col gap-6 px-6 py-6">
        <header>
          <h1 className="text-2xl font-semibold">Knowledge graph</h1>
          <p className="mt-1 text-sm text-neutral-500">
            Entities and relations extracted from library files by a model, each kept only where the text names it, with the file and page it came from. Chats
            with the Library switch on can answer from it (graph_search, graph_neighbors).
          </p>
          {o && (
            <p className="mt-2 text-sm">
              {o.entities} entities · {o.relations} relations · {o.mentions} mentions ·{" "}
              <button
                type="button"
                className="underline decoration-neutral-300 underline-offset-2 hover:decoration-neutral-600 dark:decoration-neutral-600"
                title="Show the files in the graph"
                onClick={() => {
                  setInGraph(true);
                  document.getElementById("kg-files")?.scrollIntoView({ block: "center", behavior: "smooth" });
                }}
              >
                {o.files} {o.files === 1 ? "file" : "files"}
              </button>
            </p>
          )}
        </header>
        {overview.error && <p className="text-sm text-red-600">{(overview.error as Error).message}</p>}
        <GraphBar o={o} busy={running} />
        {o?.readOnly ? (
          <p className="text-sm text-neutral-500">
            A snapshot is read-only: browse it, make documents and export it; to change the graph, switch to its current state.
          </p>
        ) : (
          <Extract inGraph={inGraph} setInGraph={setInGraph} />
        )}
        {o && <Ontologies o={o} busy={running} />}
        {o && <Vaults o={o} busy={running} />}
        {!!o?.entities && <Outputs types={o.types} />}
        {!!o?.pendingMerges && !o.readOnly && <Merges />}
        {!!o?.entities && <Entities types={o.types} />}
        {!!o?.entities && !o.readOnly && <WikiSection />}
        {!o?.readOnly && <Schema terms={o?.schema ?? []} />}
        {!!o?.entities && !o.readOnly && <Clear />}
      </div>
    </div>
  );
}

/** "2 changed, 1 no longer in the library" and the Update button. */
function UpdateRow(p: {
  u: Updates;
  withNew: boolean;
  setWithNew: (v: boolean) => void;
  all: boolean;
  setAll: (v: boolean) => void;
  busy: boolean;
  onUpdate: () => void;
}) {
  const { u } = p;
  const inGraph = u.current.length + u.changed.length + u.unfinished.length + u.removed.length;
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const parts = [
    u.changed.length && `${n(u.changed.length, "file")} changed`,
    u.unfinished.length && `${n(u.unfinished.length, "file")} not finished`,
    u.removed.length && `${n(u.removed.length, "file")} no longer in the library`,
  ].filter(Boolean);
  const todo = parts.length || (p.withNew && u.fresh.length) || (p.all && inGraph);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-800">
      <span className="flex-1">
        {p.busy
          ? "Extracting; checked against the library again when it ends."
          : inGraph
            ? parts.length
              ? `Since the last run: ${parts.join(", ")}.`
              : "The graph is up to date with its files."
            : "The graph is empty."}
      </span>
      {!!u.fresh.length && (
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={p.withNew} onChange={(e) => p.setWithNew(e.target.checked)} />
          and {n(u.fresh.length, "new library file")}
        </label>
      )}
      {!!inGraph && (
        <label className="flex items-center gap-1.5" title="After changing the schema or the model: every file in the graph is read again from the start">
          <input type="checkbox" checked={p.all} onChange={(e) => p.setAll(e.target.checked)} />
          read all again
        </label>
      )}
      <button type="button" className={primary} disabled={p.busy || !todo} onClick={p.onUpdate}>
        Update
      </button>
    </div>
  );
}

function Extract({ inGraph, setInGraph }: { inGraph: boolean; setInGraph: (v: boolean) => void }) {
  const qc = useQueryClient();
  const files = useQuery({ queryKey: ["kg-files", sk()], queryFn: api.files });
  const models = useQuery({ queryKey: ["kg-models"], queryFn: api.models });
  const run = useQuery({
    queryKey: ["kg", sk()],
    queryFn: api.overview,
    select: (o) => o.run,
  });
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [model, setModel] = useState("");
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const r = run.data;
  const running = r?.status === "running";
  const graphFiles = (files.data?.files ?? []).filter((f) => f.pieces !== null).length;
  const shown = (files.data?.files ?? [])
    .filter((f) => !inGraph || f.pieces !== null)
    .filter((f) => !filter.trim() || `${f.rel} ${f.title ?? ""}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const start = async () => {
    setError(null);
    setStarting(true);
    try {
      await api.run({ fileIds: [...picked], model: model || undefined });
      await qc.refetchQueries({ queryKey: ["kg"] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };
  const updates = useQuery({ queryKey: ["kg-updates", sk()], queryFn: api.updates, enabled: !running });
  // compared again when a run ends or files change, not while a run reports progress
  // biome-ignore lint/correctness/useExhaustiveDependencies: compared again when a run ends or files change (see above)
  useEffect(() => {
    if (!running) void qc.invalidateQueries({ queryKey: ["kg-updates"] });
  }, [qc, running, r?.finishedAt, files.dataUpdatedAt]);
  const [withNew, setWithNew] = useState(true);
  const [all, setAll] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const update = async () => {
    setError(null);
    setNote(null);
    setStarting(true);
    try {
      const res = await api.update({ model: model || undefined, includeNew: withNew, all });
      if (!res.run)
        setNote(
          res.removed
            ? `Took ${res.removed} file${res.removed === 1 ? "" : "s"} out that are no longer in the library; nothing to read.`
            : "Nothing to read: the graph is up to date.",
        );
      await qc.refetchQueries({ queryKey: ["kg"] });
      setAll(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };
  const toggle = (id: number) => setPicked((p) => (p.has(id) ? new Set([...p].filter((x) => x !== id)) : new Set([...p, id])));
  return (
    <section className={`${box} flex flex-col gap-3 p-4`}>
      <h2 className="font-medium">Extract from library files</h2>
      {files.data && !files.data.files.length && <p className="text-sm text-neutral-500">Nothing indexed yet: add folders on the Library page first.</p>}
      {!!files.data?.files.length && (
        <>
          <div className="flex items-center gap-2 text-sm">
            <label className="flex items-center gap-2">
              Model
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="rounded-lg border border-neutral-200 bg-transparent px-2 py-1 dark:border-neutral-700"
              >
                <option value="">{models.data?.default ? `${models.data.default} (default)` : "default"}</option>
                {models.data?.models.map((m) => (
                  <option key={m.ref} value={m.ref}>
                    {m.ref}
                    {m.local ? "" : " (online, names masked)"}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {updates.data && (
            <UpdateRow
              u={updates.data}
              withNew={withNew}
              setWithNew={setWithNew}
              all={all}
              setAll={setAll}
              busy={running || starting}
              onUpdate={() => void update()}
            />
          )}
          <h3 className="mt-1 text-sm font-medium text-neutral-500">Or pick files</h3>
          <div className="flex items-center gap-2">
            <label className="flex flex-1 items-center gap-2 rounded-lg border border-neutral-200 px-3 py-1 text-sm dark:border-neutral-700">
              <IconSearch size={14} className="text-neutral-400" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter files"
                aria-label="Filter files"
                className="flex-1 bg-transparent outline-none"
              />
            </label>
            <button
              type="button"
              aria-pressed={inGraph}
              title="Show only the files in the graph"
              className={`${btn} ${inGraph ? "border-neutral-900 bg-neutral-900 text-white hover:bg-neutral-700 dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900" : ""}`}
              onClick={() => setInGraph(!inGraph)}
            >
              In the graph ({graphFiles})
            </button>
            <button type="button" className={btn} onClick={() => setPicked(new Set(shown.map((f) => f.id)))}>
              Select shown
            </button>
            <button type="button" className={btn} onClick={() => setPicked(new Set())} disabled={!picked.size}>
              None
            </button>
          </div>
          <ul id="kg-files" className="max-h-64 overflow-y-auto rounded-lg border border-neutral-200 text-sm dark:border-neutral-800">
            {!shown.length && <li className="px-3 py-2 text-neutral-500">{inGraph && !graphFiles ? "No file is in the graph yet." : "No file matches."}</li>}
            {shown.map((f) => (
              <li key={f.id} className="flex items-center gap-2 border-b border-neutral-100 px-3 py-1 last:border-0 dark:border-neutral-900">
                <input type="checkbox" checked={picked.has(f.id)} onChange={() => toggle(f.id)} aria-label={f.rel} />
                <span className="flex-1 truncate" title={f.rel}>
                  {f.rel}
                </span>
                {f.pieces !== null && (
                  <span className="text-xs text-neutral-500">
                    {f.done === f.pieces ? "in the graph" : `${f.done}/${f.pieces} parts`}
                    {!running && (
                      <button
                        type="button"
                        className="ml-2 text-neutral-400 hover:text-red-600"
                        title="Take this file out of the graph"
                        onClick={() => void api.forgetFile(f.id)}
                      >
                        remove
                      </button>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button type="button" className={`${primary} flex items-center gap-2`} disabled={!picked.size || running || starting} onClick={() => void start()}>
              {starting && <Spinner />}
              {starting ? "Starting…" : running ? "Extracting…" : `Extract from ${picked.size} file${picked.size === 1 ? "" : "s"}`}
            </button>
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          {note && !running && <p className="text-sm text-neutral-500">{note}</p>}
        </>
      )}
      {/* under the button, where the eye is after a click */}
      {r && r.status !== "idle" && (
        <div className="rounded-lg bg-neutral-50 p-3 text-sm dark:bg-neutral-900">
          {running ? (
            <>
              <div className="flex items-center gap-2">
                <Spinner />
                <span className="flex-1">
                  {r.done
                    ? `File ${r.fileIndex} of ${r.files}: ${r.file} — part ${Math.min(r.piece + 1, r.pieces)} of ${r.pieces}`
                    : `Reading the first part${r.file ? ` of ${r.file}` : ""}; loading the model can take a minute…`}
                </span>
                <button type="button" className={btn} onClick={() => void api.stop()}>
                  Stop
                </button>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
                <div
                  className={`h-full bg-neutral-700 dark:bg-neutral-300 ${r.done ? "" : "animate-pulse"}`}
                  style={{
                    width: r.done ? `${Math.round((r.done / Math.max(1, r.total)) * 100)}%` : "30%",
                  }}
                />
              </div>
            </>
          ) : (
            <div>
              {r.status === "done" && !r.done
                ? "Nothing new to read: the picked files are already in the graph. Remove a file to read it again."
                : `${r.status === "done" ? "Finished" : r.status === "stopped" ? "Stopped (extracting again continues where it stopped)" : `Stopped: ${r.note ?? "error"}`} — ${r.done} part${r.done === 1 ? "" : "s"}`}
            </div>
          )}
          <div className="mt-1 text-xs text-neutral-500">
            {r.model} · {r.added.entities} new entities, {r.added.relations} new relations
            {r.errors.length ? ` · ${r.errors.length} error${r.errors.length === 1 ? "" : "s"}: ${r.errors.at(-1)}` : ""}
          </div>
        </div>
      )}
    </section>
  );
}

function Outputs({ types }: { types: TypeCount[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [only, setOnly] = useState<string>("");
  const make = async (kind: "glossary" | "taxonomy" | "graph") => {
    setBusy(kind);
    setError(null);
    try {
      const { id } = await api.document({
        kind,
        ...(kind === "graph" && only
          ? {
              types: [only],
              title: `Knowledge graph: ${only.replace(/_/g, " ")}`,
            }
          : {}),
      });
      navigate(`/d/${id}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className={`${box} flex flex-col gap-3 p-4`}>
      <h2 className="font-medium">Make a document</h2>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button type="button" className={btn} disabled={!!busy} onClick={() => void make("glossary")}>
          Glossary
        </button>
        <button type="button" className={btn} disabled={!!busy} onClick={() => void make("taxonomy")}>
          Taxonomy
        </button>
        <button type="button" className={btn} disabled={!!busy} onClick={() => void make("graph")}>
          Graph
        </button>
        <select
          value={only}
          onChange={(e) => setOnly(e.target.value)}
          aria-label="Types in the graph"
          className="rounded-lg border border-neutral-200 bg-transparent px-2 py-1 dark:border-neutral-700"
        >
          <option value="">all types (150 most mentioned)</option>
          <TypeOptions types={types} />
        </select>
        <span className="ml-auto flex items-center gap-2 text-neutral-500">
          <IconDownload size={14} />
          {(["ttl", "jsonld", "csv", "graphml"] as const).map((f) => (
            <a key={f} href={api.exportUrl(f)} className="hover:underline">
              {f === "ttl" ? "Turtle" : f === "jsonld" ? "JSON-LD" : f.toUpperCase().replace("GRAPHML", "GraphML")}
            </a>
          ))}
        </span>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </section>
  );
}

function Merges() {
  const qc = useQueryClient();
  const merges = useQuery({ queryKey: ["kg-merges", sk()], queryFn: api.merges });
  const decide = async (id: number, d: "merge" | "keep") => {
    await api.decide(id, d).catch(() => undefined);
    void qc.invalidateQueries({ queryKey: ["kg-merges"] });
  };
  if (!merges.data?.merges.length) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-medium text-neutral-500">One thing under two names? ({merges.data.merges.length})</h2>
      {merges.data.merges.slice(0, 30).map((m) => (
        <div key={m.id} className={`${box} flex items-center gap-3 px-4 py-2 text-sm`}>
          <span className="flex-1">
            <b>{m.a.label}</b> <span className="text-neutral-500">({m.a.mentions})</span> and <b>{m.b.label}</b>{" "}
            <span className="text-neutral-500">({m.b.mentions})</span>
            <span className="ml-2 text-xs text-neutral-500">{m.reason}</span>
          </span>
          <button type="button" className={btn} onClick={() => void decide(m.id, "merge")}>
            Merge
          </button>
          <button type="button" className={btn} onClick={() => void decide(m.id, "keep")}>
            Keep both
          </button>
        </div>
      ))}
    </section>
  );
}

/** A type filter's options: narrower types indented under their broader one, counted in. */
function TypeOptions({ types }: { types: TypeCount[] }) {
  return types.map((t) => (
    <option key={t.type} value={t.type}>
      {"\u00a0\u00a0".repeat(t.depth)}
      {t.type.replace(/_/g, " ")} ({t.all})
    </option>
  ));
}

function Entities({ types }: { types: TypeCount[] }) {
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ["kg-entities", q, type, sk()],
    queryFn: () => api.entities(q, type || undefined),
  });
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-sm font-medium text-neutral-500">Entities</h2>
        <select
          value={type}
          onChange={(e) => setType(e.target.value)}
          aria-label="Type"
          className="rounded-lg border border-neutral-200 bg-transparent px-2 py-1 text-sm dark:border-neutral-700"
        >
          <option value="">all types</option>
          <TypeOptions types={types} />
        </select>
        <label className="flex items-center gap-2 rounded-lg border border-neutral-200 px-3 py-1 text-sm dark:border-neutral-700">
          <IconSearch size={14} className="text-neutral-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search"
            aria-label="Search entities"
            className="w-40 bg-transparent outline-none"
          />
        </label>
      </div>
      {list.data?.entities.map((e) => (
        <div key={e.id} className={`${box} px-4 py-2 text-sm`}>
          <button
            type="button"
            className="flex w-full items-baseline gap-2 text-left"
            onClick={() => setOpen(open === e.id ? null : e.id)}
            aria-expanded={open === e.id}
          >
            <span className="font-medium">{e.label}</span>
            <span className="text-xs text-neutral-500">{e.type.replace(/_/g, " ")}</span>
            <span className="flex-1 truncate text-neutral-600 dark:text-neutral-400">{e.description}</span>
            <span className="text-xs text-neutral-500">{e.mentions}</span>
          </button>
          {open === e.id && <EntityDetail id={e.id} />}
        </div>
      ))}
    </section>
  );
}

function EntityDetail({ id }: { id: string }) {
  const d = useQuery({
    queryKey: ["kg-entity", id, sk()],
    queryFn: () => api.entity(id),
  });
  const [busy, setBusy] = useState(false);
  if (!d.data) return <p className="mt-2 text-neutral-500">Loading…</p>;
  const { entity, relations, mentions } = d.data;
  const graph = async () => {
    setBusy(true);
    try {
      const { id: doc } = await api.document({
        kind: "graph",
        around: entity.id,
        title: `Around ${entity.label}`,
      });
      navigate(`/d/${doc}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-neutral-100 pt-2 dark:border-neutral-900">
      {entity.aliases.filter((a) => a !== entity.label).length > 0 && (
        <div className="text-xs text-neutral-500">Also: {entity.aliases.filter((a) => a !== entity.label).join(", ")}</div>
      )}
      {!!relations.length && (
        <ul className="flex flex-col gap-0.5">
          {relations.map((r) => (
            <li key={r.id}>
              {r.direction === "out" ? (
                <>
                  <span className="text-neutral-500">{r.predicate.replace(/_/g, " ")}</span> <b>{r.other.label}</b>
                </>
              ) : (
                <>
                  <b>{r.other.label}</b> <span className="text-neutral-500">{r.predicate.replace(/_/g, " ")}</span> this
                </>
              )}
              {r.mentions[0] && (
                <a href={r.mentions[0].url} title={r.mentions[0].quote} className="ml-2 text-xs text-blue-700 hover:underline dark:text-blue-400">
                  {r.mentions[0].file}
                  {r.mentions[0].page ? `, p. ${r.mentions[0].page}` : ""}
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
      <ul className="flex flex-col gap-1">
        {byPlace(mentions)
          .slice(0, 6)
          .map((m) => (
            <li key={m.id} className="text-xs">
              <a href={m.url} className="text-blue-700 hover:underline dark:text-blue-400">
                {m.file}
                {m.page ? `, p. ${m.page}` : ""}
              </a>{" "}
              <span className="text-neutral-600 dark:text-neutral-400">{m.quote}</span>
            </li>
          ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} disabled={busy} onClick={() => void graph()}>
          Graph around it
        </button>
        {!entity.imported && <EntityWikiButton entityId={entity.id} />}
      </div>
    </div>
  );
}

/** The graph's wiki (M44): a page for each important thing, kept up to date by a local model. */
function WikiSection() {
  return (
    <section className={`${box} p-4`}>
      <h2 className="font-medium">Wiki</h2>
      <p className="mb-3 mt-1 text-sm text-neutral-500">
        A page for each thing found in at least two sources, written from the places the graph found it, every paragraph with its sources. New sources add
        paragraphs; what's on a page, including your edits, stays.
      </p>
      <WikiPanel where={null} />
    </section>
  );
}

/** Lines "name < broader: description" ⇄ schema terms. */
const toLines = (ts: SchemaTerm[]) => ts.map((t) => `${t.name}${t.parent ? ` < ${t.parent}` : ""}${t.description ? `: ${t.description}` : ""}`).join("\n");
const fromLines = (kind: SchemaTerm["kind"], text: string): SchemaTerm[] =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const i = l.indexOf(":");
      const [name, parent] = (i > 0 ? l.slice(0, i) : l).split("<").map((x) => x.trim());
      return {
        kind,
        name: name!,
        label: null,
        description: i > 0 ? l.slice(i + 1).trim() || null : null,
        parent: parent || null,
      };
    });

function Schema({ terms }: { terms: SchemaTerm[] }) {
  const qc = useQueryClient();
  const [classes, setClasses] = useState("");
  const [predicates, setPredicates] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const current = useMemo(
    () => ({
      c: toLines(terms.filter((t) => t.kind === "class")),
      p: toLines(terms.filter((t) => t.kind === "predicate")),
    }),
    [terms],
  );
  useEffect(() => {
    setClasses(current.c);
    setPredicates(current.p);
  }, [current]);
  const save = async () => {
    await api.setSchema([...fromLines("class", classes), ...fromLines("predicate", predicates)]);
    setSaved("Saved; it applies to the next extraction.");
    void qc.invalidateQueries({ queryKey: ["kg"] });
  };
  const area = "h-28 w-full rounded-lg border border-neutral-200 bg-transparent p-2 font-mono text-xs dark:border-neutral-700";
  return (
    <details className={`${box} p-4`}>
      <summary className="cursor-pointer font-medium">
        Schema {terms.length ? `(${terms.length} terms)` : "(none: the model picks types and predicates)"}
      </summary>
      <p className="mt-2 text-sm text-neutral-500">
        Limit extraction to these entity types and predicates, one per line as “name: what it means”, or “name &lt; broader: what it means” for a narrower one
        (filtering by the broader type shows it too). Empty: a starter set the model may extend. “is_a” and “part_of” build the taxonomy.
      </p>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        <label className="text-sm">
          Types
          <textarea
            value={classes}
            onChange={(e) => setClasses(e.target.value)}
            className={area}
            placeholder={"person\nresearcher < person\norganization\nmethod: a way of doing something"}
          />
        </label>
        <label className="text-sm">
          Predicates
          <textarea value={predicates} onChange={(e) => setPredicates(e.target.value)} className={area} placeholder={"is_a\npart_of\nuses"} />
        </label>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <button type="button" className={btn} onClick={() => void save()}>
          Save schema
        </button>
        {saved && <span className="text-xs text-neutral-500">{saved}</span>}
      </div>
    </details>
  );
}

function Clear() {
  const [sure, setSure] = useState(false);
  return (
    <section className="flex items-center gap-2 text-sm text-neutral-500">
      {sure ? (
        <>
          Delete every entity, relation and mention? The library files stay.
          <button type="button" className={btn} onClick={() => void api.clear().then(() => setSure(false))}>
            Empty the graph
          </button>
          <button type="button" className={btn} onClick={() => setSure(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" className="hover:text-red-600" onClick={() => setSure(true)}>
          Empty the graph…
        </button>
      )}
    </section>
  );
}
