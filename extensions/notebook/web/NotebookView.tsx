// A notebook in the canvas (ROAD.md §2 M19): its Markdown, and each ```python cell with a Run button and
// its output. Run all runs the cells in order and stops at the first error. Outputs are saved with the
// version shown; a cell whose code is the same as in another version shows that run until it runs here.
import type { DocumentViewProps } from "@myllama/extension-api/web";
import { CodeBlock, Markdown } from "@myllama/markdown";
import { IconAlert } from "@myllama/ui/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, chatFileNames, chatFiles } from "./api.ts";
import { cellsOf, outputFor, type Cell, type CellOutput } from "./cells.ts";
import { hasKernel, kernelFor, PYODIDE_VERSION, restartKernel } from "./runtime.ts";

const btn =
  "rounded-md border border-neutral-200 px-2 py-0.5 text-xs hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800";

function Output({ o, fromOther, live }: { o: Partial<CellOutput>; fromOther?: boolean; live?: boolean }) {
  return (
    <div
      className={`space-y-1.5 border-l-2 pl-3 text-sm ${fromOther ? "border-neutral-200 opacity-60 dark:border-neutral-800" : "border-teal-300 dark:border-teal-800"}`}
    >
      {fromOther && <div className="text-xs text-neutral-500">From a run in another version (same code); run it to update.</div>}
      {o.stdout && <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono text-xs">{o.stdout}</pre>}
      {o.stderr && <pre className="max-h-60 overflow-auto whitespace-pre-wrap font-mono text-xs text-amber-700 dark:text-amber-400">{o.stderr}</pre>}
      {o.result?.text && <pre className="max-h-80 overflow-auto whitespace-pre-wrap font-mono text-xs">{o.result.text}</pre>}
      {o.result?.table && (
        <div className="max-h-96 overflow-auto">
          <table className="border-collapse font-mono text-xs">
            <thead>
              <tr className="bg-neutral-100 dark:bg-neutral-800">
                {o.result.table.columns.map((c, i) => (
                  <th key={i} className="whitespace-nowrap px-2 py-0.5 text-left font-medium">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {o.result.table.rows.map((r, i) => (
                <tr key={i} className="border-t border-neutral-200 dark:border-neutral-800">
                  {r.map((c, j) => (
                    <td key={j} className={`whitespace-nowrap px-2 py-0.5 ${j === 0 ? "text-neutral-500" : ""}`}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {o.result.table.total > o.result.table.rows.length && (
            <div className="text-xs text-neutral-500">
              {o.result.table.rows.length} of {o.result.table.total} rows
            </div>
          )}
        </div>
      )}
      {o.images?.map((b64, i) => (
        <img key={i} alt={`Chart ${i + 1}`} className="max-w-full rounded bg-white" src={`data:image/png;base64,${b64}`} />
      ))}
      {o.error && <pre className="max-h-60 overflow-auto whitespace-pre-wrap font-mono text-xs text-red-700 dark:text-red-400">{o.error}</pre>}
      {!live && o.ms !== undefined && <div className="text-[11px] text-neutral-400">{o.ms < 1000 ? `${o.ms} ms` : `${(o.ms / 1000).toFixed(1)} s`}</div>}
    </div>
  );
}

export function NotebookView({ documentId, versionId, content, streaming, conversationId }: DocumentViewProps) {
  const qc = useQueryClient();
  const cells = useMemo(() => cellsOf(content), [content]);
  const code = cells.filter((c) => c.kind === "code");
  const saved = useQuery({ queryKey: ["notebook", documentId], queryFn: () => api.outputs(documentId), enabled: !streaming });
  const files = useQuery({
    queryKey: ["notebookFiles", conversationId],
    queryFn: () => chatFileNames(conversationId!),
    enabled: !!conversationId,
    staleTime: 30_000,
  });
  // this version's outputs as they are now (runs here replace saved ones)
  const [mine, setMine] = useState<CellOutput[] | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: predates the linter; not reviewed yet
  useEffect(() => setMine(null), [versionId]);
  const own = mine ?? (versionId ? saved.data?.[versionId] : undefined) ?? [];
  const others = Object.entries(saved.data ?? {})
    .filter(([v]) => v !== versionId)
    .map(([, list]) => list);
  const [running, setRunning] = useState<number | null>(null);
  const [live, setLive] = useState<{ stdout: string; stderr: string } | null>(null);
  const [status, setStatus] = useState(() => (hasKernel(documentId) ? kernelFor(documentId).status : ""));
  const [error, setError] = useState<string | null>(null);
  const stopAll = useRef(false);

  const kernel = () => {
    const k = kernelFor(documentId);
    k.onStatus = setStatus;
    return k;
  };

  const save = (list: CellOutput[]) => {
    setMine(list);
    if (!versionId) return;
    void api
      .saveOutputs(documentId, versionId, list)
      .then(() => qc.setQueryData<Record<string, CellOutput[]>>(["notebook", documentId], (d) => ({ ...(d ?? {}), [versionId]: list })))
      .catch((err: Error) => setError(`Couldn't save the outputs: ${err.message}`));
  };

  /** Run one cell (handing the chat's files in first); returns its output. */
  const run = async (cell: Cell, base: CellOutput[]): Promise<{ list: CellOutput[]; failed: boolean }> => {
    setError(null);
    setRunning(cell.index);
    setLive({ stdout: "", stderr: "" });
    const k = kernel();
    try {
      if (conversationId) {
        const list = await chatFiles(conversationId);
        await k.files(list, list.map((f) => `${f.name}:${f.data.byteLength}`).join("|"));
      }
      const r = await k.run(cell.source, setLive);
      const out: CellOutput = { index: cell.index, hash: cell.hash, ranAt: new Date().toISOString(), ...r };
      const list = [...base.filter((o) => o.index !== cell.index), out].sort((a, b) => a.index - b.index);
      save(list);
      return { list, failed: !!r.error };
    } catch (err) {
      setError((err as Error).message);
      return { list: base, failed: true };
    } finally {
      setRunning(null);
      setLive(null);
    }
  };

  const runAll = async () => {
    stopAll.current = false;
    let list = own;
    for (const c of code) {
      if (stopAll.current) break;
      const r = await run(c, list);
      list = r.list;
      if (r.failed) break;
    }
  };

  const restart = () => {
    stopAll.current = true;
    const k = restartKernel(documentId);
    k.onStatus = setStatus;
    setStatus("");
    setRunning(null);
    setLive(null);
  };

  if (streaming) return <Markdown text={content} streaming className="answer" />;
  const busy = running !== null;
  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-10 -mx-5 -mt-5 flex flex-wrap items-center gap-2 border-b border-neutral-200 bg-white/95 px-5 py-2 text-xs dark:border-neutral-800 dark:bg-neutral-950/95">
        <button type="button" className={btn} disabled={busy || !code.length} onClick={() => void runAll()}>
          Run all
        </button>
        <button type="button" className={btn} onClick={restart} title="Start Python again: variables and imports are gone">
          Restart
        </button>
        <span className="text-neutral-500">
          {status ||
            (hasKernel(documentId)
              ? "Python is running in this page"
              : `Runs in this browser with Pyodide ${PYODIDE_VERSION}; the first run loads it from cdn.jsdelivr.net.`)}
        </span>
        <span
          className="ml-auto text-neutral-500"
          title="The chat's attached files, readable in the cells at /data/<name>; nothing else on this computer or the network"
        >
          {files.data?.length ? `Files: ${files.data.map((f) => `/data/${f}`).join(", ")}` : "No files (attach some to the chat)"}
        </span>
      </div>
      {error && (
        <div className="flex items-center gap-2 text-sm text-red-700 dark:text-red-400">
          <IconAlert size={14} /> {error}
        </div>
      )}
      {cells.map((c, i) =>
        c.kind === "markdown" ? (
          <Markdown key={i} text={c.source} className="answer" />
        ) : (
          <div key={i} className="space-y-2">
            <div className="flex items-start gap-2">
              <button
                type="button"
                aria-label={`Run cell ${c.index + 1}`}
                title="Run this cell"
                disabled={busy}
                onClick={() => void run(c, own)}
                className="mt-2 flex size-6 shrink-0 items-center justify-center rounded-full border border-neutral-200 text-[10px] text-neutral-600 hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                {running === c.index ? <span className="inline-block size-2 animate-pulse rounded-full bg-teal-500" /> : "▶"}
              </button>
              <div className="min-w-0 flex-1">
                <CodeBlock code={c.source} lang="python" complete />
              </div>
            </div>
            <div className="pl-8">
              {running === c.index && live ? (
                <Output o={live} live />
              ) : (
                (() => {
                  const hit = outputFor(c, own, others);
                  return hit ? <Output o={hit.output} fromOther={hit.fromOther} /> : null;
                })()
              )}
            </div>
          </div>
        ),
      )}
      {!code.length && <p className="text-sm text-neutral-500">No ```python cells yet.</p>}
    </div>
  );
}
