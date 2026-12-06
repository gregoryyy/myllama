// The Knowledge graph page's M16 sections: which graph and snapshot it shows (and which one chats
// use), imported ontologies with their versions, and Obsidian vaults (read their links; write notes
// back after review).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { navigate } from "@myllama/ui/router";
import { api, type GraphInfo, type NoteProposal, type Overview, type Sel } from "./api.ts";

const box = "rounded-xl border border-neutral-200 dark:border-neutral-800";
const btn = "rounded-lg border border-neutral-300 px-3 py-1 text-sm hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800";
const primary = "rounded-lg bg-neutral-900 px-3 py-1 text-sm text-white hover:bg-neutral-700 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900";
const field = "rounded-lg border border-neutral-200 bg-transparent px-2 py-1 text-sm dark:border-neutral-700";

/** The page's address for a selection. */
export function go(s: Sel): void {
  const p = new URLSearchParams({ ...(s.graph ? { graph: s.graph } : {}), ...(s.snapshot ? { snapshot: s.snapshot } : {}) });
  navigate(`/knowledge-graph${p.toString() ? `?${p}` : ""}`);
}

const day = (iso: string) => iso.slice(0, 16).replace("T", " ");

export function useGraphs() {
  return useQuery({ queryKey: ["kg-graphs"], queryFn: api.graphs });
}

/** Which graph and snapshot: switch, create, rename, delete, take snapshots, choose the one chats use. */
export function GraphBar({ o, busy }: { o: Overview | undefined; busy: boolean }) {
  const qc = useQueryClient();
  const all = useGraphs();
  const [error, setError] = useState<string | null>(null);
  const [naming, setNaming] = useState<"new" | "rename" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [name, setName] = useState("");
  const g = o?.graph;
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("kg") });
  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    setNote(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  if (!g || !all.data) return null;
  return (
    <section className={`${box} flex flex-col gap-2 p-3 text-sm`}>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">
          Graph
          <select value={g.id} onChange={(e) => go({ graph: e.target.value, snapshot: null })} className={field} aria-label="Graph">
            {all.data.graphs.map((x: GraphInfo) => (
              <option key={x.id} value={x.id}>
                {x.name}
                {x.isDefault ? " (chats)" : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          State
          <select value={o.snapshot?.id ?? ""} onChange={(e) => go({ graph: g.id, snapshot: e.target.value || null })} className={field} aria-label="Snapshot">
            <option value="">current</option>
            {g.snapshots.map((s) => (
              <option key={s.id} value={s.id}>
                snapshot {s.label}
              </option>
            ))}
          </select>
        </label>
        {!o.snapshot && (
          <button
            type="button"
            className={btn}
            disabled={busy}
            title="Freeze the graph as it is now, read-only, with its ontology version and model"
            onClick={() =>
              void act(async () => {
                const r = await api.snapshot(g.id);
                setNote(
                  `Snapshot ${r.snapshot.label} taken: ${r.snapshot.stats.entities} entities, ${r.snapshot.stats.relations} relations. Pick it under State to see it.`,
                );
              })
            }
          >
            Take snapshot
          </button>
        )}
        {o.snapshot && (
          <button
            type="button"
            className={btn}
            onClick={() =>
              void act(async () => {
                await api.deleteSnapshot(g.id, o.snapshot!.id);
                go({ graph: g.id, snapshot: null });
              })
            }
          >
            Delete snapshot
          </button>
        )}
        <span className="ml-auto flex items-center gap-2">
          {g.isDefault ? (
            <span className="text-xs text-neutral-500" title="Chats with the Library on use this graph">
              Used in chats
            </span>
          ) : (
            <button
              type="button"
              className={btn}
              onClick={() => void act(() => api.editGraph(g.id, { isDefault: true }))}
              title="Chats with the Library on use this graph"
            >
              Use in chats
            </button>
          )}
          <button
            type="button"
            className={btn}
            onClick={() => {
              setNaming("new");
              setName("");
            }}
          >
            New graph
          </button>
        </span>
      </div>
      <div className="text-xs text-neutral-500">
        {o.snapshot
          ? `Snapshot of ${day(o.snapshot.createdAt)}, read-only${o.snapshot.ontology ? ` · ontology ${o.snapshot.ontology.name} v${o.snapshot.ontology.version}` : ""}${o.snapshot.model ? ` · extracted with ${o.snapshot.model}` : ""}`
          : `${g.ontology ? `Ontology ${g.ontology.name} v${g.ontology.version}` : "No ontology"}${g.model ? ` · last extracted with ${g.model}` : ""}`}
        {!o.snapshot && (
          <>
            {" · "}
            <button
              type="button"
              className="hover:underline"
              onClick={() => {
                setNaming("rename");
                setName(g.name);
              }}
            >
              rename
            </button>
            {g.id !== "library" && (
              <>
                {" · "}
                <button
                  type="button"
                  className="hover:text-red-600 hover:underline"
                  disabled={busy}
                  onClick={() => {
                    if (!window.confirm(`Delete the graph “${g.name}” and its ${g.snapshots.length} snapshot(s)? This can't be undone.`)) return;
                    void act(async () => {
                      await api.deleteGraph(g.id);
                      go({ graph: null, snapshot: null });
                    });
                  }}
                >
                  delete
                </button>
              </>
            )}
          </>
        )}
      </div>
      {naming && (
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              if (naming === "new") {
                const r = await api.newGraph(name);
                go({ graph: r.graph.id, snapshot: null });
              } else await api.editGraph(g.id, { name });
              setNaming(null);
            });
          }}
        >
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={naming === "new" ? "Name of the new graph" : "Name"}
            className={`${field} flex-1`}
            aria-label="Graph name"
          />
          <button type="submit" className={primary} disabled={!name.trim()}>
            {naming === "new" ? "Create" : "Rename"}
          </button>
          <button type="button" className={btn} onClick={() => setNaming(null)}>
            Cancel
          </button>
        </form>
      )}
      {note && <p className="text-neutral-600 dark:text-neutral-400">{note}</p>}
      {error && <p className="text-red-600">{error}</p>}
    </section>
  );
}

/** Imported ontologies and vocabularies, by version; one of them steers the current graph. */
export function Ontologies({ o, busy }: { o: Overview; busy: boolean }) {
  const qc = useQueryClient();
  const all = useGraphs();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("kg") });
  const act = async (fn: () => Promise<string | void>) => {
    setError(null);
    setNote(null);
    setWorking(true);
    try {
      const n = await fn();
      if (n) setNote(n);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  };
  const versions = all.data?.ontologies ?? [];
  const cur = o.snapshot ? o.snapshot.ontology : o.graph.ontology;
  const rdf = all.data?.rdf;
  return (
    <section className={`${box} flex flex-col gap-3 p-4 text-sm`}>
      <h2 className="font-medium">Ontology</h2>
      <p className="text-neutral-500">
        An imported ontology or vocabulary steers extraction: its classes and properties become the graph's schema, and its terms entities the graph keeps, so
        the model uses your names and types. Each import of a name is a new version; a graph uses one, and its snapshots remember which.
      </p>
      <p>
        {cur ? (
          <>
            {o.snapshot ? "This snapshot was built with" : "This graph uses"} <b>{cur.name}</b> v{cur.version}: {o.imported.entities} terms and{" "}
            {o.imported.relations} relations from it.
          </>
        ) : (
          `${o.snapshot ? "This snapshot was built" : "This graph uses"} ${o.snapshot ? "without an ontology" : "no ontology"}.`
        )}
      </p>
      {!o.readOnly && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!file) return;
            void act(async () => {
              const r = await api.importOntology({ name: name.trim() || file.name.replace(/\.[^.]+$/, ""), file: file.name, content: await file.text() });
              setFile(null);
              setName("");
              const c = r.ontology.counts;
              return `Imported ${r.ontology.name} v${r.ontology.version}: ${c.classes} classes, ${c.predicates} properties, ${c.terms} terms.`;
            });
          }}
        >
          <input
            type="file"
            accept=".ttl,.nt,.n3,.trig,.nq,.rdf,.owl,.xml,.jsonld,.json,.csv"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            aria-label="Ontology file"
            className="text-xs"
          />
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name (a new version if it exists)"
            className={`${field} w-64`}
            aria-label="Ontology name"
          />
          <button type="submit" className={primary} disabled={!file || working}>
            Import
          </button>
          <span className="text-xs text-neutral-500">
            {rdf ? "Turtle, N-Triples, TriG, N-Quads, RDF/XML, JSON-LD or CSV" : "CSV only: turn on the RDF parsers extension for RDF files"}
          </span>
        </form>
      )}
      {!!versions.length && (
        <ul className="flex flex-col divide-y divide-neutral-100 rounded-lg border border-neutral-200 dark:divide-neutral-900 dark:border-neutral-800">
          {versions.map((v) => {
            const inUse = cur?.id === v.id && cur.version === v.version;
            return (
              <li key={`${v.id}@${v.version}`} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                <span className="flex-1">
                  <b>{v.name}</b> v{v.version}{" "}
                  <span className="text-xs text-neutral-500">
                    · {v.file} · {v.counts.classes} classes, {v.counts.predicates} properties, {v.counts.terms} terms · {day(v.importedAt)}
                  </span>
                </span>
                {inUse ? (
                  <span className="text-xs text-neutral-500">in use</span>
                ) : (
                  !o.readOnly && (
                    <button
                      type="button"
                      className={btn}
                      disabled={busy || working}
                      onClick={() =>
                        void act(async () => {
                          const n = await api.applyOntology({ id: v.id, version: v.version });
                          return `Using ${v.name} v${v.version}: ${n.entities} terms and ${n.relations} relations in the graph.`;
                        })
                      }
                    >
                      Use in this graph
                    </button>
                  )
                )}
                <button
                  type="button"
                  className="text-xs text-neutral-400 hover:text-red-600"
                  onClick={() => void act(async () => void (await api.deleteOntology(v.id, v.version)))}
                >
                  delete
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {cur && !o.readOnly && (
        <button
          type="button"
          className={`${btn} self-start`}
          disabled={busy || working}
          onClick={() => void act(async () => void (await api.applyOntology(null)))}
        >
          Use no ontology
        </button>
      )}
      {note && <p className="text-neutral-600 dark:text-neutral-400">{note}</p>}
      {error && <p className="text-red-600">{error}</p>}
    </section>
  );
}

/** Lines removed and added between two texts (a small LCS; notes are short). */
export function lineDiff(a: string, b: string): Array<{ kind: " " | "-" | "+"; line: string }> {
  const x = a.split("\n");
  const y = b.split("\n");
  const n = x.length;
  const m = y.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = x[i] === y[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: Array<{ kind: " " | "-" | "+"; line: string }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ kind: " ", line: x[i]! });
      i++;
      j++;
    } else if (L[i + 1]![j]! >= L[i]![j + 1]!) out.push({ kind: "-", line: x[i++]! });
    else out.push({ kind: "+", line: y[j++]! });
  }
  while (i < n) out.push({ kind: "-", line: x[i++]! });
  while (j < m) out.push({ kind: "+", line: y[j++]! });
  return out;
}

function Diff({ p }: { p: NoteProposal }) {
  const lines = useMemo(() => lineDiff(p.before ?? "", p.after), [p]);
  return (
    <pre className="max-h-72 overflow-auto rounded-lg bg-neutral-50 p-2 text-xs leading-5 dark:bg-neutral-900">
      {(p.before === null ? p.after.split("\n").map((line) => ({ kind: "+" as const, line })) : lines).map((l, i) => (
        <div
          key={i}
          className={
            l.kind === "+"
              ? "bg-green-50 text-green-800 dark:bg-green-950/40 dark:text-green-300"
              : l.kind === "-"
                ? "bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-300"
                : ""
          }
        >
          {l.kind} {l.line}
        </div>
      ))}
    </pre>
  );
}

/** Obsidian vaults in the library: their links into the graph, and notes from the graph back into a folder. */
export function Vaults({ o, busy }: { o: Overview; busy: boolean }) {
  const qc = useQueryClient();
  const all = useGraphs();
  const vaults = all.data?.vaults ?? [];
  const [root, setRoot] = useState("");
  const [folder, setFolder] = useState("myllama");
  const [limit, setLimit] = useState(20);
  const [proposals, setProposals] = useState<NoteProposal[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  if (!vaults.length) return null;
  const vault = vaults.find((v) => v.root === root) ?? vaults[0]!;
  const act = async (fn: () => Promise<string | void>) => {
    setError(null);
    setNote(null);
    setWorking(true);
    try {
      const n = await fn();
      if (n) setNote(n);
      await qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("kg") });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  };
  const writable = (proposals ?? []).filter((p) => !p.blocked);
  return (
    <section className={`${box} flex flex-col gap-3 p-4 text-sm`}>
      <h2 className="font-medium">Obsidian</h2>
      <p className="text-neutral-500">
        Library folders with an .obsidian folder are vaults. Reading one turns its notes into entities and its links, tags, aliases and typed properties into
        relations, without a model. Notes for entities can be written back into a folder of the vault: you see each as a diff first, and myllama only ever
        changes notes it wrote itself.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2">
          Vault
          <select value={vault.root} onChange={(e) => setRoot(e.target.value)} className={field} aria-label="Vault">
            {vaults.map((v) => (
              <option key={v.root} value={v.root}>
                {v.name} ({v.notes} notes)
              </option>
            ))}
          </select>
        </label>
        {!o.readOnly && (
          <button
            type="button"
            className={primary}
            disabled={busy || working}
            onClick={() =>
              void act(async () => {
                const r = await api.readVault(vault.root);
                return `Read ${r.notes} notes with ${r.links} links, tags and properties into the graph.`;
              })
            }
          >
            Read links into the graph
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span>Write notes for</span>
        <input
          type="number"
          min={1}
          max={500}
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value) || 20)}
          className={`${field} w-20`}
          aria-label="How many entities"
        />
        <span>entities without a note into the folder</span>
        <input value={folder} onChange={(e) => setFolder(e.target.value)} className={`${field} w-40`} aria-label="Folder in the vault" />
        <button
          type="button"
          className={btn}
          disabled={working || !folder.trim()}
          onClick={() =>
            void act(async () => {
              const r = await api.proposeNotes({ root: vault.root, folder: folder.trim(), limit });
              setProposals(r.proposals);
              // nothing is written that you didn't tick
              setChosen(new Set());
              setOpen(null);
              return r.proposals.length ? undefined : "Nothing to write: those notes are up to date.";
            })
          }
        >
          Propose notes
        </button>
      </div>
      {proposals && !!proposals.length && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2 text-xs text-neutral-500">
            Tick the notes to write; show a diff to see what each would say.
            <button type="button" className="hover:underline" onClick={() => setChosen(new Set(writable.map((p) => p.path)))}>
              all
            </button>
            <button type="button" className="hover:underline" onClick={() => setChosen(new Set())}>
              none
            </button>
          </div>
          <ul className="flex flex-col divide-y divide-neutral-100 rounded-lg border border-neutral-200 dark:divide-neutral-900 dark:border-neutral-800">
            {proposals.map((p) => (
              <li key={p.path} className="px-3 py-1.5">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!!p.blocked}
                    checked={chosen.has(p.path)}
                    onChange={() => setChosen((c) => (c.has(p.path) ? new Set([...c].filter((x) => x !== p.path)) : new Set([...c, p.path])))}
                    aria-label={p.path}
                  />
                  <span className="flex-1 font-mono text-xs">{p.path}</span>
                  <span className="text-xs text-neutral-500">{p.blocked ? `not written: ${p.blocked}` : p.before === null ? "new" : "update"}</span>
                  <button type="button" className="text-xs hover:underline" onClick={() => setOpen(open === p.path ? null : p.path)}>
                    {open === p.path ? "hide" : "show"} diff
                  </button>
                </div>
                {open === p.path && <Diff p={p} />}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className={`${primary} self-start`}
            disabled={working || !chosen.size}
            onClick={() =>
              void act(async () => {
                const r = await api.writeNotes({
                  root: vault.root,
                  folder: folder.trim(),
                  notes: writable.filter((p) => chosen.has(p.path)).map((p) => ({ path: p.path, before: p.before, after: p.after })),
                });
                setProposals(null);
                return `Wrote ${r.written.length} note${r.written.length === 1 ? "" : "s"}${r.skipped.length ? `; skipped ${r.skipped.map((s) => `${s.path} (${s.why})`).join(", ")}` : ""}.`;
              })
            }
          >
            Write {chosen.size} note{chosen.size === 1 ? "" : "s"}
          </button>
        </div>
      )}
      {note && <p className="text-neutral-600 dark:text-neutral-400">{note}</p>}
      {error && <p className="text-red-600">{error}</p>}
    </section>
  );
}
