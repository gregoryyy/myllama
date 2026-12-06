// The model-kept wiki (ROAD.md M44): a page for each important thing in a graph, written and extended
// by a local model from the places the graph found it, each paragraph citing them as footnotes. Shown
// on the Knowledge graph page (that graph's wiki) and as a project's Wiki view (its graph's). A page
// is a canvas document: Edit opens it with its versions, and your edits stay through every update.
import { Markdown } from "@myllama/markdown";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { onServerEvent } from "@myllama/ui/events";
import type { ProjectDetail } from "@myllama/core";
import { IconBooks } from "@myllama/ui/icons";
import { PageLayout } from "@myllama/ui/page";
import { request } from "@myllama/ui/request";
import { navigate } from "@myllama/ui/router";
import { sk, wikiApi, type WikiEntry, type WikiStatus, type WikiWhere } from "./api.ts";

const btn = "rounded-lg border border-neutral-300 px-3 py-1 text-sm hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800";
const primary = "rounded-lg bg-neutral-900 px-3 py-1 text-sm text-white hover:bg-neutral-700 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900";

const keyOf = (w: WikiWhere) => (w ? `p:${w.project}` : `g:${sk()}`);

/** Refresh the wiki when the graph (or a page) changes. */
function useWikiLive(): void {
  const qc = useQueryClient();
  useEffect(
    () =>
      onServerEvent((e) => {
        if (e.type !== "graph_changed" && e.type !== "document_changed") return;
        void qc.invalidateQueries({ queryKey: ["kg-wiki"] });
        void qc.invalidateQueries({ queryKey: ["kg-wiki-page"] });
      }),
    [qc],
  );
}

/** "Writing “Tomas Keller” (3 of 12)", the outcome of the last update, and Update or Stop. */
function UpdateBar({ where, status, pages }: { where: WikiWhere; status: WikiStatus | undefined; pages: WikiEntry[] }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const running = status?.status === "running";
  const waiting = pages.filter((p) => p.waiting > 0).length;
  const act = (f: () => Promise<unknown>) => {
    setError(null);
    f()
      .then(() => qc.invalidateQueries({ queryKey: ["kg-wiki"] }))
      .catch((e: Error) => setError(e.message));
  };
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {running ? (
        <>
          <span className="text-neutral-600 dark:text-neutral-300">
            Writing {status.page ? `“${status.page}”` : "pages"} ({Math.min(status.done + 1, status.total)} of {status.total})
          </span>
          <button type="button" className={btn} onClick={() => act(wikiApi.stop)}>
            Stop
          </button>
        </>
      ) : (
        <>
          <button type="button" className={primary} disabled={!pages.length} onClick={() => act(() => wikiApi.update(where))}>
            Update the pages
          </button>
          <span className="text-neutral-500">
            {waiting ? `${waiting} ${waiting === 1 ? "page has" : "pages have"} new sources to read` : pages.length ? "Every page has read its sources" : ""}
          </span>
        </>
      )}
      {!running && status?.status === "done" && status.total > 0 && (
        <span className="text-neutral-500">
          · last update: {status.written} of {status.total} {status.total === 1 ? "page" : "pages"} changed
        </span>
      )}
      {!running && status?.note && <span className="text-red-600">{status.note}</span>}
      {!!status?.errors.length && (
        <span className="text-amber-600" title={status.errors.join("\n")}>
          {status.errors.length} failed
        </span>
      )}
      {error && <span className="text-red-600">{error}</span>}
    </div>
  );
}

/** One page, as it reads, with Edit (the canvas, with versions) and Remove. */
function PageReader({ where, entry, onRemoved }: { where: WikiWhere; entry: WikiEntry; onRemoved: () => void }) {
  const qc = useQueryClient();
  const page = useQuery({ queryKey: ["kg-wiki-page", keyOf(where), entry.entityId], queryFn: () => wikiApi.page(where, entry.entityId) });
  const p = page.data?.page;
  const remove = () =>
    void wikiApi.remove(where, entry.entityId).then(() => {
      void qc.invalidateQueries({ queryKey: ["kg-wiki"] });
      onRemoved();
    });
  return (
    <article className="min-w-0 flex-1">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {p && (
          <button
            type="button"
            className={btn}
            title="Open the page as a document: edit it, see its versions and what each update added"
            onClick={() => navigate(`/d/${p.documentId}`)}
          >
            Edit · {p.versions} {p.versions === 1 ? "version" : "versions"}
          </button>
        )}
        <button type="button" className={btn} title="Take the page out of the wiki (its document and versions are kept)" onClick={remove}>
          Remove from the wiki
        </button>
      </div>
      {p ? (
        <Markdown text={p.content} className="answer" />
      ) : (
        <p className="text-sm text-neutral-500">{page.isLoading ? "…" : "Not written yet: the next update writes it from the places the graph found it."}</p>
      )}
    </article>
  );
}

/** A graph's wiki: its pages, one open beside the list. */
export function WikiPanel({ where }: { where: WikiWhere }) {
  useWikiLive();
  const wiki = useQuery({ queryKey: ["kg-wiki", keyOf(where)], queryFn: () => wikiApi.list(where) });
  const pages = wiki.data?.pages ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const entry = pages.find((p) => p.entityId === open) ?? null;
  if (wiki.error) return <p className="text-sm text-red-600">{(wiki.error as Error).message}</p>;
  return (
    <div className="flex flex-col gap-3">
      <UpdateBar where={where} status={wiki.data?.status} pages={pages} />
      {!pages.length && wiki.data && (
        <p className="text-sm text-neutral-500">
          No pages yet. A thing found in at least two sources gets a page (up to 25), and so does any entity you give one on the Knowledge graph page. Pages are
          written after each extraction, or when you press Update.
        </p>
      )}
      {!!pages.length && (
        <div className="flex flex-col gap-4 md:flex-row">
          <ul className="flex shrink-0 flex-col gap-0.5 md:w-60">
            {pages.map((p) => (
              <li key={p.entityId}>
                <button
                  type="button"
                  className={`flex w-full items-baseline gap-2 rounded-lg px-2 py-1 text-left text-sm hover:bg-neutral-100 dark:hover:bg-neutral-800 ${p.entityId === open ? "bg-neutral-100 font-medium dark:bg-neutral-800" : ""}`}
                  onClick={() => setOpen(p.entityId)}
                >
                  <span className={`min-w-0 flex-1 truncate ${p.documentId ? "" : "text-neutral-400"}`}>{p.label}</span>
                  <span className="shrink-0 text-xs text-neutral-400" title={`${p.type}; found in ${p.sources} ${p.sources === 1 ? "source" : "sources"}`}>
                    {p.waiting ? `${p.waiting} new` : p.type}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {entry ? (
            <PageReader where={where} entry={entry} onRemoved={() => setOpen(null)} />
          ) : (
            <p className="flex-1 text-sm text-neutral-500">Pick a page. Gray ones aren't written yet; “3 new” says how many places it hasn't read.</p>
          )}
        </div>
      )}
    </div>
  );
}

/** The project's Wiki view: the wiki of the project's graph. */
export function ProjectWiki({ projectId }: { projectId: string; path: string }) {
  const project = useQuery({ queryKey: ["project", projectId], queryFn: () => request<ProjectDetail>(`/api/projects/${projectId}`) });
  return (
    <PageLayout
      back={{ label: project.data?.name ?? "Project", to: `/p/${projectId}` }}
      title="Wiki"
      icon={IconBooks}
      width="wide"
      description="A page for each important thing in this project's knowledge graph, written by a local model from the places the graph found it, every paragraph with its sources. New sources add paragraphs; what's on a page, including your edits, stays."
    >
      <WikiPanel where={{ project: projectId }} />
    </PageLayout>
  );
}

/** On an entity in the graph: its page, or a button that gives it one. */
export function EntityWikiButton({ entityId }: { entityId: string }) {
  const qc = useQueryClient();
  const page = useQuery({ queryKey: ["kg-wiki-page", keyOf(null), entityId], queryFn: () => wikiApi.page(null, entityId) });
  const list = useQuery({ queryKey: ["kg-wiki", keyOf(null)], queryFn: () => wikiApi.list(null) });
  const listed = list.data?.pages.some((p) => p.entityId === entityId);
  const p = page.data?.page;
  if (p && listed)
    return (
      <button type="button" className={btn} onClick={() => navigate(`/d/${p.documentId}`)}>
        Its wiki page
      </button>
    );
  if (listed) return <span className="text-sm text-neutral-500">Its wiki page is written by the next update</span>;
  return (
    <button
      type="button"
      className={btn}
      title="Give it a page in this graph's wiki; it's written now"
      onClick={() => void wikiApi.add(null, entityId).then(() => qc.invalidateQueries({ queryKey: ["kg-wiki"] }))}
    >
      Make a wiki page
    </button>
  );
}
