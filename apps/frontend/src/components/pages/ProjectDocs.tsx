// Project documents (DESIGN.md §12.3): reference material, drafts and saved canvas documents in
// projects/<id>/docs/. Each has a context mode: pinned (in every chat of the project), manual (only
// when @-mentioned, e.g. "@notes"), off.
import { formatTokens, type DocContextMode, type ModelInfo, type ProjectDoc } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { FileEditor } from "../canvas/FileEditor.tsx";
import { IconPlus, IconTrash } from "../ui/icons.tsx";

const MODE_HELP: Record<DocContextMode, string> = {
  pinned: "Sent in full with every message of every chat in this project",
  manual: "Sent only when a message mentions it, e.g. @file-name",
  indexed: "Searched like the library: the passages a question needs are found and sent, with citations",
  off: "Kept here, never sent",
};

export function ProjectDocs({ projectId, model }: { projectId: string; model?: ModelInfo }) {
  const qc = useQueryClient();
  const docs = useQuery({ queryKey: ["projectDocs", projectId], queryFn: () => api.projectDocs(projectId) });
  const { data: conversations = [] } = useQuery({ queryKey: ["conversations"], queryFn: api.conversations });
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const list = docs.data ?? [];
  const pinned = list.filter((d) => d.context === "pinned").reduce((n, d) => n + d.tokens, 0);
  const window = model?.contextWindow;
  const heavy = !!window && pinned > window * 0.25;

  const set = (next: ProjectDoc[]) => qc.setQueryData(["projectDocs", projectId], next);
  const upload = async (files: File[]) => {
    if (!files.length) return;
    setError(null);
    const r = await api.uploadProjectDocs(projectId, files);
    if (r.docs) set(r.docs);
    if (r.errors?.length || r.error) setError([r.error, ...(r.errors ?? [])].filter(Boolean).join(" · "));
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: drop zone for files; the upload button does the same
    <section
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void upload([...e.dataTransfer.files]);
      }}
      className={`rounded-xl ${dragOver ? "outline-dashed outline-2 outline-sky-400" : ""}`}
    >
      <div className="mb-2 flex flex-wrap items-baseline gap-2">
        <h2 className="text-sm font-semibold">Documents</h2>
        <span className={`text-xs ${heavy ? "text-amber-600" : "text-neutral-500"}`}>
          pinned ≈{formatTokens(pinned)} tokens
          {window ? ` · ${Math.round((pinned / window) * 100)}% of ${model!.displayName}'s ${formatTokens(window)} window` : ""}
          {heavy ? " — that's a lot for every message; set some to manual" : ""}
        </span>
      </div>
      {error && <div className="mb-2 text-sm text-red-600">{error}</div>}
      <div className="overflow-x-auto rounded-xl border border-neutral-200 dark:border-neutral-800">
        <table className="w-full text-left text-sm">
          <thead className="text-xs text-neutral-500">
            <tr className="border-b border-neutral-200 dark:border-neutral-800">
              <th className="px-3 py-2 font-medium">Name</th>
              <th className="px-3 py-2 font-medium">Type</th>
              <th className="px-3 py-2 text-right font-medium">Tokens</th>
              <th className="px-3 py-2 font-medium">In context</th>
              <th className="px-3 py-2 font-medium">Edited</th>
              <th className="px-3 py-2 font-medium">From chat</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-4 text-neutral-500">
                  No documents yet. Drop text files here, write a new one, or use “Save to project” in the canvas.
                </td>
              </tr>
            )}
            {list.map((d) => {
              const src = d.source ? conversations.find((c) => c.id === d.source) : undefined;
              const editable = /\.(md|txt)$/i.test(d.file);
              return (
                <tr
                  key={d.file}
                  className={`border-t border-neutral-100 dark:border-neutral-800 ${selected === d.file ? "bg-neutral-50 dark:bg-neutral-900" : ""}`}
                >
                  <td className="max-w-[16rem] px-3 py-1.5">
                    <button
                      type="button"
                      disabled={!editable}
                      onClick={() => setSelected(selected === d.file ? null : d.file)}
                      className="block max-w-full truncate text-left hover:underline disabled:no-underline"
                      title={editable ? `Edit ${d.file}` : d.file}
                    >
                      {d.title}
                    </button>
                    <span className="block truncate font-mono text-[11px] text-neutral-400">@{d.file.replace(/\.[^.]+$/, "")}</span>
                  </td>
                  <td className="px-3 py-1.5 text-neutral-500">{d.kind}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{formatTokens(d.tokens)}</td>
                  <td className="px-3 py-1.5">
                    <select
                      value={d.context}
                      title={MODE_HELP[d.context]}
                      onChange={async (e) => {
                        try {
                          set(await api.setProjectDocContext(projectId, d.file, e.target.value as DocContextMode));
                        } catch (err) {
                          setError((err as Error).message);
                        }
                      }}
                      className="rounded-md border border-neutral-200 bg-transparent px-1.5 py-0.5 text-xs dark:border-neutral-700"
                    >
                      <option value="pinned">pinned</option>
                      <option value="manual">manual (@)</option>
                      <option value="indexed">indexed (searched)</option>
                      <option value="off">off</option>
                    </select>
                  </td>
                  <td className="whitespace-nowrap px-3 py-1.5 text-xs text-neutral-500">{new Date(d.updatedAt).toLocaleDateString()}</td>
                  <td className="max-w-[10rem] truncate px-3 py-1.5 text-xs">
                    {src ? (
                      <a
                        href={`/c/${src.id}`}
                        onClick={(e) => {
                          e.preventDefault();
                          navigate(`/c/${src.id}`);
                        }}
                        className="text-neutral-500 hover:underline"
                      >
                        {src.title}
                      </a>
                    ) : null}
                  </td>
                  <td className="px-2 py-1.5">
                    <button
                      type="button"
                      aria-label={`Remove ${d.title}`}
                      title="Remove (moves the file to the project's .trash)"
                      onClick={async () => {
                        if (!confirm(`Remove “${d.title}”? The file moves to the project's .trash folder.`)) return;
                        try {
                          set(await api.deleteProjectDoc(projectId, d.file));
                          if (selected === d.file) setSelected(null);
                        } catch (err) {
                          setError((err as Error).message);
                        }
                      }}
                      className="text-neutral-400 hover:text-red-600"
                    >
                      <IconTrash size={13} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <form
          className="flex items-center gap-1"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!newTitle.trim()) return;
            try {
              const r = await api.newProjectDoc(projectId, { title: newTitle });
              set(r.docs);
              setSelected(r.files[0] ?? null);
              setNewTitle("");
            } catch (err) {
              setError((err as Error).message);
            }
          }}
        >
          <input
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="New document title"
            className="w-52 rounded-lg border border-neutral-200 bg-transparent px-2 py-1 text-sm dark:border-neutral-700"
          />
          <button
            type="submit"
            disabled={!newTitle.trim()}
            className="flex items-center gap-1 rounded-lg px-2 py-1 text-neutral-600 hover:bg-neutral-100 disabled:opacity-40 dark:text-neutral-300 dark:hover:bg-neutral-800"
          >
            <IconPlus size={14} /> New
          </button>
        </form>
        <label className="cursor-pointer rounded-lg px-2 py-1 text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800">
          Add files…
          <input type="file" multiple className="hidden" onChange={(e) => void upload([...(e.target.files ?? [])]).finally(() => (e.target.value = ""))} />
        </label>
        <span className="text-xs text-neutral-500">Text files (markdown, txt, csv, json, code). PDF and Word come with file extraction.</span>
      </div>
      {selected && (
        <FileEditor
          key={selected}
          path={`projects/${projectId}/docs/${selected}`}
          className="mt-3 h-[28rem]"
          foldFrontmatter
          onSaved={() => void qc.invalidateQueries({ queryKey: ["projectDocs", projectId] })}
        />
      )}
    </section>
  );
}
