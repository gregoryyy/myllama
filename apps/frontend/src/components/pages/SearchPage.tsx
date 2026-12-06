// Search across chats (sidebar → search): every word must occur in a message or the title; the last word
// may be the start of one. Results are chats, best match first, with up to three matching messages each;
// opening a message jumps to it in its chat (switching to its version if needed).
import type { ChatSearchResult } from "@myllama/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api } from "../../api.ts";
import { navigate } from "../../router.ts";
import { IconSearch } from "../ui/icons.tsx";

/** A snippet with its matches (marked \u0001 … \u0002 by the server) highlighted. */
function Snippet({ text }: { text: string }) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: \u0001 and \u0002 are the hit markers the search snippet uses
  const parts = text.split(/(\u0001[^\u0002]*\u0002)/);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("\u0001") ? (
          <mark key={i} className="rounded bg-amber-100 px-0.5 text-inherit dark:bg-amber-900/60">
            {p.slice(1, -1)}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}

export function SearchPage() {
  const initial = new URLSearchParams(location.search).get("q") ?? "";
  const [q, setQ] = useState(initial);
  const [debounced, setDebounced] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(q.trim());
      // keep the query in the address, so back returns to these results
      history.replaceState(null, "", q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : "/search");
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const results = useQuery<ChatSearchResult[]>({
    queryKey: ["chatSearch", debounced],
    queryFn: ({ signal }) => api.searchChats(debounced, signal),
    enabled: debounced.length > 0,
    placeholderData: keepPreviousData,
  });
  const { data: projects = [] } = useQuery({ queryKey: ["projects"], queryFn: api.projects });
  const list = debounced ? (results.data ?? []) : [];
  const open = (href: string) => (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    navigate(href);
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
        <label className="flex items-center gap-2 rounded-xl border border-neutral-200 px-3 py-2 focus-within:border-neutral-400 dark:border-neutral-700">
          <IconSearch size={16} className="text-neutral-400" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search your chats"
            aria-label="Search your chats"
            className="flex-1 bg-transparent text-base outline-none"
          />
        </label>
        {debounced && results.isSuccess && (
          <p className="text-xs text-neutral-500">
            {list.length
              ? `${list.length} chat${list.length === 1 ? "" : "s"}${list.length >= 30 ? " (the best 30)" : ""}`
              : `No chats contain “${debounced}”.`}
          </p>
        )}
        {results.isError && <p className="text-sm text-red-600">{(results.error as Error).message}</p>}
        <div className="flex flex-col gap-2">
          {list.map((r) => {
            const project = r.conversation.projectId ? projects.find((p) => p.id === r.conversation.projectId)?.name : null;
            return (
              <div key={r.conversation.id} className="rounded-xl border border-neutral-200 px-4 py-3 dark:border-neutral-800">
                <a
                  href={`/c/${r.conversation.id}`}
                  onClick={open(`/c/${r.conversation.id}`)}
                  className="flex items-baseline justify-between gap-3 hover:underline"
                >
                  <span className="truncate font-medium">{r.conversation.title}</span>
                  <span className="shrink-0 text-xs text-neutral-500">
                    {project ? `${project} · ` : ""}
                    {new Date(r.conversation.updatedAt).toLocaleDateString()}
                  </span>
                </a>
                {r.tagMatch?.length ? (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {r.tagMatch.map((t) => (
                      <a
                        key={t}
                        href={`/notes?tag=${encodeURIComponent(t)}`}
                        onClick={open(`/notes?tag=${encodeURIComponent(t)}`)}
                        className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600 hover:underline dark:bg-neutral-800 dark:text-neutral-300"
                      >
                        #{t}
                      </a>
                    ))}
                  </div>
                ) : null}
                {r.hits.map((h) => {
                  const href = `/c/${r.conversation.id}?node=${h.nodeId}`;
                  return (
                    <a
                      key={h.annotationId ?? h.nodeId}
                      href={href}
                      onClick={open(href)}
                      className="mt-1.5 block rounded-lg px-2 py-1 text-sm text-neutral-600 hover:bg-neutral-100 dark:text-neutral-400 dark:hover:bg-neutral-800/60"
                    >
                      <span className="mr-1.5 text-xs font-medium text-neutral-400">{h.role === "user" ? "You" : h.role === "note" ? "Note" : "Answer"}</span>
                      <Snippet text={h.snippet} />
                    </a>
                  );
                })}
              </div>
            );
          })}
        </div>
        {!debounced && (
          <p className="text-sm text-neutral-500">
            Finds words in every message and title, in your highlights and notes, and chat tags. Opening a message takes you to it in its chat.
          </p>
        )}
      </div>
    </div>
  );
}
