// Starred answers (sidebar → Starred): every answer you starred, newest star first, with the question it
// answers and the chat it's in. Opening one jumps to it in its chat, switching to its branch if needed.
import type { StarredAnswer } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { IconSearch, IconStar } from "@myllama/ui/icons";
import { navigate } from "@myllama/ui/router";
import { modelLabel } from "@myllama/ui/util";
import { api } from "./api.ts";

export function StarredPage() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["starred"], queryFn: api.starred });
  const { data: projects = [] } = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const [filter, setFilter] = useState("");
  const list = data ?? [];
  const q = filter.trim().toLowerCase();
  const shown = q ? list.filter((s) => `${s.question} ${s.answer} ${s.conversation.title}`.toLowerCase().includes(q)) : list;

  const unstar = async (s: StarredAnswer) => {
    qc.setQueryData<StarredAnswer[]>(["starred"], (l) => l?.filter((x) => x.nodeId !== s.nodeId));
    await api.starNode(s.nodeId, false).catch(() => void qc.invalidateQueries({ queryKey: ["starred"] }));
    void qc.invalidateQueries({ queryKey: ["conversation", s.conversation.id] });
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
        <header>
          <h1 className="text-2xl font-semibold">Starred</h1>
          <p className="mt-1 text-sm text-neutral-500">Answers you starred (the ☆ under an answer), newest first.</p>
        </header>
        {list.length > 5 && (
          <label className="flex items-center gap-2 rounded-lg border border-neutral-200 px-3 py-1.5 text-sm dark:border-neutral-700">
            <IconSearch size={14} className="text-neutral-400" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={`Search ${list.length} starred answers`}
              aria-label="Search starred answers"
              className="flex-1 bg-transparent outline-none"
            />
          </label>
        )}
        {isLoading && <p className="text-sm text-neutral-500">Loading…</p>}
        {error && <p className="text-sm text-red-600">{(error as Error).message}</p>}
        {data && list.length === 0 && (
          <div className="rounded-xl border border-dashed border-neutral-300 px-4 py-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
            Nothing starred yet. Star an answer with the <IconStar size={13} className="inline -mt-0.5" /> under it to keep it here.
          </div>
        )}
        <div className="flex flex-col gap-2">
          {shown.map((s) => {
            const project = s.conversation.projectId ? projects.find((p) => p.id === s.conversation.projectId)?.name : null;
            const href = `/c/${s.conversation.id}?node=${s.nodeId}`;
            return (
              <div
                key={s.nodeId}
                className="group relative rounded-xl border border-neutral-200 hover:border-neutral-300 dark:border-neutral-800 dark:hover:border-neutral-700"
              >
                <a
                  href={href}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey) return;
                    e.preventDefault();
                    navigate(href);
                  }}
                  className="block px-4 py-3 pr-12"
                >
                  {s.question && <div className="truncate text-sm font-medium">{s.question}</div>}
                  <p className="mt-1 line-clamp-3 text-sm text-neutral-600 dark:text-neutral-400">{s.answer || "(no text)"}</p>
                  <div className="mt-2 truncate text-xs text-neutral-500">
                    {project ? `${project} · ` : ""}
                    {s.conversation.title}
                    {s.modelRef ? ` · ${modelLabel(s.modelRef)}` : ""} · {new Date(s.createdAt).toLocaleDateString()}
                  </div>
                </a>
                <button
                  type="button"
                  title="Unstar"
                  aria-label="Unstar"
                  onClick={() => void unstar(s)}
                  className="absolute right-3 top-3 rounded p-1 text-amber-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                >
                  <IconStar size={16} fill="currentColor" />
                </button>
              </div>
            );
          })}
          {q && shown.length === 0 && <p className="text-sm text-neutral-500">No starred answers match.</p>}
        </div>
      </div>
    </div>
  );
}
