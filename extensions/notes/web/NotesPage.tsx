// Notes (sidebar → Notes, ROAD.md §3 M23): every highlight with its note, by tag. Pick a tag to see
// its highlights and the chats tagged with it; export them as Markdown. Opening one jumps to the passage.
import type { Annotation } from "@myllama/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { IconDownload, IconHighlighter, IconSearch, IconTrash } from "@myllama/ui/icons";
import { navigate } from "@myllama/ui/router";
import { colorBar, colorDot } from "./annotations.tsx";
import { api } from "./api.ts";

const go = (href: string) => (e: React.MouseEvent) => {
  if (e.metaKey || e.ctrlKey) return;
  e.preventDefault();
  navigate(href);
};

function NoteCard({ a, onDelete }: { a: Annotation; onDelete: () => void }) {
  const href = `/c/${a.conversationId}?node=${a.nodeId}`;
  return (
    <div className={`group relative rounded-xl border border-l-4 border-neutral-200 dark:border-neutral-800 ${colorBar[a.color]}`}>
      <a href={href} onClick={go(href)} className="block px-4 py-3 pr-10">
        <blockquote className="line-clamp-4 text-sm text-neutral-700 dark:text-neutral-300">“{a.quote}”</blockquote>
        {a.note && <p className="mt-1.5 whitespace-pre-wrap text-sm">{a.note}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-500">
          <span className="truncate">{a.chatTitle ?? "a chat"}</span>
          <span>· {new Date(a.createdAt).toLocaleDateString()}</span>
          {a.tags.map((t) => (
            <span key={t} className="rounded-full bg-neutral-100 px-1.5 dark:bg-neutral-800">
              #{t}
            </span>
          ))}
        </div>
      </a>
      <button
        type="button"
        title="Remove the highlight and its note"
        aria-label="Remove highlight"
        onClick={onDelete}
        className="absolute right-2 top-2 hidden rounded p-1 text-neutral-500 hover:text-red-600 group-hover:block"
      >
        <IconTrash size={14} />
      </button>
    </div>
  );
}

export function NotesPage({ search }: { search: URLSearchParams }) {
  const tag = search.get("tag");
  const qc = useQueryClient();
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.tags });
  const notes = useQuery({ queryKey: ["annotations", { tag }], queryFn: () => api.annotations(tag ? { tag } : {}) });
  const { data: conversations = [] } = useQuery({ queryKey: ["conversations"], queryFn: api.conversations });
  const [filter, setFilter] = useState("");
  const list = notes.data ?? [];
  const q = filter.trim().toLowerCase();
  const shown = q ? list.filter((a) => `${a.quote} ${a.note} ${a.tags.join(" ")} ${a.chatTitle ?? ""}`.toLowerCase().includes(q)) : list;
  const chats = tag ? conversations.filter((c) => c.tags?.includes(tag)) : [];

  // all notes: grouped by tag, untagged last (a note with two tags shows under both)
  const groups: [string, Annotation[]][] = [];
  if (!tag) {
    const m = new Map<string, Annotation[]>();
    for (const a of shown) for (const t of a.tags.length ? a.tags : [""]) m.set(t, [...(m.get(t) ?? []), a]);
    groups.push(...[...m.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))));
  }
  const del = async (a: Annotation) => {
    await api.deleteAnnotation(a.id).catch((e: Error) => alert(`Couldn't remove it: ${e.message}`));
    void qc.invalidateQueries({ queryKey: ["annotations"] });
    void qc.invalidateQueries({ queryKey: ["tags"] });
  };

  const chip = (t: string | null, label: string, count?: number) => (
    <a
      key={t ?? "all"}
      href={t ? `/notes?tag=${encodeURIComponent(t)}` : "/notes"}
      onClick={go(t ? `/notes?tag=${encodeURIComponent(t)}` : "/notes")}
      aria-current={t === tag ? "page" : undefined}
      className={`rounded-full px-2.5 py-0.5 text-xs ${t === tag ? "bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900" : "bg-neutral-100 text-neutral-700 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700"}`}
    >
      {label}
      {count != null && <span className="ml-1 tabular-nums opacity-60">{count}</span>}
    </a>
  );

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
        <header className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold">{tag ? `#${tag}` : "Notes"}</h1>
            <p className="mt-1 text-sm text-neutral-500">
              Passages you highlighted in chats, with your notes{tag ? "" : ", by tag"}. Select text in a message to add one.
            </p>
          </div>
          {list.length > 0 && (
            <a
              href={api.notesExportUrl(tag)}
              download
              className="flex shrink-0 items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
            >
              <IconDownload size={13} /> Export
            </a>
          )}
        </header>
        {tags.length > 0 && (
          <nav aria-label="Tags" className="flex flex-wrap gap-1.5">
            {chip(null, "All")}
            {tags.map((t) => chip(t.tag, `#${t.tag}`, t.highlights + t.chats))}
          </nav>
        )}
        {list.length > 5 && (
          <label className="flex items-center gap-2 rounded-lg border border-neutral-200 px-3 py-1.5 text-sm dark:border-neutral-700">
            <IconSearch size={14} className="text-neutral-400" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={`Search ${list.length} notes`}
              aria-label="Search notes"
              className="flex-1 bg-transparent outline-none"
            />
          </label>
        )}
        {chats.length > 0 && (
          <section>
            <h2 className="mb-1.5 text-xs font-medium text-neutral-500">Chats tagged #{tag}</h2>
            <div className="flex flex-col gap-1">
              {chats.map((c) => (
                <a
                  key={c.id}
                  href={`/c/${c.id}`}
                  onClick={go(`/c/${c.id}`)}
                  className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800"
                >
                  {c.color && <span className={`size-2 rounded-full ${colorDot[c.color]}`} />}
                  <span className="truncate">{c.title}</span>
                  <span className="ml-auto shrink-0 text-xs text-neutral-500">{new Date(c.updatedAt).toLocaleDateString()}</span>
                </a>
              ))}
            </div>
          </section>
        )}
        {notes.isLoading && <p className="text-sm text-neutral-500">Loading…</p>}
        {notes.error && <p className="text-sm text-red-600">{(notes.error as Error).message}</p>}
        {notes.data && list.length === 0 && chats.length === 0 && (
          <div className="rounded-xl border border-dashed border-neutral-300 px-4 py-8 text-center text-sm text-neutral-500 dark:border-neutral-700">
            <IconHighlighter size={18} className="mx-auto mb-2" />
            {tag ? `Nothing tagged #${tag}.` : "No notes yet. Select text in a message, pick a colour, and add a note and tags."}
          </div>
        )}
        {tag ? (
          <div className="flex flex-col gap-2">
            {shown.map((a) => (
              <NoteCard key={a.id} a={a} onDelete={() => void del(a)} />
            ))}
          </div>
        ) : (
          groups.map(([t, items]) => (
            <section key={t || "untagged"}>
              <h2 className="mb-1.5 text-sm font-medium">
                {t ? (
                  <a href={`/notes?tag=${encodeURIComponent(t)}`} onClick={go(`/notes?tag=${encodeURIComponent(t)}`)} className="hover:underline">
                    #{t}
                  </a>
                ) : (
                  <span className="text-neutral-500">Untagged</span>
                )}
              </h2>
              <div className="flex flex-col gap-2">
                {items.map((a) => (
                  <NoteCard key={`${t}-${a.id}`} a={a} onDelete={() => void del(a)} />
                ))}
              </div>
            </section>
          ))
        )}
        {q && shown.length === 0 && <p className="text-sm text-neutral-500">No notes match.</p>}
      </div>
    </div>
  );
}
