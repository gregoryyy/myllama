// Library page (DESIGN.md §5): folders to index, index status, a test search that shows what the
// model would get (with scores), the indexed files, and a viewer that citations open at the page.
import { formatTokens, libraryUrl, type LibraryHit, type LibraryStatus, type ModelInfo } from "@myllama/core";
import { Markdown } from "@myllama/markdown";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { formatBytes, modelLabel } from "../../util.ts";
import { btn, input } from "../ui/ui.tsx";
import { findQuote, highlight } from "./findQuote.ts";

function hitLabel(h: Pick<LibraryHit, "rel" | "pageFrom" | "pageTo">): string {
  const name = h.rel.split("/").pop() ?? h.rel;
  if (!h.pageFrom) return name;
  return h.pageTo && h.pageTo !== h.pageFrom ? `${name}, pp. ${h.pageFrom}–${h.pageTo}` : `${name}, p. ${h.pageFrom}`;
}

export function LibraryPage({
  fileId,
  page,
  quote = null,
  models,
}: {
  fileId: number | null;
  page: number | null;
  quote?: string | null;
  models: ModelInfo[];
}) {
  if (fileId) return <LibraryFile id={fileId} page={page} quote={quote} />;
  return <LibraryHome models={models} />;
}

function LibraryHome({ models }: { models: ModelInfo[] }) {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: ["library", "status"],
    queryFn: api.libraryStatus,
    refetchInterval: (q) => ((q.state.data as LibraryStatus | undefined)?.state !== "idle" ? 2000 : 30_000),
  });
  const [newPath, setNewPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const s = status.data;
  const embedModels = models.filter((m) => m.capabilities.embedding);

  const setRoots = async (roots: LibraryStatus["roots"]) => {
    setError(null);
    try {
      qc.setQueryData(["library", "status"], await api.librarySetRoots(roots.map(({ path, name, include, exclude }) => ({ path, name, include, exclude }))));
      void qc.invalidateQueries({ queryKey: ["library"] });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-5xl flex-col gap-6 px-6 pb-16 pt-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Library</h1>
          <p className="text-sm text-neutral-500">
            Folders of documents the models can search: PDFs, Office files, notes. Files are read where they are and indexed on this machine; turn on Library in
            the composer's Tools menu to use them. Answers cite file and page.
          </p>
        </div>
        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            {error}
          </div>
        )}

        <section>
          <h2 className="mb-2 font-medium">Folders</h2>
          <div className="flex flex-col gap-1.5">
            {(s?.roots ?? []).map((r) => (
              <div key={r.path} className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-200 px-3 py-2 text-sm dark:border-neutral-800">
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={r.path}>
                  {r.path}
                </span>
                <span className={`text-xs ${r.exists ? "text-neutral-500" : "text-red-600"}`}>
                  {r.exists ? `${r.indexed} of ${r.files} files indexed${r.errors ? ` · ${r.errors} couldn't be read` : ""}` : "folder not found"}
                </span>
                <button
                  type="button"
                  className="text-xs text-neutral-500 hover:text-red-600"
                  onClick={() => void setRoots((s?.roots ?? []).filter((x) => x.path !== r.path))}
                >
                  Remove
                </button>
              </div>
            ))}
            {s && s.roots.length === 0 && <p className="text-sm text-neutral-500">No folders yet.</p>}
          </div>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!newPath.trim() || !s) return;
              void setRoots([...s.roots, { path: newPath.trim(), exists: true, files: 0, indexed: 0, errors: 0 }]).then(() => setNewPath(""));
            }}
          >
            <input
              value={newPath}
              onChange={(e) => setNewPath(e.target.value)}
              placeholder="~/Documents/Papers"
              className={`${input} flex-1 font-mono`}
              aria-label="Folder to add"
            />
            <button type="submit" className={btn} disabled={!newPath.trim()}>
              Add folder
            </button>
          </form>
          <p className="mt-1 text-xs text-neutral-500">
            Hidden folders, node_modules and ~/Library are skipped. Changes in these folders are picked up automatically.
          </p>
        </section>

        {s && (
          <section className="rounded-2xl border border-neutral-200 p-4 text-sm dark:border-neutral-800">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <span>
                <span className="text-lg font-semibold tabular-nums">{s.indexed.toLocaleString()}</span> <span className="text-neutral-500">files indexed</span>
              </span>
              <span>
                <span className="text-lg font-semibold tabular-nums">{s.chunks.toLocaleString()}</span> <span className="text-neutral-500">passages</span>
              </span>
              {s.pending > 0 && <span className="text-neutral-500">{s.pending} waiting</span>}
              {s.errors > 0 && <span className="text-red-600">{s.errors} couldn't be read</span>}
              <span className={s.state === "idle" ? "text-neutral-500" : "animate-pulse text-violet-600"}>
                {s.state === "idle" ? "up to date" : s.state === "scanning" ? "looking for changes…" : `indexing ${s.current ?? ""}…`}
              </span>
              <div className="flex-1" />
              <button type="button" className={btn} onClick={() => void api.libraryReindex(false).then((x) => qc.setQueryData(["library", "status"], x))}>
                Rescan
              </button>
              <button
                type="button"
                className={btn}
                onClick={() =>
                  confirm("Read and embed every file again? This can take a while for a large library.") &&
                  void api.libraryReindex(true).then((x) => qc.setQueryData(["library", "status"], x))
                }
              >
                Rebuild index
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-neutral-500">
              <span>Search by meaning with</span>
              <select
                value={s.embedModel ?? ""}
                onChange={(e) =>
                  confirm("Changing the embedding model rebuilds the whole index. Continue?") &&
                  void api.librarySetEmbedModel(e.target.value || null).then((x) => qc.setQueryData(["library", "status"], x))
                }
                className="rounded-md border border-neutral-200 bg-transparent px-1.5 py-0.5 dark:border-neutral-700"
                aria-label="Embedding model"
              >
                <option value="">{embedModels.length ? "first installed embedding model" : "no embedding model installed"}</option>
                {embedModels.map((m) => (
                  <option key={m.ref} value={m.ref}>
                    {modelLabel(m.ref)}
                  </option>
                ))}
              </select>
              <span>
                {s.vectors
                  ? `· ${s.dimensions} dimensions, plus keyword search`
                  : embedModels.length
                    ? "· keyword search until files are embedded"
                    : "· keyword search only (pull one in Settings → Local models, e.g. qwen3-embedding:0.6b)"}
              </span>
            </div>
            {s.recentErrors.length > 0 && (
              <ul className="mt-3 space-y-0.5 text-xs text-red-700 dark:text-red-400">
                {s.recentErrors.map((e) => (
                  <li key={e.id}>
                    {e.rel}: {e.error}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <TestSearch />
        <Files />
      </div>
    </div>
  );
}

function TestSearch() {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<LibraryHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section>
      <h2 className="mb-1 font-medium">Try a search</h2>
      <p className="mb-2 text-xs text-neutral-500">
        What a model gets when it searches the library: the best passages, ranked by keywords and meaning together.
      </p>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!q.trim()) return;
          setBusy(true);
          try {
            setHits(await api.libraryQuery(q.trim(), 8));
          } finally {
            setBusy(false);
          }
        }}
      >
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="e.g. hotel limit per night"
          className={`${input} flex-1`}
          aria-label="Search the library"
        />
        <button type="submit" className={btn} disabled={busy || !q.trim()}>
          {busy ? "Searching…" : "Search"}
        </button>
      </form>
      {hits && (
        <ol className="mt-3 space-y-2">
          {hits.length === 0 && <li className="text-sm text-neutral-500">Nothing found.</li>}
          {hits.map((h, i) => (
            <li key={h.chunkId} className="rounded-lg border border-neutral-200 p-3 text-sm dark:border-neutral-800">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-neutral-400">[{i + 1}]</span>
                <a
                  href={libraryUrl(h.fileId, h.pageFrom, h.text)}
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(libraryUrl(h.fileId, h.pageFrom, h.text));
                  }}
                  className="font-medium hover:underline"
                >
                  {hitLabel(h)}
                </a>
                {h.heading && <span className="text-xs text-neutral-500">{h.heading}</span>}
                <span className="ml-auto text-[11px] tabular-nums text-neutral-400" title="reciprocal rank fusion of keyword (BM25) and vector ranks">
                  score {h.score.toFixed(4)} · keywords {h.bm25Rank ? `#${h.bm25Rank}` : "–"} · meaning {h.vectorRank ? `#${h.vectorRank}` : "–"}
                </span>
              </div>
              <p className="mt-1 line-clamp-3 text-neutral-600 dark:text-neutral-400">{h.text.replace(/[#*|]+/g, " ").replace(/\s+/g, " ")}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Files() {
  const [filter, setFilter] = useState("");
  const files = useQuery({ queryKey: ["library", "files", filter], queryFn: () => api.libraryFiles({ q: filter || undefined }) });
  return (
    <section>
      <div className="mb-2 flex items-baseline gap-3">
        <h2 className="font-medium">Files</h2>
        <div className="flex-1" />
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" className={`${input} w-56 py-1`} aria-label="Filter files" />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-xs text-neutral-500">
            <tr className="text-left">
              <th className="py-1 pr-3 font-medium">File</th>
              <th className="py-1 pr-3 text-right font-medium">Size</th>
              <th className="py-1 pr-3 text-right font-medium">Pages</th>
              <th className="py-1 pr-3 text-right font-medium">Passages</th>
              <th className="py-1 pr-3 font-medium">Read with</th>
            </tr>
          </thead>
          <tbody>
            {(files.data ?? []).map((f) => (
              <tr key={f.id} className="border-t border-neutral-100 dark:border-neutral-800">
                <td className="max-w-[24rem] py-1.5 pr-3">
                  <a
                    href={`/library/f/${f.id}`}
                    onClick={(e) => {
                      e.preventDefault();
                      navigate(`/library/f/${f.id}`);
                    }}
                    className="block truncate hover:underline"
                    title={f.path}
                  >
                    {f.rel}
                  </a>
                  {f.status !== "indexed" && (
                    <span className={`text-xs ${f.status === "error" ? "text-red-600" : "text-neutral-500"}`}>
                      {f.status === "error" ? f.error : "waiting"}
                    </span>
                  )}
                </td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{formatBytes(f.size)}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{f.pages ?? "–"}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{f.chunks ?? "–"}</td>
                <td className="py-1.5 pr-3 text-xs text-neutral-500">{f.extractor ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** A library file's extracted text, opened at a page and at the quote a link names (where citations point). */
function LibraryFile({ id, page, quote }: { id: number; page: number | null; quote: string | null }) {
  const info = useQuery({ queryKey: ["library", "file", id], queryFn: () => api.libraryFile(id) });
  const text = useQuery({ queryKey: ["library", "fileText", id], queryFn: () => api.libraryFileText(id) });
  const ref = useRef<HTMLDivElement>(null);
  // page markers → visible page headings with anchors
  const md = useMemo(() => (text.data ?? "").replace(/<!-- page (\d+) -->/g, (_m, n: string) => `\n\n###### Page ${n}\n\n`), [text.data]);
  const [missed, setMissed] = useState(false);
  useEffect(() => {
    if ((!page && !quote) || !text.data) return;
    const t = setTimeout(() => {
      const el = page ? [...(ref.current?.querySelectorAll("h6") ?? [])].find((h) => h.textContent?.trim() === `Page ${page}`) : undefined;
      el?.classList.add("bg-amber-100", "dark:bg-amber-900/40");
      const r = quote && ref.current ? findQuote(ref.current, quote, el) : null;
      setMissed(!!quote && !r);
      highlight(r);
      if (r) (r.startContainer.parentElement ?? el)?.scrollIntoView({ block: "center" });
      else el?.scrollIntoView({ block: "start" });
    }, 50);
    return () => {
      clearTimeout(t);
      highlight(null);
    };
  }, [page, quote, text.data]);
  const f = info.data;
  return (
    <div ref={ref} className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-3 px-6 pb-16 pt-2">
        <a
          href="/library"
          onClick={(e) => {
            e.preventDefault();
            navigate("/library");
          }}
          className="text-sm text-neutral-500 hover:underline"
        >
          ← Library
        </a>
        {f && (
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="break-words text-xl font-semibold">{f.title || f.rel.split("/").pop()}</h1>
              <p className="break-all font-mono text-xs text-neutral-500">{f.path}</p>
              <p className="text-xs text-neutral-500">
                {[
                  formatBytes(f.size),
                  f.pages ? `${f.pages} pages` : null,
                  f.chunks ? `${f.chunks} passages` : null,
                  f.extractor ? `read with ${f.extractor}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                {text.data ? ` · ≈${formatTokens(Math.ceil(text.data.length / 4))} tokens` : ""}
              </p>
            </div>
            <button type="button" className={btn} onClick={() => void api.libraryReveal(id)}>
              Show in Finder
            </button>
          </div>
        )}
        {text.isError && <p className="text-sm text-neutral-500">{f?.status === "error" ? f.error : "Not indexed yet."}</p>}
        {missed && <p className="text-xs text-neutral-500">The quoted passage wasn't found in this text{page ? `; showing page ${page}` : ""}.</p>}
        {text.data && <Markdown text={md} className="answer" />}
      </div>
    </div>
  );
}
